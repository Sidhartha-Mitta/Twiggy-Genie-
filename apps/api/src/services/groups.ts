import { randomBytes } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { DomainError, checkDish, restaurantOpenStatus } from "@twiggy/core";
import { schema } from "@twiggy/db";
import type { AppContext } from "../context";
import { addToCart, viewCart } from "./cart";
import { dishView } from "./search";
import { getSafetyProfile } from "./users";

const { groupOrders, groupOrderItems, carts, cartItems, users } = schema;

/** How long a share link stays open. */
const GROUP_TTL_MS = 6 * 3_600_000;
/** Limits that keep a public link from being abused. */
const MAX_GROUP_LINES = 40;
const MAX_LINE_QTY = 5;

type Group = typeof groupOrders.$inferSelect;

/**
 * Group orders: the host shares a link, friends add dishes from the host's restaurant without
 * an account, and the host merges the list into their own cart.
 *
 * Safety: the order belongs to the host, so the host's diet and allergens decide what friends
 * can add. The menu friends see is already filtered, each add is checked again, and merging goes
 * through addToCart, which runs every guardrail a third time. Ordering still needs the host's
 * preview and yes.
 */
export async function createGroup(ctx: AppContext, hostUserId: string) {
  const existing = await openGroupFor(ctx, hostUserId);
  const [cart] = await ctx.db.select().from(carts).where(eq(carts.userId, hostUserId));
  const lines = cart ? await ctx.db.select().from(cartItems).where(eq(cartItems.cartId, cart.id)) : [];
  if (!cart?.restaurantId || !lines.length) {
    throw new DomainError("CART_EMPTY", "Add a dish to your cart first, so your friends know which restaurant to order from.");
  }
  if (existing && existing.restaurantId === cart.restaurantId) return groupForHost(ctx, existing);
  if (existing) await ctx.db.update(groupOrders).set({ status: "cancelled" }).where(eq(groupOrders.id, existing.id));

  const [g] = await ctx.db
    .insert(groupOrders)
    .values({
      code: randomBytes(8).toString("base64url"),
      hostUserId,
      restaurantId: cart.restaurantId,
      expiresAt: new Date(ctx.now().getTime() + GROUP_TTL_MS),
    })
    .returning();
  return groupForHost(ctx, g!);
}

export async function activeGroup(ctx: AppContext, hostUserId: string) {
  const g = await openGroupFor(ctx, hostUserId);
  return g ? groupForHost(ctx, g) : null;
}

export async function cancelGroup(ctx: AppContext, hostUserId: string) {
  const g = await openGroupFor(ctx, hostUserId);
  if (g) await ctx.db.update(groupOrders).set({ status: "cancelled" }).where(eq(groupOrders.id, g.id));
}

/** Host only: move everyone's items into the host's cart. Each line is checked again by addToCart. */
export async function mergeGroup(ctx: AppContext, hostUserId: string) {
  const g = await openGroupFor(ctx, hostUserId);
  if (!g) throw new DomainError("GROUP_NOT_FOUND", "You have no open group order.");
  const items = await itemsOf(ctx, g.id);
  if (!items.length) throw new DomainError("CART_EMPTY", "Nobody has added anything to the group order yet.");

  const [cart] = await ctx.db.select().from(carts).where(eq(carts.userId, hostUserId));
  const lines = cart ? await ctx.db.select().from(cartItems).where(eq(cartItems.cartId, cart.id)) : [];
  if (lines.length && cart?.restaurantId && cart.restaurantId !== g.restaurantId) {
    throw new DomainError("CART_RESTAURANT_MISMATCH", "Your cart now has items from another restaurant. Empty it first, then add the group's items.");
  }

  // One cart line per dish: quantities from everyone are added together.
  const byDish = new Map<string, { quantity: number; who: Set<string> }>();
  for (const it of items) {
    const e = byDish.get(it.dishId) ?? { quantity: 0, who: new Set<string>() };
    e.quantity += it.quantity;
    e.who.add(it.participantName);
    byDish.set(it.dishId, e);
  }
  const added: Array<{ dish_id: string; name: string; quantity: number; from: string[] }> = [];
  const rejected: Array<{ dish_id: string; name: string; reason: string }> = [];
  for (const [dishId, e] of byDish) {
    const name = ctx.catalog.dish(dishId)?.name ?? dishId;
    try {
      await addToCart(ctx, hostUserId, { dish_id: dishId, quantity: e.quantity, replace_cart: false });
      added.push({ dish_id: dishId, name, quantity: e.quantity, from: [...e.who] });
    } catch (err) {
      rejected.push({ dish_id: dishId, name, reason: err instanceof DomainError ? err.message : "Could not add this dish." });
    }
  }
  await ctx.db.update(groupOrders).set({ status: "merged" }).where(eq(groupOrders.id, g.id));
  return { added, rejected, cart: await viewCart(ctx, hostUserId) };
}

