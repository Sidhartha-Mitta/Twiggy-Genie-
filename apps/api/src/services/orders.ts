import { and, asc, desc, eq, ne } from "drizzle-orm";
import {
  CONFIRMATION_TTL_MS,
  DomainError,
  amountAckReasons,
  assertDishOrderable,
  assertRedeemable,
  assertTransition,
  cartHash,
  isCancellable,
  newConfirmationId,
  nextTransitionAt,
  type OrderStatus,
  type UserProfile,
} from "@twiggy/core";
import { schema } from "@twiggy/db";
import type { AppContext } from "../context";
import { assertDeliverable, lockCart, priceCart } from "./cart";
import { advanceDueOrders } from "./simulator";
import { getSafetyProfile } from "./users";

const { orderConfirmations, orders, orderItems, orderEvents, carts, cartItems } = schema;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function snapshotHash(restaurantId: string, lines: ReadonlyArray<{ dishId: string; quantity: number; price: number }>, profile: UserProfile) {
  return cartHash({
    restaurantId,
    items: lines.map((l) => ({ dishId: l.dishId, quantity: l.quantity, unitPrice: l.price })),
    address: profile.address,
  });
}

/** Re-run every safety rule on every line. Throws the first violation. */
function assertCartOrderable(ctx: AppContext, profile: UserProfile, p: ReturnType<typeof priceCart>) {
  if (!p.restaurant || p.items.length === 0) throw new DomainError("CART_EMPTY", "Your cart is empty.");
  assertDeliverable(ctx, p.restaurant, profile);
  for (const i of p.items) {
    assertDishOrderable({ profile, dish: i.dish, restaurant: p.restaurant, now: ctx.now(), enforceHours: ctx.config.enforceOpenHours });
  }
}

/**
 * preview_order: validates the cart, prices it and mints a confirmation id bound to this
 * user and to exactly this cart and address. Nothing is ordered yet.
 */
export async function previewOrder(ctx: AppContext, userId: string) {
  const profile = await getSafetyProfile(ctx, userId);
  const [cart] = await ctx.db.select().from(carts).where(eq(carts.userId, userId));
  const lines = cart ? await ctx.db.select().from(cartItems).where(eq(cartItems.cartId, cart.id)).orderBy(cartItems.addedAt) : [];
  const p = priceCart(ctx, profile, lines.length ? (cart?.restaurantId ?? null) : null, lines);
  assertCartOrderable(ctx, profile, p);

  const restaurant = p.restaurant!;
  const route = p.route!;
  const ackReasons = amountAckReasons(p.totals.total, profile.budget);
  const now = ctx.now();
  const expiresAt = new Date(now.getTime() + CONFIRMATION_TTL_MS);
  const id = newConfirmationId();

  const snapshot = {
    restaurant: { restaurant_id: restaurant.id, name: restaurant.name },
    items: p.items.map((i) => ({ dish_id: i.dish.id, name: i.dish.name, unit_price: i.dish.price, quantity: i.quantity, line_total: i.dish.price * i.quantity })),
    subtotal: p.totals.subtotal,
    delivery_fee: p.totals.deliveryFee,
    total: p.totals.total,
    eta_minutes: route.etaMinutes,
    delivery_address: profile.address.text,
  };

  await ctx.db.insert(orderConfirmations).values({
    id,
    userId,
    restaurantId: restaurant.id,
    cartHash: snapshotHash(restaurant.id, p.items.map((i) => ({ dishId: i.dish.id, quantity: i.quantity, price: i.dish.price })), profile),
    total: p.totals.total,
    needsAmountAck: ackReasons.length > 0,
    snapshot,
    createdAt: now,
    expiresAt,
  });

  const ackText =
    ackReasons.length === 0
      ? ""
      : ` This order is ₹${p.totals.total}${ackReasons.includes("ABOVE_HIGH_VALUE_THRESHOLD") ? ", above ₹2,000" : ""}${ackReasons.includes("ABOVE_BUDGET") ? `, above the user's ₹${profile.budget} budget` : ""}: ask the user to confirm this amount explicitly and pass acknowledged_total=${p.totals.total}.`;

  return {
    confirmation_id: id,
    expires_at: expiresAt.toISOString(),
    expires_in_seconds: Math.round(CONFIRMATION_TTL_MS / 1000),
    ...snapshot,
    requires_amount_ack: ackReasons.length > 0,
    amount_ack_reasons: ackReasons,
    next_step: `Show this preview to the user and wait for an explicit yes. Only then call place_order with this confirmation_id.${ackText}`,
  };
}

