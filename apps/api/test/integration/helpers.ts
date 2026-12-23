import request from "supertest";
import { inject } from "vitest";
import type { Dish } from "@twiggy/core";
import { checkDish, restaurantOpenStatus } from "@twiggy/core";
import { createDb } from "@twiggy/db";
import { createApp, createContext } from "../../src/app";
import type { Config } from "../../src/config";

export async function setupApp(overrides: Partial<Config> = {}) {
  const { db, close } = createDb(inject("testDbUrl"), { max: 5 });
  const ctx = await createContext({ enforceOpenHours: false, evalTokensEnabled: true, ...overrides }, db);
  const app = createApp(ctx);
  const api = request(app);

  /** A fresh user via the eval contract. Returns a helper bound to its token. */
  async function newUser(profile: Record<string, unknown> = { diet: "veg", allergens: [], city: "Bengaluru" }) {
    const res = await api.post("/api/eval/token").send(profile);
    if (res.status !== 201) throw new Error(`eval token failed: ${res.status} ${JSON.stringify(res.body)}`);
    const token: string = res.body.token;
    const h = { Authorization: `Bearer ${token}` };
    return {
      token,
      userId: res.body.user_id as string,
      get: (url: string) => api.get(url).set(h),
      post: (url: string, body?: object) => api.post(url).set(h).send(body ?? {}),
      patch: (url: string, body: object) => api.patch(url).set(h).send(body),
      del: (url: string) => api.delete(url).set(h),
    };
  }

  /** Find a dish in the catalogue that matches a predicate, in an open restaurant in a city. */
  function findDish(city: string, pred: (d: Dish) => boolean, opts: { open?: boolean } = { open: true }): Dish {
    const d = ctx.catalog.dishes.find((x) => {
      const r = ctx.catalog.restaurant(x.restaurantId)!;
      const isOpen = restaurantOpenStatus(r, ctx.now(), { enforceHours: false }).open;
      return r.city === city && (opts.open === undefined || isOpen === opts.open) && pred(x);
    });
    if (!d) throw new Error("no dish matches");
    return d;
  }

  const safeFor = (profile: Parameters<typeof checkDish>[0]) => (d: Dish) => checkDish(profile, d).ok;

  return { app, api, ctx, newUser, findDish, safeFor, close: async () => close() };
}
