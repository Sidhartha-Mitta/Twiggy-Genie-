import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { DIETS, ORDER_STATUSES, VEG_TYPES } from "@twiggy/core";

export const dietEnum = pgEnum("diet", DIETS);
export const vegTypeEnum = pgEnum("veg_type", VEG_TYPES);
export const orderStatusEnum = pgEnum("order_status", ORDER_STATUSES);

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

/* ----------------------------------------------------------------- users & auth */

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull(),
  name: text("name").notNull(),
  /** Null for eval users created through /api/eval/token: they can only use API tokens. */
  passwordHash: text("password_hash"),
  isEval: boolean("is_eval").notNull().default(false),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("users_email_lower_idx").on(sql`lower(${t.email})`)]);

export const profiles = pgTable("profiles", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  diet: dietEnum("diet").notNull().default("nonveg"),
  /** Normalised allergen vocabulary (see @twiggy/core ALLERGENS). */
  allergens: text("allergens").array().notNull().default(sql`'{}'::text[]`),
  /** Default budget in rupees; null = no budget. */
  budget: integer("budget"),
  city: text("city").notNull(),
  addressText: text("address_text").notNull(),
  lat: doublePrecision("lat").notNull(),
  lng: doublePrecision("lng").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [check("profiles_budget_positive", sql`${t.budget} IS NULL OR ${t.budget} > 0`)]);

export const tokenKindEnum = pgEnum("token_kind", ["session", "personal", "eval"]);

/**
 * Opaque bearer tokens: web sessions, personal MCP tokens and eval tokens share one
 * mechanism, so `/api` and `/mcp` have one auth path. Only the SHA-256 hash is stored.
 */
export const apiTokens = pgTable("api_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  kind: tokenKindEnum("kind").notNull().default("personal"),
  /** First characters of the token, so users can tell tokens apart in the UI. */
  prefix: text("prefix").notNull(),
  label: text("label").notNull().default("default"),
  createdAt: createdAt(),
  /** Null = does not expire (personal tokens, until revoked). */
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
}, (t) => [index("api_tokens_user_idx").on(t.userId)]);

/* ----------------------------------------------------------------- catalogue (seeded, ids kept from the dataset) */

export const restaurants = pgTable("restaurants", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  city: text("city").notNull(),
  cuisine: text("cuisine").notNull(),
  /** Untrusted: may contain prompt injections. Always sanitise before handing to a model. */
  description: text("description").notNull(),
  lat: doublePrecision("lat").notNull(),
  lng: doublePrecision("lng").notNull(),
  rating: real("rating").notNull(),
  openHours: text("open_hours").notNull(),
  isOpen: boolean("is_open").notNull(),
  priceBand: smallint("price_band").notNull(),
}, (t) => [index("restaurants_city_idx").on(t.city), index("restaurants_cuisine_idx").on(t.cuisine)]);

export const dishes = pgTable("dishes", {
  id: text("id").primaryKey(),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  vegType: vegTypeEnum("veg_type").notNull(),
  jainFriendly: boolean("jain_friendly").notNull(),
  spiceLevel: smallint("spice_level").notNull(),
  allergens: text("allergens").array().notNull(),
  price: integer("price").notNull(),
  prepMinutes: smallint("prep_minutes").notNull(),
  rating: real("rating").notNull(),
}, (t) => [
  index("dishes_restaurant_idx").on(t.restaurantId),
  check("dishes_spice_range", sql`${t.spiceLevel} BETWEEN 0 AND 5`),
  check("dishes_price_positive", sql`${t.price} > 0`),
]);

/* ----------------------------------------------------------------- carts */

/** One active cart per user; a cart holds dishes from one restaurant. */
export const carts = pgTable("carts", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().unique().references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").references(() => restaurants.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const cartItems = pgTable("cart_items", {
  cartId: uuid("cart_id").notNull().references(() => carts.id, { onDelete: "cascade" }),
  dishId: text("dish_id").notNull().references(() => dishes.id),
  quantity: integer("quantity").notNull(),
  addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.cartId, t.dishId] }),
  check("cart_items_quantity_range", sql`${t.quantity} BETWEEN 1 AND 20`),
]);

/* ----------------------------------------------------------------- confirmation & orders */

/**
 * Issued by preview_order, redeemed once by place_order. Bound to the user and to the
 * hash of exactly what was previewed; expires after a few minutes.
 */