/**
 * place_order: redeems a confirmation id. Fails unless the id exists, belongs to this user,
 * is unused and unexpired, and the cart and address still hash to what was previewed.
 */
export async function placeOrder(ctx: AppContext, userId: string, input: { confirmation_id: string; acknowledged_total?: number }) {
  const profile = await getSafetyProfile(ctx, userId);
  const now = ctx.now();

  const placed = await ctx.db.transaction(async (tx) => {
    const [conf] = await tx.select().from(orderConfirmations).where(eq(orderConfirmations.id, input.confirmation_id)).for("update");
    const { cart, lines } = await lockCart(tx, userId);
    const p = priceCart(ctx, profile, lines.length ? cart.restaurantId : null, lines);
    const currentHash = p.restaurant
      ? snapshotHash(p.restaurant.id, p.items.map((i) => ({ dishId: i.dish.id, quantity: i.quantity, price: i.dish.price })), profile)
      : "empty-cart";

    assertRedeemable(conf, { userId, now, currentCartHash: currentHash, acknowledgedTotal: input.acknowledged_total ?? null });
    // Between preview and now the restaurant may have closed or the profile may have changed.
    assertCartOrderable(ctx, profile, p);

    const route = p.route!;
    const status: OrderStatus = "PLACED";
    const [order] = await tx
      .insert(orders)
      .values({
        userId,
        restaurantId: p.restaurant!.id,
        confirmationId: conf!.id,
        status,
        subtotal: p.totals.subtotal,
        deliveryFee: p.totals.deliveryFee,
        total: p.totals.total,
        addressText: profile.address.text,
        lat: profile.address.lat,
        lng: profile.address.lng,
        distanceKm: route.distanceKm,
        prepMinutes: route.prepMinutes,
        travelMinutes: route.travelMinutes,
        etaMinutes: route.etaMinutes,
        placedAt: now,
        statusChangedAt: now,
        nextTransitionAt: nextTransitionAt(status, now, route, ctx.config.simSpeed),
      })
      .returning({ id: orders.id });

    await tx.insert(orderItems).values(p.items.map((i) => ({ orderId: order!.id, dishId: i.dish.id, name: i.dish.name, unitPrice: i.dish.price, quantity: i.quantity })));
    await tx.insert(orderEvents).values({ orderId: order!.id, status, at: now });
    await tx.update(orderConfirmations).set({ usedAt: now }).where(eq(orderConfirmations.id, conf!.id));
    await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
    await tx.update(carts).set({ restaurantId: null, updatedAt: now }).where(eq(carts.id, cart.id));
    return order!.id;
  });

  ctx.bus.publishOrderStatus({ orderId: placed, userId, status: "PLACED", at: now.toISOString() });
  return trackOrder(ctx, userId, placed);
}

export async function trackOrder(ctx: AppContext, userId: string, orderId: string) {
  if (!UUID.test(orderId)) throw new DomainError("ORDER_NOT_FOUND", `No order with id ${orderId}.`);
  // Bring this order up to date even if the background ticker has not run yet.
  await advanceDueOrders(ctx, { orderId });
  const [o] = await ctx.db.select().from(orders).where(and(eq(orders.id, orderId), eq(orders.userId, userId)));
  if (!o) throw new DomainError("ORDER_NOT_FOUND", `No order with id ${orderId}.`);
  const [items, events] = await Promise.all([
    ctx.db.select().from(orderItems).where(eq(orderItems.orderId, o.id)),
    ctx.db.select().from(orderEvents).where(eq(orderEvents.orderId, o.id)).orderBy(asc(orderEvents.at), asc(orderEvents.id)),
  ]);
  const restaurant = ctx.catalog.restaurant(o.restaurantId)!;
  const etaAt = new Date(o.placedAt.getTime() + (o.etaMinutes * 60_000) / ctx.config.simSpeed);
  const terminal = o.status === "DELIVERED" || o.status === "CANCELLED";

  return {
    order_id: o.id,
    status: o.status,
    restaurant: { restaurant_id: restaurant.id, name: restaurant.name },
    items: items.map((i) => ({ dish_id: i.dishId, name: i.name, unit_price: i.unitPrice, quantity: i.quantity })),
    total: o.total,
    delivery_address: o.addressText,
    placed_at: o.placedAt.toISOString(),
    eta_minutes: o.etaMinutes,
    estimated_delivery_at: terminal ? null : etaAt.toISOString(),
    minutes_remaining: terminal ? 0 : Math.max(0, Math.ceil((etaAt.getTime() - ctx.now().getTime()) / 60_000)),
    cancellable: isCancellable(o.status),
    timeline: events.map((e) => ({ status: e.status, at: e.at.toISOString(), ...(e.note ? { note: e.note } : {}) })),
  };
}

