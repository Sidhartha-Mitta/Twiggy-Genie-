import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkDish } from "@twiggy/core";
import { setupApp } from "./helpers";

let t: Awaited<ReturnType<typeof setupApp>>;
beforeAll(async () => {
  t = await setupApp();
});
afterAll(() => t.close());

const veg = { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 3000 };

async function order(u: Awaited<ReturnType<typeof t.newUser>>, dishId: string, quantity = 1) {
  await u.post("/api/cart/items", { dish_id: dishId, quantity, replace_cart: true });
  const p = await u.post("/api/orders/preview");
  const placed = await u.post("/api/orders", { confirmation_id: p.body.confirmation_id, acknowledged_total: p.body.total });
  expect(placed.status).toBe(201);
  return placed.body.order_id as string;
}

describe("preference memory: the user's usual", () => {
  it("is empty with no orders, then ranks restaurants by how often they were ordered from", async () => {
    const u = await t.newUser(veg);
    expect((await u.get("/api/me/usual")).body.usual).toEqual([]);

    const safe = t.safeFor({ diet: "veg", allergens: ["peanut"] });
    const a = t.findDish("Bengaluru", safe);
    const b = t.findDish("Bengaluru", (d) => safe(d) && d.restaurantId !== a.restaurantId);
    await order(u, a.id, 2);
    await order(u, a.id, 1);
    await order(u, b.id, 1);
    const cancelled = await order(u, b.id, 1);
    await u.post(`/api/orders/${cancelled}/cancel`);

    const usual = (await u.get("/api/me/usual")).body.usual;
    expect(usual.map((x: { restaurant_id: string }) => x.restaurant_id)).toEqual([a.restaurantId, b.restaurantId]);
    expect(usual[0]).toMatchObject({ orders: 2, dishes: [{ dish_id: a.id, times: 2, usual_quantity: 1 }] });
    expect(usual[1].orders).toBe(1); // the cancelled order does not count
  });

  it("goes into a new Genie chat's system prompt", async () => {
    const u = await t.newUser(veg);
    const safe = t.safeFor({ diet: "veg", allergens: ["peanut"] });
    const a = t.findDish("Bengaluru", safe);
    await order(u, a.id);
    const c = await u.post("/api/conversations");
    expect(c.status).toBe(201);
    const [row] = await t.ctx.db.query.conversations.findMany({ where: (x, { eq }) => eq(x.id, c.body.conversation_id) });
    expect(row!.systemPrompt).toContain("# Their usual");
    expect(row!.systemPrompt).toContain(`[${a.id}]`);
  });
});

describe("live order tracking over server-sent events", () => {
  it("pushes the user's order status changes, and only theirs", async () => {
    const server = t.app.listen(0);
    const port = (server.address() as AddressInfo).port;
    try {
      const u = await t.newUser(veg);
      const other = await t.newUser(veg);
      const ctrl = new AbortController();
      const res = await fetch(`http://127.0.0.1:${port}/api/orders/events`, { headers: { Authorization: `Bearer ${u.token}` }, signal: ctrl.signal });
      expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
      const reader = res.body!.getReader();

      const safe = t.safeFor({ diet: "veg", allergens: ["peanut"] });
      await order(other, t.findDish("Bengaluru", safe).id); // must not appear
      const mine = await order(u, t.findDish("Bengaluru", safe).id);

      let text = "";
      const deadline = Date.now() + 3000;
      while (!text.includes(mine) && Date.now() < deadline) {
        const { value } = await reader.read();
        text += new TextDecoder().decode(value);
      }
      ctrl.abort();
      const events = text
        .split("\n\n")
        .filter((b) => b.startsWith("event: order"))
        .map((b) => JSON.parse(b.split("\ndata: ")[1]!));
      expect(events).toEqual([{ order_id: mine, status: "PLACED", at: expect.any(String) }]);
    } finally {
      server.close();
    }
  });

  it("needs a signed-in user", async () => {
    expect((await t.api.get("/api/orders/events")).status).toBe(401);
  });
});

