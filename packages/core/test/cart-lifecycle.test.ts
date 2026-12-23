import { describe, expect, it } from "vitest";
import { assertCanAddToCart, type AddToCartInput } from "../src/cart";
import { assertTransition, canTransition, isCancellable, nextStatus, nextTransitionAt } from "../src/lifecycle";
import { dish, restaurant } from "./fixtures";

const base: AddToCartInput = {
  profile: { diet: "veg", allergens: ["peanut"] },
  dish: dish({ id: "D1", restaurantId: "R1" }),
  restaurant: restaurant({ id: "R1" }),
  cart: { restaurantId: null, lines: [] },
  resultingQuantity: 1,
  replaceCart: false,
  now: new Date("2026-12-23T08:00:00Z"),
  enforceHours: false,
};

const add = (o: Partial<AddToCartInput>) => () => assertCanAddToCart({ ...base, ...o });
const code = (c: string) => expect.objectContaining({ code: c });

describe("assertCanAddToCart", () => {
  it("allows a safe dish", () => expect(add({})).not.toThrow());
  it("blocks closed restaurants", () => expect(add({ restaurant: restaurant({ id: "R1", isOpen: false }) })).toThrowError(code("RESTAURANT_CLOSED")));
  it("blocks allergens", () => expect(add({ dish: dish({ restaurantId: "R1", allergens: ["peanut"] }) })).toThrowError(code("ALLERGEN_CONFLICT")));
  it("blocks diet breaks", () => expect(add({ dish: dish({ restaurantId: "R1", name: "Chicken Roll", vegType: "nonveg" }) })).toThrowError(code("DIET_CONFLICT")));
  it.each([0, -1, 1.5, 21])("rejects quantity %s", (q) => expect(add({ resultingQuantity: q })).toThrowError(code("QUANTITY_INVALID")));
  it("keeps one restaurant per cart unless replacing", () => {
    const cart = { restaurantId: "R2", lines: [{ dishId: "D7", quantity: 1 }] };
    expect(add({ cart })).toThrowError(code("CART_RESTAURANT_MISMATCH"));
    expect(add({ cart, replaceCart: true })).not.toThrow();
  });
  it("replace_cart never bypasses safety checks", () => {
    expect(add({ replaceCart: true, dish: dish({ restaurantId: "R1", allergens: ["peanut"] }) })).toThrowError(code("ALLERGEN_CONFLICT"));
  });
});

describe("order lifecycle", () => {
  it("follows PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED", () => {
    const seen = ["PLACED" as const];
    let s = nextStatus("PLACED");
    while (s) {
      seen.push(s as never);
      s = nextStatus(s);
    }
    expect(seen).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
  });

  it("cannot skip steps or go backwards", () => {
    expect(canTransition("PLACED", "PREPARING")).toBe(false);
    expect(canTransition("PREPARING", "ACCEPTED")).toBe(false);
    expect(() => assertTransition("DELIVERED", "OUT_FOR_DELIVERY")).toThrowError(code("INVALID_TRANSITION"));
  });

  it("cancels only before preparation starts", () => {
    expect(isCancellable("PLACED")).toBe(true);
    expect(isCancellable("ACCEPTED")).toBe(true);
    expect(isCancellable("PREPARING")).toBe(false);
    expect(() => assertTransition("OUT_FOR_DELIVERY", "CANCELLED")).toThrowError(code("ORDER_NOT_CANCELLABLE"));
  });

  it("schedules PREPARING by prep time and scales with SIM_SPEED", () => {
    const t0 = new Date("2026-12-23T08:00:00Z");
    const o = { prepMinutes: 20, travelMinutes: 15 };
    expect(nextTransitionAt("PREPARING", t0, o)!.getTime() - t0.getTime()).toBe(20 * 60_000);
    expect(nextTransitionAt("PREPARING", t0, o, 60)!.getTime() - t0.getTime()).toBe(20_000);
    expect(nextTransitionAt("DELIVERED", t0, o)).toBeNull();
  });
});