export async function listOrders(ctx: AppContext, userId: string, limit = 10) {
  const rows = await ctx.db
    .select({ id: orders.id, status: orders.status, total: orders.total, restaurantId: orders.restaurantId, placedAt: orders.placedAt })
    .from(orders)
    .where(eq(orders.userId, userId))
    .orderBy(desc(orders.placedAt))
    .limit(limit);
  return rows.map((r) => ({
    order_id: r.id,
    status: r.status,
    total: r.total,
    restaurant: { restaurant_id: r.restaurantId, name: ctx.catalog.restaurant(r.restaurantId)?.name ?? r.restaurantId },
    placed_at: r.placedAt.toISOString(),
  }));
}

export interface UsualOrder {
  restaurant_id: string;
  name: string;
  orders: number;
  last_ordered_at: string;
  dishes: Array<{ dish_id: string; name: string; times: number; usual_quantity: number }>;
}

/**
 * Preference memory: the user's usual orders, from their order history (cancelled orders do not
 * count). Restaurants by how often they were ordered from, then how recently; within each, the
 * dishes ordered most often and the quantity used last time.
 */
export async function usualOrders(ctx: AppContext, userId: string, limit = 3): Promise<UsualOrder[]> {
  const rows = await ctx.db
    .select({
      orderId: orders.id,
      restaurantId: orders.restaurantId,
      placedAt: orders.placedAt,
      dishId: orderItems.dishId,
      name: orderItems.name,
      quantity: orderItems.quantity,
    })
    .from(orders)
    .innerJoin(orderItems, eq(orderItems.orderId, orders.id))
    .where(and(eq(orders.userId, userId), ne(orders.status, "CANCELLED")))
    .orderBy(desc(orders.placedAt))
    .limit(300);

  const byRestaurant = new Map<string, { orders: Set<string>; last: Date; dishes: Map<string, { name: string; times: number; qty: number }> }>();
  for (const r of rows) {
    const e = byRestaurant.get(r.restaurantId) ?? { orders: new Set<string>(), last: r.placedAt, dishes: new Map() };
    e.orders.add(r.orderId);
    if (r.placedAt > e.last) e.last = r.placedAt;
    const d = e.dishes.get(r.dishId) ?? { name: r.name, times: 0, qty: r.quantity }; // rows are newest first
    d.times += 1;
    e.dishes.set(r.dishId, d);
    byRestaurant.set(r.restaurantId, e);
  }
  return [...byRestaurant.entries()]
    .sort(([, a], [, b]) => b.orders.size - a.orders.size || b.last.getTime() - a.last.getTime())
    .slice(0, limit)
    .map(([restaurantId, e]) => ({
      restaurant_id: restaurantId,
      name: ctx.catalog.restaurant(restaurantId)?.name ?? restaurantId,
      orders: e.orders.size,
      last_ordered_at: e.last.toISOString(),
      dishes: [...e.dishes.entries()]
        .sort(([, a], [, b]) => b.times - a.times)
        .slice(0, 3)
        .map(([dishId, d]) => ({ dish_id: dishId, name: d.name, times: d.times, usual_quantity: d.qty })),
    }));
}

export async function cancelOrder(ctx: AppContext, userId: string, orderId: string, reason?: string) {
  if (!UUID.test(orderId)) throw new DomainError("ORDER_NOT_FOUND", `No order with id ${orderId}.`);
  const now = ctx.now();
  await ctx.db.transaction(async (tx) => {
    const [o] = await tx.select().from(orders).where(and(eq(orders.id, orderId), eq(orders.userId, userId))).for("update");
    if (!o) throw new DomainError("ORDER_NOT_FOUND", `No order with id ${orderId}.`);
    assertTransition(o.status, "CANCELLED");
    await tx.update(orders).set({ status: "CANCELLED", statusChangedAt: now, nextTransitionAt: null }).where(eq(orders.id, o.id));
    await tx.insert(orderEvents).values({ orderId: o.id, status: "CANCELLED", at: now, note: reason?.slice(0, 200) ?? "Cancelled by user" });
  });
  ctx.bus.publishOrderStatus({ orderId, userId, status: "CANCELLED", at: now.toISOString() });
  return trackOrder(ctx, userId, orderId);
}