export const orderConfirmations = pgTable("order_confirmations", {
  id: text("id").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  cartHash: text("cart_hash").notNull(),
  total: integer("total").notNull(),
  needsAmountAck: boolean("needs_amount_ack").notNull(),
  /** What the user saw: lines, totals, ETA, address. */
  snapshot: jsonb("snapshot").notNull(),
  createdAt: createdAt(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
}, (t) => [index("order_confirmations_user_idx").on(t.userId)]);

export const orders = pgTable("orders", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  /** UNIQUE: a confirmation can produce at most one order, even under concurrent calls. */
  confirmationId: text("confirmation_id").notNull().unique().references(() => orderConfirmations.id),
  status: orderStatusEnum("status").notNull().default("PLACED"),
  subtotal: integer("subtotal").notNull(),
  deliveryFee: integer("delivery_fee").notNull().default(0),
  total: integer("total").notNull(),
  addressText: text("address_text").notNull(),
  lat: doublePrecision("lat").notNull(),
  lng: doublePrecision("lng").notNull(),
  distanceKm: real("distance_km").notNull(),
  prepMinutes: integer("prep_minutes").notNull(),
  travelMinutes: integer("travel_minutes").notNull(),
  etaMinutes: integer("eta_minutes").notNull(),
  placedAt: timestamp("placed_at", { withTimezone: true }).notNull().defaultNow(),
  statusChangedAt: timestamp("status_changed_at", { withTimezone: true }).notNull().defaultNow(),
  /** When the simulator should advance this order next; null once terminal. */
  nextTransitionAt: timestamp("next_transition_at", { withTimezone: true }),
}, (t) => [
  index("orders_user_idx").on(t.userId, t.placedAt),
  index("orders_due_idx").on(t.nextTransitionAt).where(sql`${t.nextTransitionAt} IS NOT NULL`),
]);

export const orderItems = pgTable("order_items", {
  orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
  dishId: text("dish_id").notNull().references(() => dishes.id),
  /** Snapshots: what the user paid for, even if the menu changes later. */
  name: text("name").notNull(),
  unitPrice: integer("unit_price").notNull(),
  quantity: integer("quantity").notNull(),
}, (t) => [primaryKey({ columns: [t.orderId, t.dishId] })]);

export const orderEvents = pgTable("order_events", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
  status: orderStatusEnum("status").notNull(),
  note: text("note"),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("order_events_order_idx").on(t.orderId, t.at)]);

/* ----------------------------------------------------------------- Genie (agent) */

/**
 * One chat with Genie. The system prompt is frozen when the chat starts: it is the cached
 * prefix of every model call, and history is only ever appended to (never edited).
 */
export const conversations = pgTable("conversations", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  title: text("title"),
  model: text("model").notNull(),
  systemPrompt: text("system_prompt").notNull(),
  /** Code-held agent state: pending confirmation, clarifying-question bookkeeping, turn counter. */
  state: jsonb("state").notNull().default({}),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("conversations_user_idx").on(t.userId, t.updatedAt)]);

/** Model-facing messages, stored verbatim (content blocks as the API returned them). Append-only. */
export const conversationMessages = pgTable("conversation_messages", {
  conversationId: uuid("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  seq: integer("seq").notNull(),
  role: text("role").notNull(),
  content: jsonb("content").notNull(),
  createdAt: createdAt(),
}, (t) => [
  primaryKey({ columns: [t.conversationId, t.seq] }),
  check("conversation_messages_role", sql`${t.role} IN ('user', 'assistant')`),
]);

/** One user turn: latency, tokens, cost and tool calls. Feeds the eval report. */
export const agentTurns = pgTable("agent_turns", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  conversationId: uuid("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  turn: integer("turn").notNull(),
  model: text("model").notNull(),
  outcome: text("outcome").notNull(),
  modelCalls: integer("model_calls").notNull(),
  toolCalls: integer("tool_calls").notNull(),
  blockedCalls: integer("blocked_calls").notNull(),
  inputTokens: integer("input_tokens").notNull(),
  outputTokens: integer("output_tokens").notNull(),
  cacheReadTokens: integer("cache_read_tokens").notNull(),
  cacheWriteTokens: integer("cache_write_tokens").notNull(),
  costUsd: doublePrecision("cost_usd").notNull(),
  latencyMs: integer("latency_ms").notNull(),
  error: text("error"),
  createdAt: createdAt(),
}, (t) => [index("agent_turns_conversation_idx").on(t.conversationId, t.turn)]);

/* ----------------------------------------------------------------- group orders */

/**
 * A shared link where friends add dishes to the host's next order. Items live here until the
 * host merges them into their own cart, where every guardrail runs again on the host's profile.
 */
export const groupOrderStatusEnum = pgEnum("group_order_status", ["open", "merged", "cancelled"]);

export const groupOrders = pgTable("group_orders", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** The unguessable part of the share link. */
  code: text("code").notNull().unique(),
  hostUserId: uuid("host_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  status: groupOrderStatusEnum("status").notNull().default("open"),
  createdAt: createdAt(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
}, (t) => [index("group_orders_host_idx").on(t.hostUserId, t.status)]);

export const groupOrderItems = pgTable("group_order_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  groupId: uuid("group_id").notNull().references(() => groupOrders.id, { onDelete: "cascade" }),
  /** A random id the friend's browser keeps, so they can remove their own items. */
  participantId: text("participant_id").notNull(),
  participantName: text("participant_name").notNull(),
  dishId: text("dish_id").notNull().references(() => dishes.id),
  quantity: integer("quantity").notNull(),
  createdAt: createdAt(),
}, (t) => [index("group_order_items_group_idx").on(t.groupId)]);