describe("group orders", () => {
  const host = { diet: "veg", allergens: ["dairy"], city: "Bengaluru", budget: 5000 };
  const hostSafe = (d: Parameters<typeof checkDish>[1]) => checkDish({ diet: "veg", allergens: ["dairy"] }, d).ok;

  it("needs a cart first, so friends know the restaurant", async () => {
    const u = await t.newUser(host);
    const res = await u.post("/api/groups");
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("CART_EMPTY");
  });

  it("lets friends add only what fits the host, then merges into the host's cart", async () => {
    const u = await t.newUser(host);
    const first = t.findDish("Bengaluru", (d) => hostSafe(d) && t.ctx.catalog.menu(d.restaurantId).filter(hostSafe).length >= 2 && t.ctx.catalog.menu(d.restaurantId).some((x) => !hostSafe(x)));
    await u.post("/api/cart/items", { dish_id: first.id, quantity: 1 });
    const created = await u.post("/api/groups");
    expect(created.status).toBe(201);
    const code: string = created.body.group.code;
    expect(code).toMatch(/^[A-Za-z0-9_-]{8,16}$/);

    // A friend (no account) sees a menu already filtered for the host.
    const view = await t.api.get(`/api/groups/${code}`);
    expect(view.status).toBe(200);
    expect(view.body.restaurant.restaurant_id).toBe(first.restaurantId);
    const menuIds = new Set(view.body.menu.map((d: { dish_id: string }) => d.dish_id));
    for (const d of t.ctx.catalog.menu(first.restaurantId)) expect(menuIds.has(d.id)).toBe(hostSafe(d));

    // Adding a dish that breaks the host's rules is refused, even by calling the API directly.
    const unsafe = t.ctx.catalog.menu(first.restaurantId).find((x) => !hostSafe(x))!;
    const refused = await t.api.post(`/api/groups/${code}/items`).send({ participant_id: "friend-aaaa-1111", name: "Ravi", dish_id: unsafe.id, quantity: 1 });
    expect(refused.status).toBe(422);

    // A dish from another restaurant is refused too.
    const elsewhere = t.findDish("Bengaluru", (d) => hostSafe(d) && d.restaurantId !== first.restaurantId);
    expect((await t.api.post(`/api/groups/${code}/items`).send({ participant_id: "friend-aaaa-1111", name: "Ravi", dish_id: elsewhere.id })).status).toBe(404);

    const second = t.ctx.catalog.menu(first.restaurantId).filter(hostSafe).find((x) => x.id !== first.id)!;
    const added = await t.api.post(`/api/groups/${code}/items`).send({ participant_id: "friend-aaaa-1111", name: "Ravi", dish_id: second.id, quantity: 2 });
    expect(added.status).toBe(201);
    await t.api.post(`/api/groups/${code}/items`).send({ participant_id: "friend-bbbb-2222", name: "Meera", dish_id: first.id, quantity: 1 });

    // Friends can remove only their own items.
    const meeraItem = (await t.api.get(`/api/groups/${code}?participant_id=friend-bbbb-2222`)).body.items.find((i: { mine: boolean }) => i.mine);
    expect((await t.api.delete(`/api/groups/${code}/items/${meeraItem.item_id}?participant_id=friend-aaaa-1111`)).status).toBe(404);

    const active = (await u.get("/api/groups/active")).body.group;
    expect(active.participants.sort()).toEqual(["Meera", "Ravi"]);

    const merged = await u.post("/api/groups/active/merge");
    expect(merged.status).toBe(200);
    expect(merged.body.rejected).toEqual([]);
    const lines = Object.fromEntries(merged.body.cart.items.map((i: { dish_id: string; quantity: number }) => [i.dish_id, i.quantity]));
    expect(lines).toEqual({ [first.id]: 2, [second.id]: 2 }); // host's 1 + Meera's 1, and Ravi's 2

    // Once merged, the link is closed.
    const late = await t.api.post(`/api/groups/${code}/items`).send({ participant_id: "friend-aaaa-1111", name: "Ravi", dish_id: second.id });
    expect(late.status).toBe(410);
    expect((await u.get("/api/groups/active")).body.group).toBeNull();
  });

  it("rejects an unknown link", async () => {
    expect((await t.api.get("/api/groups/doesnotexist")).status).toBe(404);
  });
});
