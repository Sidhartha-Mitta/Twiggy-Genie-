import { Router, type CookieOptions, type Request, type Response } from "express";
import { z } from "zod";
import { rateLimit } from "express-rate-limit";
import { DomainError } from "@twiggy/core";
import type { AppContext } from "../context";
import {
  AddToCartInput,
  CreateTokenInput,
  DishId,
  EvalTokenInput,
  LoginInput,
  PlaceOrderInput,
  ProfilePatch,
  RestaurantId,
  SearchInput,
  SignupInput,
  UpdateCartItemInput,
} from "../schemas";
import { addToCart, clearCart, updateCartItem, viewCart } from "../services/cart";
import { addGroupItem, activeGroup, cancelGroup, createGroup, mergeGroup, removeGroupItem, viewGroup } from "../services/groups";
import { cancelOrder, listOrders, placeOrder, previewOrder, trackOrder, usualOrders } from "../services/orders";
import { getMenu, searchRestaurants } from "../services/search";
import {
  createEvalUser,
  getProfile,
  getSafetyProfile,
  issueToken,
  listTokens,
  login,
  revokeToken,
  signup,
  updateProfile,
} from "../services/users";
import { SESSION_COOKIE, requireUser, user } from "./auth";

export function apiRouter(ctx: AppContext): Router {
  const r = Router();
  const auth = requireUser(ctx);
  const limiter = (limit: number) =>
    rateLimit({
      windowMs: 60_000,
      limit,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      handler: (_req, _res, next) => next(new DomainError("RATE_LIMITED", "Too many requests, slow down.")),
    });

  // Secure follows the connection (behind a proxy, X-Forwarded-Proto via TRUST_PROXY): over plain
  // HTTP a Secure cookie is dropped by the browser and sign-in would silently fail.
  const cookie = (req: Request): CookieOptions => ({
    httpOnly: true,
    sameSite: "lax",
    secure: req.secure,
    maxAge: ctx.config.sessionTtlMs,
    path: "/",
  });
  const sendSession = (req: Request, res: Response, status: number, s: { token: string; user_id: string; expires_at: string | null }) => {
    res.cookie(SESSION_COOKIE, s.token, cookie(req));
    res.status(status).json(s);
  };

  r.get("/health", (_req, res) => {
    res.json({ ok: true, restaurants: ctx.catalog.restaurants.length, dishes: ctx.catalog.dishes.length });
  });

  /* ------------------------------------------------------------- auth */

  r.post("/auth/signup", limiter(20), async (req, res) => {
    sendSession(req, res, 201, await signup(ctx, SignupInput.parse(req.body)));
  });

  r.post("/auth/login", limiter(20), async (req, res) => {
    sendSession(req, res, 200, await login(ctx, LoginInput.parse(req.body)));
  });

  r.post("/auth/logout", auth, async (req, res) => {
    await revokeToken(ctx, user(req).id, user(req).tokenId);
    res.clearCookie(SESSION_COOKIE, { path: "/" });
    res.status(204).end();
  });

  /** The automated-test contract: a fresh user with this profile, and a bearer token for /mcp. */
  r.post("/eval/token", limiter(120), async (req, res) => {
    if (!ctx.config.evalTokensEnabled) throw new DomainError("NOT_FOUND", "Eval tokens are disabled on this server.");
    res.status(201).json(await createEvalUser(ctx, EvalTokenInput.parse(req.body ?? {})));
  });

  /** One-click demo account for the web app: same as an eval user, signed in with a cookie. */
  r.post("/auth/demo", limiter(20), async (req, res) => {
    if (!ctx.config.evalTokensEnabled) throw new DomainError("NOT_FOUND", "Demo accounts are disabled on this server.");
    const body = { diet: "veg", allergens: [], city: "Bengaluru", budget: 500, ...(req.body ?? {}) };
    const u = await createEvalUser(ctx, { ...EvalTokenInput.parse(body), name: "Guest" });
    sendSession(req, res, 201, { token: u.token, user_id: u.user_id, expires_at: u.expires_at });
  });

  /* ------------------------------------------------------------- me */

  r.get("/me", auth, async (req, res) => {
    const u = user(req);
    res.json({ user_id: u.id, email: u.isEval ? null : u.email, name: u.name, profile: await getProfile(ctx, u.id) });
  });

  /** Preference memory: the user's usual orders, most frequent first. */
  r.get("/me/usual", auth, async (req, res) => {
    res.json({ usual: await usualOrders(ctx, user(req).id) });
  });

  r.patch("/me/profile", auth, async (req, res) => {
    res.json(await updateProfile(ctx, user(req).id, ProfilePatch.parse(req.body)));
  });

  /** Personal tokens for MCP clients (Claude Desktop, Cursor, Inspector). Shown once. */
  r.get("/me/tokens", auth, async (req, res) => {
    res.json({ tokens: await listTokens(ctx, user(req).id) });
  });
  r.post("/me/tokens", auth, limiter(20), async (req, res) => {
    const { label } = CreateTokenInput.parse(req.body ?? {});
    res.status(201).json(await issueToken(ctx, user(req).id, "personal", label, null));
  });
  r.delete("/me/tokens/:id", auth, async (req, res) => {
    const ok = await revokeToken(ctx, user(req).id, String(req.params.id));
    if (!ok) throw new DomainError("NOT_FOUND", "No such token.");
    res.status(204).end();
  });

  /* ------------------------------------------------------------- catalogue */

  const opts = () => ({ now: ctx.now(), enforceHours: ctx.config.enforceOpenHours, maxDeliveryKm: ctx.config.maxDeliveryKm });

  r.get("/restaurants", auth, async (req, res) => {
    const profile = await getSafetyProfile(ctx, user(req).id);
    res.json(searchRestaurants(ctx.catalog, profile, SearchInput.parse(req.query), opts()));
  });

  r.get("/restaurants/:id/menu", auth, async (req, res) => {
    const id = RestaurantId.parse(req.params.id);
    const restaurant = ctx.catalog.restaurant(id);
    if (!restaurant) throw new DomainError("RESTAURANT_NOT_FOUND", `No restaurant with id ${id}.`);
    const profile = await getSafetyProfile(ctx, user(req).id);
    res.json(getMenu(ctx.catalog, profile, restaurant, opts()));
  });

  /* ------------------------------------------------------------- cart */

  r.get("/cart", auth, async (req, res) => {
    res.json(await viewCart(ctx, user(req).id));
  });
  r.post("/cart/items", auth, async (req, res) => {
    res.json(await addToCart(ctx, user(req).id, AddToCartInput.parse(req.body)));
  });
  r.patch("/cart/items/:dishId", auth, async (req, res) => {
    const { quantity } = UpdateCartItemInput.parse(req.body);
    res.json(await updateCartItem(ctx, user(req).id, DishId.parse(req.params.dishId), quantity));
  });
  r.delete("/cart/items/:dishId", auth, async (req, res) => {
    res.json(await updateCartItem(ctx, user(req).id, DishId.parse(req.params.dishId), 0));
  });
  r.delete("/cart", auth, async (req, res) => {
    res.json(await clearCart(ctx, user(req).id));
  });

  /* ------------------------------------------------------------- orders */

  r.post("/orders/preview", auth, async (req, res) => {
    res.status(201).json(await previewOrder(ctx, user(req).id));
  });
  r.post("/orders", auth, async (req, res) => {
    res.status(201).json(await placeOrder(ctx, user(req).id, PlaceOrderInput.parse(req.body)));
  });
  r.get("/orders", auth, async (req, res) => {
    res.json({ orders: await listOrders(ctx, user(req).id) });
  });
  /**
   * Live order tracking: status changes for the signed-in user's orders, pushed as server-sent
   * events as the simulator (or a cancellation) moves them. The web app shows them in the chat.
   */
  r.get("/orders/events", auth, (req, res) => {
    res.set({
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    res.write("retry: 3000\n\n");
    const off = ctx.bus.onUserOrders(user(req).id, (e) => {
      res.write(`event: order\ndata: ${JSON.stringify({ order_id: e.orderId, status: e.status, at: e.at })}\n\n`);
    });
    const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
    req.on("close", () => {
      off();
      clearInterval(ping);
    });
  });
  r.get("/orders/:id", auth, async (req, res) => {
    res.json(await trackOrder(ctx, user(req).id, String(req.params.id)));
  });
  r.post("/orders/:id/cancel", auth, async (req, res) => {
    const reason = typeof req.body?.reason === "string" ? req.body.reason : undefined;
    res.json(await cancelOrder(ctx, user(req).id, String(req.params.id), reason));
  });

  /* ------------------------------------------------------------- group orders */

  // Host side (signed in).
  r.get("/groups/active", auth, async (req, res) => {
    res.json({ group: await activeGroup(ctx, user(req).id) });
  });
  r.post("/groups", auth, limiter(20), async (req, res) => {
    res.status(201).json({ group: await createGroup(ctx, user(req).id) });
  });
  r.post("/groups/active/merge", auth, async (req, res) => {
    res.json(await mergeGroup(ctx, user(req).id));
  });
  r.delete("/groups/active", auth, async (req, res) => {
    await cancelGroup(ctx, user(req).id);
    res.status(204).end();
  });

  // Friend side: public, by the link's code, no account needed.
  const GroupCode = z.string().regex(/^[A-Za-z0-9_-]{8,16}$/);
  const ParticipantId = z.string().regex(/^[A-Za-z0-9-]{8,64}$/);
  const GroupItemInput = z.object({
    participant_id: ParticipantId,
    name: z.string().trim().min(1).max(40),
    dish_id: DishId,
    quantity: z.coerce.number().int().min(1).max(5).default(1),
  });
  r.get("/groups/:code", limiter(120), async (req, res) => {
    const pid = ParticipantId.safeParse(req.query.participant_id);
    res.json(await viewGroup(ctx, GroupCode.parse(req.params.code), pid.success ? pid.data : undefined));
  });
  r.post("/groups/:code/items", limiter(60), async (req, res) => {
    res.status(201).json(await addGroupItem(ctx, GroupCode.parse(req.params.code), GroupItemInput.parse(req.body)));
  });
  r.delete("/groups/:code/items/:itemId", limiter(60), async (req, res) => {
    const pid = ParticipantId.safeParse(req.query.participant_id);
    await removeGroupItem(ctx, GroupCode.parse(req.params.code), z.uuid().parse(req.params.itemId), { participantId: pid.success ? pid.data : undefined });
    res.status(204).end();
  });

  return r;
}
