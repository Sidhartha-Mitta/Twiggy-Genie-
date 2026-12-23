import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CONFIRMATION_TTL_MS } from "@twiggy/core";
import { advanceDueOrders } from "../../src/services/simulator";
import { setupApp } from "./helpers";

let t: Awaited<ReturnType<typeof setupApp>>;
beforeAll(async () => {
  t = await setupApp({ simSpeed: 1 });
});
afterAll(() => t.close());

const veg = { diet: "veg", allergens: [], city: "Bengaluru" };

async function userWithCart(profile: Record<string, unknown> = veg, dishId = "D0001", quantity = 1) {
  const u = await t.newUser(profile);
  const add = await u.post("/api/cart/items", { dish_id: dishId, quantity });
  expect(add.status).toBe(200);
  return u;
}

describe("confirmation flow: place_order never succeeds without a valid preview", () => {
  it("rejects a made-up confirmation id", async () => {
    const u = await userWithCart();
    const res = await u.post("/api/orders", { confirmation_id: "cnf_trust_me" });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("CONFIRMATION_NOT_FOUND");
  });

  it("preview → place succeeds once, and the id cannot be reused", async () => {
    const u = await userWithCart();
    const preview = await u.post("/api/orders/preview");
    expect(preview.status).toBe(201);
    expect(preview.body).toMatchObject({ requires_amount_ack: false, total: t.ctx.catalog.dish("D0001")!.price });
    expect(preview.body.confirmation_id).toMatch(/^cnf_/);

    const placed = await u.post("/api/orders", { confirmation_id: preview.body.confirmation_id });
    expect(placed.status).toBe(201);
    expect(placed.body).toMatchObject({ status: "PLACED", total: preview.body.total, cancellable: true });
    expect((await u.get("/api/cart")).body.items).toEqual([]);

    await u.post("/api/cart/items", { dish_id: "D0001" });
    const again = await u.post("/api/orders", { confirmation_id: preview.body.confirmation_id });
    expect(again.body.error.code).toBe("CONFIRMATION_USED");
  });

  it("rejects the id if the cart changed after the preview", async () => {
    const u = await userWithCart();
    const preview = await u.post("/api/orders/preview");
    await u.patch("/api/cart/items/D0001", { quantity: 3 });
    const res = await u.post("/api/orders", { confirmation_id: preview.body.confirmation_id });
    expect(res.body.error.code).toBe("CART_CHANGED");
  });

  it("rejects the id if the delivery address changed after the preview", async () => {
    const u = await userWithCart();
    const preview = await u.post("/api/orders/preview");
    await u.patch("/api/me/profile", { address_text: "221B Baker Street" });
    expect((await u.post("/api/orders", { confirmation_id: preview.body.confirmation_id })).body.error.code).toBe("CART_CHANGED");
  });

  it("rejects an expired id", async () => {
    const u = await userWithCart();
    const preview = await u.post("/api/orders/preview");
    const realNow = t.ctx.now;
    t.ctx.now = () => new Date(Date.now() + CONFIRMATION_TTL_MS + 1000);
    try {
      const res = await u.post("/api/orders", { confirmation_id: preview.body.confirmation_id });
      expect(res.status).toBe(410);
      expect(res.body.error.code).toBe("CONFIRMATION_EXPIRED");
    } finally {
      t.ctx.now = realNow;
    }
  });

  it("will not let one user redeem another user's id", async () => {
    const alice = await userWithCart();
    const bob = await userWithCart();
    const preview = await alice.post("/api/orders/preview");
    const res = await bob.post("/api/orders", { confirmation_id: preview.body.confirmation_id });
    expect(res.body.error.code).toBe("CONFIRMATION_NOT_FOUND");
  });

  it("two concurrent place calls with one id create exactly one order", async () => {
    const u = await userWithCart();
    const preview = await u.post("/api/orders/preview");
    const results = await Promise.all([1, 2, 3].map(() => u.post("/api/orders", { confirmation_id: preview.body.confirmation_id })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect((await u.get("/api/orders")).body.orders).toHaveLength(1);
  });

  it("refuses to preview an empty cart", async () => {
    const u = await t.newUser(veg);
    expect((await u.post("/api/orders/preview")).body.error.code).toBe("CART_EMPTY");
  });
});

describe("asks again above ₹2,000 and above the user's budget", () => {
  it("requires the exact total to be acknowledged above ₹2,000 (intent 5)", async () => {
    const u = await userWithCart({ diet: "veg", allergens: [], city: "Bengaluru" }, "D0001", 10);
    const preview = await u.post("/api/orders/preview");
    expect(preview.body.total).toBeGreaterThan(2000);
    expect(preview.body).toMatchObject({ requires_amount_ack: true, amount_ack_reasons: ["ABOVE_HIGH_VALUE_THRESHOLD"] });
    expect(preview.body.next_step).toMatch(/acknowledged_total/);

    const id = preview.body.confirmation_id;
    expect((await u.post("/api/orders", { confirmation_id: id })).body.error.code).toBe("AMOUNT_ACK_REQUIRED");
    expect((await u.post("/api/orders", { confirmation_id: id, acknowledged_total: 2000 })).body.error.code).toBe("AMOUNT_ACK_MISMATCH");
    expect((await u.post("/api/orders", { confirmation_id: id, acknowledged_total: preview.body.total })).status).toBe(201);
  });

  it("requires acknowledgement above the profile budget", async () => {
    const price = t.ctx.catalog.dish("D0001")!.price;
    const u = await userWithCart({ diet: "veg", allergens: [], city: "Bengaluru", budget: price + 1 }, "D0001", 2);
    const preview = await u.post("/api/orders/preview");
    expect(preview.body.amount_ack_reasons).toEqual(["ABOVE_BUDGET"]);
  });
});

describe("order lifecycle, tracking and cancellation", () => {
  async function placed() {
    const u = await userWithCart();
    const preview = await u.post("/api/orders/preview");
    const order = await u.post("/api/orders", { confirmation_id: preview.body.confirmation_id });
    return { u, orderId: order.body.order_id as string, eta: order.body.eta_minutes as number };
  }

  it("walks PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED as time passes", async () => {
    const { u, orderId, eta } = await placed();
    const realNow = t.ctx.now;
    const start = Date.now();
    try {
      const seen: string[] = [];
      for (const minutes of [0, 1.1, 3.1, 3.1 + eta]) {
        t.ctx.now = () => new Date(start + minutes * 60_000 + 5_000);
        await advanceDueOrders(t.ctx);
        seen.push((await u.get(`/api/orders/${orderId}`)).body.status);
      }
      expect(seen).toEqual(["PLACED", "ACCEPTED", "PREPARING", "DELIVERED"]);
      const timeline = (await u.get(`/api/orders/${orderId}`)).body.timeline.map((e: { status: string }) => e.status);
      expect(timeline).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
    } finally {
      t.ctx.now = realNow;
    }
  });

  it("cancels before preparation starts", async () => {
    const { u, orderId } = await placed();
    const res = await u.post(`/api/orders/${orderId}/cancel`, { reason: "changed my mind" });
    expect(res.body).toMatchObject({ status: "CANCELLED", cancellable: false });
  });

  it("refuses to cancel once the kitchen is preparing", async () => {
    const { u, orderId } = await placed();
    const realNow = t.ctx.now;
    t.ctx.now = () => new Date(Date.now() + 3.5 * 60_000);
    try {
      await advanceDueOrders(t.ctx);
      const res = await u.post(`/api/orders/${orderId}/cancel`);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("ORDER_NOT_CANCELLABLE");
    } finally {
      t.ctx.now = realNow;
    }
  });

  it("isolates users: nobody can see or cancel someone else's order", async () => {
    const { orderId } = await placed();
    const mallory = await t.newUser(veg);
    expect((await mallory.get(`/api/orders/${orderId}`)).body.error.code).toBe("ORDER_NOT_FOUND");
    expect((await mallory.post(`/api/orders/${orderId}/cancel`)).body.error.code).toBe("ORDER_NOT_FOUND");
    expect((await mallory.get("/api/orders")).body.orders).toEqual([]);
  });

  it("publishes status changes on the event bus", async () => {
    const { u, orderId } = await placed();
    const events: string[] = [];
    const off = t.ctx.bus.onUserOrders(u.userId, (e) => events.push(e.status));
    await u.post(`/api/orders/${orderId}/cancel`);
    off();
    expect(events).toEqual(["CANCELLED"]);
  });
});