/** Public: what a friend sees at the share link. */
export async function viewGroup(ctx: AppContext, code: string, participantId?: string) {
  const g = await byCode(ctx, code);
  const host = await getSafetyProfile(ctx, g.hostUserId);
  const [u] = await ctx.db.select({ name: users.name }).from(users).where(eq(users.id, g.hostUserId));
  const restaurant = ctx.catalog.restaurant(g.restaurantId)!;
  const open = restaurantOpenStatus(restaurant, ctx.now(), { enforceHours: ctx.config.enforceOpenHours });
  const menu = ctx.catalog
    .menu(g.restaurantId)
    .filter((d) => checkDish(host, d).ok)
    .map((d) => dishView(d));
  return {
    code: g.code,
    status: statusOf(ctx, g),
    host_name: firstName(u?.name),
    restaurant: { restaurant_id: restaurant.id, name: restaurant.name, cuisine: restaurant.cuisine, open_now: open.open },
    rules: "Only dishes that fit the host's diet and allergies are shown. The host reviews the bill before anything is ordered.",
    items: await itemViews(ctx, g.id, participantId),
    menu,
  };
}

export async function addGroupItem(
  ctx: AppContext,
  code: string,
  input: { participant_id: string; name: string; dish_id: string; quantity: number },
) {
  const g = await byCode(ctx, code);
  if (statusOf(ctx, g) !== "open") throw new DomainError("GROUP_CLOSED", "This group order is closed.");
  const dish = ctx.catalog.dish(input.dish_id);
  if (!dish || dish.restaurantId !== g.restaurantId) {
    throw new DomainError("DISH_NOT_FOUND", "That dish is not on this restaurant's menu.");
  }
  const host = await getSafetyProfile(ctx, g.hostUserId);
  const check = checkDish(host, dish);
  if (!check.ok) {
    const r = check.reasons[0]!;
    throw new DomainError(r.code, `${dish.name} can't be added: it doesn't fit the host's ${r.code === "ALLERGEN_CONFLICT" ? "allergies" : "diet"}.`);
  }
  if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > MAX_LINE_QTY) {
    throw new DomainError("QUANTITY_INVALID", `Quantity must be from 1 to ${MAX_LINE_QTY}.`);
  }
  const existing = await itemsOf(ctx, g.id);
  if (existing.length >= MAX_GROUP_LINES) throw new DomainError("CART_TOO_LARGE", "This group order is full.");

  await ctx.db.insert(groupOrderItems).values({
    groupId: g.id,
    participantId: input.participant_id,
    participantName: input.name,
    dishId: dish.id,
    quantity: input.quantity,
  });
  return viewGroup(ctx, code, input.participant_id);
}

/** A friend removes one of their own items (the host can remove any). */
export async function removeGroupItem(ctx: AppContext, code: string, itemId: string, who: { participantId?: string; hostUserId?: string }) {
  const g = await byCode(ctx, code);
  if (statusOf(ctx, g) !== "open") throw new DomainError("GROUP_CLOSED", "This group order is closed.");
  const isHost = who.hostUserId === g.hostUserId;
  const where = isHost
    ? and(eq(groupOrderItems.id, itemId), eq(groupOrderItems.groupId, g.id))
    : and(eq(groupOrderItems.id, itemId), eq(groupOrderItems.groupId, g.id), eq(groupOrderItems.participantId, who.participantId ?? ""));
  const deleted = await ctx.db.delete(groupOrderItems).where(where).returning({ id: groupOrderItems.id });
  if (!deleted.length) throw new DomainError("NOT_FOUND", "That item is not in the group order, or it isn't yours.");
}

/* ------------------------------------------------------------------ helpers */

async function openGroupFor(ctx: AppContext, hostUserId: string): Promise<Group | undefined> {
  const rows = await ctx.db
    .select()
    .from(groupOrders)
    .where(and(eq(groupOrders.hostUserId, hostUserId), eq(groupOrders.status, "open")));
  return rows.find((g) => g.expiresAt > ctx.now());
}

async function byCode(ctx: AppContext, code: string): Promise<Group> {
  const [g] = await ctx.db.select().from(groupOrders).where(eq(groupOrders.code, code));
  if (!g) throw new DomainError("GROUP_NOT_FOUND", "This group order link is not valid.");
  return g;
}

function statusOf(ctx: AppContext, g: Group): "open" | "merged" | "cancelled" | "expired" {
  if (g.status === "open" && g.expiresAt <= ctx.now()) return "expired";
  return g.status;
}

const itemsOf = (ctx: AppContext, groupId: string) =>
  ctx.db.select().from(groupOrderItems).where(eq(groupOrderItems.groupId, groupId)).orderBy(asc(groupOrderItems.createdAt));

async function itemViews(ctx: AppContext, groupId: string, participantId?: string) {
  return (await itemsOf(ctx, groupId)).map((it) => {
    const dish = ctx.catalog.dish(it.dishId);
    return {
      item_id: it.id,
      participant_name: it.participantName,
      dish_id: it.dishId,
      name: dish?.name ?? it.dishId,
      quantity: it.quantity,
      line_total: (dish?.price ?? 0) * it.quantity,
      mine: participantId != null && it.participantId === participantId,
    };
  });
}

async function groupForHost(ctx: AppContext, g: Group) {
  const items = await itemViews(ctx, g.id);
  const restaurant = ctx.catalog.restaurant(g.restaurantId);
  return {
    code: g.code,
    status: statusOf(ctx, g),
    restaurant: { restaurant_id: g.restaurantId, name: restaurant?.name ?? g.restaurantId },
    expires_at: g.expiresAt.toISOString(),
    items,
    participants: [...new Set(items.map((i) => i.participant_name))],
    total: items.reduce((s, i) => s + i.line_total, 0),
  };
}

function firstName(name?: string | null) {
  return (name ?? "").trim().split(/\s+/)[0] || "Your friend";
}
