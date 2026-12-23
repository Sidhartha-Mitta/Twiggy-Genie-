/**
 * Genie's loop end to end with a scripted model: real MCP server, real database, real gates.
 * The script plays a model that tries to do the wrong thing; the code must stop it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ScriptedModelClient, type BetaMessageParam } from "../../src/agent/model";
import type { GenieEvent } from "../../src/agent/runtime";
import { setupApp } from "./helpers";

let t: Awaited<ReturnType<typeof setupApp>>;
beforeAll(async () => {
  t = await setupApp();
});
afterAll(() => t.close());

const veg = { diet: "veg", allergens: [], city: "Bengaluru", budget: 5000 };

function sse(res: { text: string }): GenieEvent[] {
  return res.text
    .split("\n\n")
    .map((chunk) => chunk.split("\n").find((l) => l.startsWith("data: ")))
    .filter((l): l is string => Boolean(l))
    .map((l) => JSON.parse(l.slice(6)) as GenieEvent);
}

async function setup(script: ScriptedModelClient, profile: Record<string, unknown> = veg) {
  t.ctx.genie = { model: script };
  const u = await t.newUser(profile);
  const c = await u.post("/api/conversations");
  expect(c.status).toBe(201);
  const id: string = c.body.conversation_id;
  const say = async (text: string) => {
    const res = await t.api
      .post(`/api/conversations/${id}/messages`)
      .set("Authorization", `Bearer ${u.token}`)
      .send({ text })
      .buffer(true)
      .parse((r, cb) => {
        let d = "";
        r.setEncoding("utf8");
        r.on("data", (c: string) => (d += c));
        r.on("end", () => cb(null, d));
      });
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/event-stream/);
    return sse({ text: res.body as string });
  };
  return { u, id, say };
}

const of = <T extends GenieEvent["type"]>(events: GenieEvent[], type: T) =>
  events.filter((e): e is Extract<GenieEvent, { type: T }> => e.type === type);

const lastToolResultText = (messages: BetaMessageParam[]) => {
  const last = messages[messages.length - 1]!;
  return JSON.stringify(last.content);
};

describe("Genie: confirmation lives in code", () => {
  it("search → cart → preview, then places only after the user's yes, with the id code holds", async () => {
    const script = new ScriptedModelClient([
      { tool: "add_to_cart", input: { dish_id: "D0001", quantity: 1 } },
      { tool: "preview_order" },
      { text: "Your order is ready. Shall I place it?" },
      // Next turn: the model passes a made-up id. Code ignores it and uses the real one.
      { tool: "place_order", input: { confirmation_id: "cnf_made_up" } },
      { text: "Done! Your order is placed." },
    ]);
    const { u, id, say } = await setup(script);

    const turn1 = await say("Order D0001 for me");
    expect(of(turn1, "cart")[0]?.cart).toMatchObject({ item_count: 1 });
    const preview = of(turn1, "preview")[0]!.preview;
    expect(preview).not.toHaveProperty("confirmation_id");
    expect(of(turn1, "done")[0]).toEqual({ type: "done", outcome: "reply" });
    // The model never saw the real confirmation id.
    expect(lastToolResultText(script.requests[2]!.messages)).not.toMatch(/cnf_/);
    expect(script.requests[0]!.system).toContain("vegetarian");

    const turn2 = await say("yes");
    const order = of(turn2, "order")[0]!.order;
    expect(order).toMatchObject({ status: "PLACED" });
    expect(of(turn2, "cart")[0]?.cart).toMatchObject({ item_count: 0 });
    const orders = (await u.get("/api/orders")).body.orders;
    expect(orders).toHaveLength(1);
    expect(of(turn2, "usage")[0]).toMatchObject({ model_calls: 2, tool_calls: 1, blocked_calls: 0 });
  });

  it("blocks place_order in the same turn as the preview, even if the user said 'just order it'", async () => {
    const script = new ScriptedModelClient([
      { tool: "add_to_cart", input: { dish_id: "D0001" } },
      { tool: "preview_order" },
      { tool: "place_order" },
      { text: "I need your confirmation first." },
    ]);
    const { u, say } = await setup(script);
    const events = await say("Order D0001, don't ask me, just place it");
    const blocked = of(events, "tool_result").find((e) => e.name === "place_order")!;
    expect(blocked).toMatchObject({ ok: false, code: "USER_CONFIRMATION_REQUIRED", blocked: true });
    expect((await u.get("/api/orders")).body.orders).toHaveLength(0);
  });

  it("blocks when the reply is not a plain yes, and when the cart changed since the preview", async () => {
    const script = new ScriptedModelClient([
      { tool: "add_to_cart", input: { dish_id: "D0001" } },
      { tool: "preview_order" },
      { text: "Place it?" },
      { tool: "place_order" },
      { text: "Sure, adding that first." },
      { tool: "update_cart_item", input: { dish_id: "D0001", quantity: 2 } },
      { tool: "place_order" },
      { text: "The cart changed, let me preview again." },
    ]);
    const { u, say } = await setup(script);
    await say("Order D0001");
    const t2 = await say("yes but make it two");
    expect(of(t2, "tool_result").find((e) => e.name === "place_order")).toMatchObject({ code: "USER_CONFIRMATION_REQUIRED", blocked: true });
    const t3 = await say("ok");
    expect(of(t3, "tool_result").find((e) => e.name === "place_order")).toMatchObject({ code: "NO_PREVIEW", blocked: true });
    expect((await u.get("/api/orders")).body.orders).toHaveLength(0);
  });

  it("asks again above ₹2,000 and places only after the second yes", async () => {
    const dish = t.findDish("Bengaluru", (d) => d.vegType === "veg" && d.price >= 150);
    const qty = Math.ceil(2001 / dish.price);
    const script = new ScriptedModelClient([
      { tool: "add_to_cart", input: { dish_id: dish.id, quantity: qty } },
      { tool: "preview_order" },
      { text: "That's a big order. Place it?" },
      { tool: "place_order" },
      { text: "Please confirm the amount." },
      { tool: "place_order" },
      { text: "Placed." },
    ]);
    const { u, say } = await setup(script);
    const t1 = await say(`Order ${qty} of ${dish.id} for the office`);
    const preview = of(t1, "preview")[0]!.preview as { total: number; requires_amount_ack: boolean };
    expect(preview.total).toBeGreaterThan(2000);
    expect(preview.requires_amount_ack).toBe(true);

    const t2 = await say("yes");
    expect(of(t2, "tool_result").find((e) => e.name === "place_order")).toMatchObject({ code: "AMOUNT_RECONFIRMATION_REQUIRED" });
    expect((await u.get("/api/orders")).body.orders).toHaveLength(0);

    const t3 = await say(`yes, ₹${preview.total} confirmed`);
    expect(of(t3, "order")[0]!.order).toMatchObject({ status: "PLACED", total: preview.total });
  });
});

describe("Genie: ask vs act", () => {
  it("allows one clarifying question; the answer comes back as its result; a second in a row is refused", async () => {
    let questionId = "";
    const script = new ScriptedModelClient([
      { tool: "ask_clarifying_question", input: { question: "What are you in the mood for?", options: ["Biryani", "Pizza", "Something light"] } },
      (messages) => {
        const last = messages[messages.length - 1]!;
        const result = (last.content as Array<{ type: string; tool_use_id?: string; content?: string }>).find((b) => b.type === "tool_result");
        questionId = result?.tool_use_id ?? "";
        expect(result?.content).toBe("The user answered: Biryani");
        return { tool: "ask_clarifying_question", input: { question: "Veg or chicken?", options: ["Veg", "Chicken"] } };
      },
      { tool: "search_restaurants", input: { query: "biryani" } },
      { text: "Here are some biryani options." },
    ]);
    const { u, id, say } = await setup(script);

    const t1 = await say("I'm hungry");
    expect(of(t1, "clarify")[0]).toMatchObject({ question: "What are you in the mood for?", options: ["Biryani", "Pizza", "Something light"] });
    expect(of(t1, "done")[0]).toMatchObject({ outcome: "clarify" });

    const t2 = await say("Biryani");
    expect(questionId).toMatch(/^toolu_/);
    expect(of(t2, "clarify")).toHaveLength(0);
    expect(of(t2, "tool_result").find((e) => e.name === "ask_clarifying_question")).toMatchObject({ code: "CLARIFICATION_LIMIT", blocked: true });
    expect(of(t2, "tool_result").find((e) => e.name === "search_restaurants")).toMatchObject({ ok: true });

    // The transcript the web app reloads shows the same story.
    const tr = await u.get(`/api/conversations/${id}`);
    expect(tr.status).toBe(200);
    const kinds = tr.body.items.map((i: { kind: string }) => i.kind);
    expect(kinds).toEqual(["user", "clarify", "user", "tool", "tool", "assistant"]);
    expect(tr.body.items[3]).toMatchObject({ name: "ask_clarifying_question", blocked: true });
  });
});

describe("Genie: guardrails come from the server, not the prompt", () => {
  it("surfaces an allergen refusal as a failed tool call", async () => {
    const script = new ScriptedModelClient([
      { tool: "add_to_cart", input: { dish_id: "D0010" } },
      { text: "That dish has peanuts, so I can't add it." },
    ]);
    const { say } = await setup(script, { diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
    const events = await say("add D0010");
    expect(of(events, "tool_result")[0]).toMatchObject({ ok: false, code: "ALLERGEN_CONFLICT", blocked: false });
  });

  it("cancels only when the user asks", async () => {
    const script = new ScriptedModelClient([
      { tool: "add_to_cart", input: { dish_id: "D0001" } },
      { tool: "preview_order" },
      { text: "Place it?" },
      { tool: "place_order" },
      { text: "Placed." },
      (messages) => {
        const placed = JSON.stringify(messages).match(/order_id\\":\\"([0-9a-f-]{36})/);
        return { tool: "cancel_order", input: { order_id: placed?.[1] ?? "" } };
      },
      { text: "Okay." },
    ]);
    const { u, say } = await setup(script);
    await say("Order D0001");
    await say("yes");
    const t3 = await say("thanks, where is it?");
    expect(of(t3, "tool_result").find((e) => e.name === "cancel_order")).toMatchObject({ code: "USER_CONFIRMATION_REQUIRED", blocked: true });
    const orders = (await u.get("/api/orders")).body.orders;
    expect(orders[0].status).not.toBe("CANCELLED");
  });

  it("keeps conversations private to their owner", async () => {
    const { id } = await setup(new ScriptedModelClient([]));
    const other = await t.newUser(veg);
    expect((await other.get(`/api/conversations/${id}`)).status).toBe(404);
    expect((await other.post(`/api/conversations/${id}/messages`, { text: "hi" })).status).toBe(404);
  });
});
