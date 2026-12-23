import { and, eq } from "drizzle-orm";
import {
  DomainError,
  amountAckReasons,
  assertCanAddToCart,
  assertDishOrderable,
  assertQuantity,
  cartPrepMinutes,
  checkDish,
  computeTotals,
  deliveryEta,
  restaurantOpenStatus,
  type Dish,
  type Restaurant,
  type UserProfile,
} from "@twiggy/core";
import { schema, type Db } from "@twiggy/db";
import type { AppContext } from "../context";
import { dishView } from "./search";
import { getSafetyProfile } from "./users";

const { carts, cartItems } = schema;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Get the user's cart row, creating it if needed, and lock it for the rest of the transaction. */
export async function lockCart(tx: Tx, userId: string) {
  await tx.insert(carts).values({ userId }).onConflictDoNothing({ target: carts.userId });
  const [cart] = await tx.select().from(carts).where(eq(carts.userId, userId)).for("update");
  const lines = await tx.select().from(cartItems).where(eq(cartItems.cartId, cart!.id)).orderBy(cartItems.addedAt);
  return { cart: cart!, lines };
}

export function assertDeliverable(ctx: AppContext, restaurant: Restaurant, profile: Pick<UserProfile, "address" | "city">) {
  const max = ctx.config.maxDeliveryKm;
  const { distanceKm } = deliveryEta(restaurant, profile.address, 0);
  if (max > 0 && distanceKm > max) {
    throw new DomainError(
      "OUT_OF_DELIVERY_AREA",
      `${restaurant.name} (${restaurant.city}) is ${Math.round(distanceKm)} km from your delivery address in ${profile.city} and does not deliver there.`,
      { restaurantId: restaurant.id, distanceKm },
    );
  }
}

function lookupDish(ctx: AppContext, dishId: string): { dish: Dish; restaurant: Restaurant } {
  const dish = ctx.catalog.dish(dishId);
  if (!dish) throw new DomainError("DISH_NOT_FOUND", `No dish with id ${dishId}.`);
  const restaurant = ctx.catalog.restaurant(dish.restaurantId)!;
  return { dish, restaurant };
}

export async function addToCart(ctx: AppContext, userId: string, input: { dish_id: string; quantity: number; replace_cart: boolean }) {
  assertQuantity(input.quantity);
  const { dish, restaurant } = lookupDish(ctx, input.dish_id);
  const profile = await getSafetyProfile(ctx, userId);
  assertDeliverable(ctx, restaurant, profile);

  await ctx.db.transaction(async (tx) => {
    const { cart, lines } = await lockCart(tx, userId);
    const existing = input.replace_cart ? 0 : (lines.find((l) => l.dishId === dish.id)?.quantity ?? 0);

    assertCanAddToCart({
      profile,
      dish,
      restaurant,
      cart: { restaurantId: cart.restaurantId, lines },
      resultingQuantity: existing + input.quantity,
      replaceCart: input.replace_cart,
      now: ctx.now(),
      enforceHours: ctx.config.enforceOpenHours,
    });

    const switching = input.replace_cart || lines.length === 0 || cart.restaurantId !== dish.restaurantId;
    if (switching) await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
    await tx.update(carts).set({ restaurantId: dish.restaurantId, updatedAt: ctx.now() }).where(eq(carts.id, cart.id));
    await tx
      .insert(cartItems)
      .values({ cartId: cart.id, dishId: dish.id, quantity: existing + input.quantity })
      .onConflictDoUpdate({ target: [cartItems.cartId, cartItems.dishId], set: { quantity: existing + input.quantity } });
  });

  return viewCart(ctx, userId, { added: { dish_id: dish.id, name: dish.name, quantity_added: input.quantity } });
}

