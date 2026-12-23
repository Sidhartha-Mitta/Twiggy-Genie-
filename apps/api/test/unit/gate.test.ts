import { describe, expect, it } from "vitest";
import { gateCancelOrder, gateClarify, gatePlaceOrder, type ConversationState } from "../../src/agent/gate";

const now = new Date("2026-06-01T12:00:00Z");
const later = new Date(now.getTime() + 5 * 60_000).toISOString();
const pending = (over: Partial<NonNullable<ConversationState["pending"]>> = {}) => ({
  confirmationId: "cnf_real",
  total: 420,
  needsAmountAck: false,
  previewTurn: 1,
  expiresAt: later,
  ...over,
});

describe("gatePlaceOrder", () => {
  it("refuses without a preview", () => {
    const d = gatePlaceOrder({ turn: 2, userText: "yes" }, now);
    expect(d).toMatchObject({ allow: false, code: "NO_PREVIEW" });
  });

  it("refuses in the same turn the preview was made, even if the user said yes up front", () => {
    const d = gatePlaceOrder({ turn: 1, userText: "order paneer, yes place it", pending: pending() }, now);
    expect(d).toMatchObject({ allow: false, code: "USER_CONFIRMATION_REQUIRED" });
  });

  it("refuses when the user's reply is not a clear yes", () => {
    const d = gatePlaceOrder({ turn: 2, userText: "yes but add a coke", pending: pending() }, now);
    expect(d).toMatchObject({ allow: false, code: "USER_CONFIRMATION_REQUIRED" });
  });

  it("refuses an expired preview", () => {
    const d = gatePlaceOrder({ turn: 2, userText: "yes", pending: pending({ expiresAt: now.toISOString() }) }, now);
    expect(d).toMatchObject({ allow: false, code: "PREVIEW_EXPIRED" });
  });

  it("allows after a later yes, supplying the real confirmation id itself", () => {
    const d = gatePlaceOrder({ turn: 2, userText: "haan kar do", pending: pending() }, now);
    expect(d).toEqual({ allow: true, args: { confirmation_id: "cnf_real" } });
  });

  it("asks again above ₹2,000, then allows on a second yes in a later turn", () => {
    const p = pending({ total: 2340, needsAmountAck: true });
    const first = gatePlaceOrder({ turn: 2, userText: "yes", pending: p }, now);
    expect(first).toMatchObject({ allow: false, code: "AMOUNT_RECONFIRMATION_REQUIRED", state: { amountAskedTurn: 2 } });

    const sameTurn = gatePlaceOrder({ turn: 2, userText: "yes", pending: { ...p, amountAskedTurn: 2 } }, now);
    expect(sameTurn).toMatchObject({ allow: false, code: "AMOUNT_RECONFIRMATION_REQUIRED" });

    const wrong = gatePlaceOrder({ turn: 3, userText: "yes 2000", pending: { ...p, amountAskedTurn: 2 } }, now);
    expect(wrong).toMatchObject({ allow: false, code: "AMOUNT_MISMATCH" });

    const second = gatePlaceOrder({ turn: 3, userText: "yes, ₹2,340 confirmed", pending: { ...p, amountAskedTurn: 2 } }, now);
    expect(second).toEqual({ allow: true, args: { confirmation_id: "cnf_real", acknowledged_total: 2340 } });
  });
});

describe("gateCancelOrder", () => {
  it("only cancels when the user asked to", () => {
    expect(gateCancelOrder({ turn: 3, userText: "where is it?" }, {})).toMatchObject({ allow: false });
    expect(gateCancelOrder({ turn: 3, userText: "cancel it please" }, { order_id: "x" })).toEqual({ allow: true, args: { order_id: "x" } });
  });
});

describe("gateClarify", () => {
  it("allows one clarifying question, not two in a row", () => {
    expect(gateClarify({ turn: 1 })).toMatchObject({ allow: true });
    expect(gateClarify({ turn: 1, clarifiedTurn: 1 })).toMatchObject({ allow: false, code: "CLARIFICATION_LIMIT" });
    expect(gateClarify({ turn: 2, clarifiedTurn: 1 })).toMatchObject({ allow: false, code: "CLARIFICATION_LIMIT" });
    expect(gateClarify({ turn: 3, clarifiedTurn: 1 })).toMatchObject({ allow: true });
  });
});
