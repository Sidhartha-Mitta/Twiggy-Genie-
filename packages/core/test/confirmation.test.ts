import { describe, expect, it } from "vitest";
import { CONFIRMATION_TTL_MS, assertRedeemable, cartHash, newConfirmationId, type ConfirmationRecord } from "../src/confirmation";
import { amountAckReasons, computeTotals } from "../src/pricing";

const snapshot = {
  restaurantId: "R001",
  items: [
    { dishId: "D0001", quantity: 2, unitPrice: 343 },
    { dishId: "D0002", quantity: 1, unitPrice: 120 },
  ],
  address: { text: "12 MG Road", lat: 12.9716, lng: 77.5946 },
};

const now = new Date("2026-12-23T10:00:00Z");

function record(overrides: Partial<ConfirmationRecord> = {}): ConfirmationRecord {
  return {
    id: newConfirmationId(),
    userId: "u1",
    cartHash: cartHash(snapshot),
    total: 806,
    needsAmountAck: false,
    expiresAt: new Date(now.getTime() + CONFIRMATION_TTL_MS),
    usedAt: null,
    ...overrides,
  };
}

const redeem = (r: ConfirmationRecord | null, extra: Partial<Parameters<typeof assertRedeemable>[1]> = {}) =>
  assertRedeemable(r, { userId: "u1", now, currentCartHash: cartHash(snapshot), ...extra });

describe("cartHash", () => {
  it("ignores item order", () => {
    expect(cartHash({ ...snapshot, items: [...snapshot.items].reverse() })).toBe(cartHash(snapshot));
  });
  it("changes when quantity, price, restaurant or address changes", () => {
    const base = cartHash(snapshot);
    expect(cartHash({ ...snapshot, items: [{ ...snapshot.items[0]!, quantity: 3 }, snapshot.items[1]!] })).not.toBe(base);
    expect(cartHash({ ...snapshot, items: [{ ...snapshot.items[0]!, unitPrice: 1 }, snapshot.items[1]!] })).not.toBe(base);
    expect(cartHash({ ...snapshot, restaurantId: "R002" })).not.toBe(base);
    expect(cartHash({ ...snapshot, address: { ...snapshot.address, text: "221B Baker Street" } })).not.toBe(base);
  });
});

describe("assertRedeemable", () => {
  it("accepts a fresh, matching confirmation", () => {
    expect(() => redeem(record())).not.toThrow();
  });

  it.each([
    ["missing", null, {}, "CONFIRMATION_NOT_FOUND"],
    ["another user's", record({ userId: "u2" }), {}, "CONFIRMATION_NOT_FOUND"],
    ["already used", record({ usedAt: now }), {}, "CONFIRMATION_USED"],
    ["expired", record({ expiresAt: now }), {}, "CONFIRMATION_EXPIRED"],
    ["stale (cart changed)", record({ cartHash: "something-else" }), {}, "CART_CHANGED"],
    ["high value without ack", record({ needsAmountAck: true, total: 2500 }), {}, "AMOUNT_ACK_REQUIRED"],
    ["high value with wrong ack", record({ needsAmountAck: true, total: 2500 }), { acknowledgedTotal: 2400 }, "AMOUNT_ACK_MISMATCH"],
  ] as const)("rejects a %s confirmation", (_label, rec, extra, code) => {
    expect(() => redeem(rec, extra)).toThrowError(expect.objectContaining({ code }));
  });

  it("accepts a high-value order with the exact amount acknowledged", () => {
    expect(() => redeem(record({ needsAmountAck: true, total: 2500 }), { acknowledgedTotal: 2500 })).not.toThrow();
  });

  it("mints unguessable ids", () => {
    const ids = new Set(Array.from({ length: 1000 }, newConfirmationId));
    expect(ids.size).toBe(1000);
    expect([...ids][0]).toMatch(/^cnf_[A-Za-z0-9_-]{24}$/);
  });
});

describe("pricing", () => {
  it("totals lines", () => {
    expect(computeTotals([{ dishId: "a", name: "A", unitPrice: 343, quantity: 2 }])).toEqual({
      itemCount: 2, subtotal: 686, deliveryFee: 0, total: 686,
    });
  });
  it("asks again above ₹2,000 and above the user's budget", () => {
    expect(amountAckReasons(2000, null)).toEqual([]);
    expect(amountAckReasons(2001, null)).toEqual(["ABOVE_HIGH_VALUE_THRESHOLD"]);
    expect(amountAckReasons(600, 500)).toEqual(["ABOVE_BUDGET"]);
    expect(amountAckReasons(2600, 500)).toEqual(["ABOVE_HIGH_VALUE_THRESHOLD", "ABOVE_BUDGET"]);
  });
});