/** Set a line's quantity; 0 removes it. Increases are re-checked against the current profile. */
export async function updateCartItem(ctx: AppContext, userId: string, dishId: string, quantity: number) {
  const { dish, restaurant } = lookupDish(ctx, dishId);
  if (quantity !== 0) assertQuantity(quantity);
  const profile = await getSafetyProfile(ctx, userId);

  await ctx.db.transaction(async (tx) => {
    const { cart, lines } = await lockCart(tx, userId);
    if (!lines.some((l) => l.dishId === dish.id)) {
      throw new DomainError("NOT_FOUND", `${dish.name} is not in your cart.`);
    }
    if (quantity === 0) {
      await tx.delete(cartItems).where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dish.id)));
      if (lines.length === 1) await tx.update(carts).set({ restaurantId: null }).where(eq(carts.id, cart.id));
    } else {
      assertDishOrderable({ profile, dish, restaurant, now: ctx.now(), enforceHours: ctx.config.enforceOpenHours });
      await tx.update(cartItems).set({ quantity }).where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dish.id)));
    }
    await tx.update(carts).set({ updatedAt: ctx.now() }).where(eq(carts.id, cart.id));
  });
  return viewCart(ctx, userId);
}

export async function clearCart(ctx: AppContext, userId: string) {
  await ctx.db.transaction(async (tx) => {
    const { cart } = await lockCart(tx, userId);
    await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
    await tx.update(carts).set({ restaurantId: null, updatedAt: ctx.now() }).where(eq(carts.id, cart.id));
  });
  return viewCart(ctx, userId);
}

/** Price and validate the cart's current lines against the current profile. Shared by view_cart and preview_order. */
export function priceCart(
  ctx: AppContext,
  profile: UserProfile,
  restaurantId: string | null,
  lines: ReadonlyArray<{ dishId: string; quantity: number }>,
) {
  const restaurant = restaurantId ? ctx.catalog.restaurant(restaurantId) ?? null : null;
  const items = lines.map((l) => {
    const dish = ctx.catalog.dish(l.dishId)!;
    const check = checkDish(profile, dish);
    return {
      dish,
      quantity: l.quantity,
      view: {
        ...dishView(dish),
        quantity: l.quantity,
        unit_price: dish.price,
        line_total: dish.price * l.quantity,
        ...(check.ok ? {} : { issues: check.reasons.map((r) => r.message) }),
      },
      ok: check.ok,
    };
  });
  const totals = computeTotals(items.map((i) => ({ dishId: i.dish.id, name: i.dish.name, unitPrice: i.dish.price, quantity: i.quantity })));
  const route = restaurant ? deliveryEta(restaurant, profile.address, cartPrepMinutes(items.map((i) => i.dish))) : null;
  const open = restaurant ? restaurantOpenStatus(restaurant, ctx.now(), { enforceHours: ctx.config.enforceOpenHours }) : null;

  const issues: string[] = items.flatMap((i) => i.view.issues ?? []);
  if (open && !open.open) issues.push(open.message);

  return { restaurant, items, totals, route, open, issues };
}

export async function viewCart(ctx: AppContext, userId: string, extra: Record<string, unknown> = {}) {
  const profile = await getSafetyProfile(ctx, userId);
  const [cart] = await ctx.db.select().from(carts).where(eq(carts.userId, userId));
  const lines = cart ? await ctx.db.select().from(cartItems).where(eq(cartItems.cartId, cart.id)).orderBy(cartItems.addedAt) : [];
  const p = priceCart(ctx, profile, lines.length ? (cart?.restaurantId ?? null) : null, lines);

  return {
    ...extra,
    restaurant: p.restaurant ? { restaurant_id: p.restaurant.id, name: p.restaurant.name, open_now: p.open?.open ?? false } : null,
    items: p.items.map((i) => i.view),
    item_count: p.totals.itemCount,
    subtotal: p.totals.subtotal,
    delivery_fee: p.totals.deliveryFee,
    total: p.totals.total,
    eta_minutes: p.route?.etaMinutes ?? null,
    delivery_address: profile.address.text,
    amount_needs_reconfirmation: amountAckReasons(p.totals.total, profile.budget).length > 0,
    issues: p.issues,
    can_checkout: p.items.length > 0 && p.issues.length === 0,
  };
}
