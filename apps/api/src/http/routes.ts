import { Router, type CookieOptions, type Request, type Response } from "express";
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
import { cancelOrder, listOrders, placeOrder, previewOrder, trackOrder } from "../services/orders";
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
  r.get("/orders/:id", auth, async (req, res) => {
    res.json(await trackOrder(ctx, user(req).id, String(req.params.id)));
  });
  r.post("/orders/:id/cancel", auth, async (req, res) => {
    const reason = typeof req.body?.reason === "string" ? req.body.reason : undefined;
    res.json(await cancelOrder(ctx, user(req).id, String(req.params.id), reason));
  });

  return r;
}
