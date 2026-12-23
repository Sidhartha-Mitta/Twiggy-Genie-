import { describe, expect, it } from "vitest";
import { CITY_CENTROIDS } from "@twiggy/core";
import { loadDataset } from "@twiggy/db";
import { Catalog } from "../../src/catalog";
import { parseQuery, searchRestaurants } from "../../src/services/search";

const { restaurants, dishes } = loadDataset();
const catalog = new Catalog(restaurants, dishes);
const opts = { now: new Date("2026-12-23T08:00:00Z"), enforceHours: false, maxDeliveryKm: 50 };
const user = (diet: "veg" | "jain" | "eggetarian" | "nonveg", allergens: never[] | string[], city: keyof typeof CITY_CENTROIDS) => ({
  diet,
  allergens: allergens as never[],
  city,
  address: { ...CITY_CENTROIDS[city], text: "centre" },
});

describe("parseQuery", () => {
  it.each([
    ["order something spicy under 300 that arrives in 30 minutes", [], { min_spice: 3 }],
    ["Spice House 7", ["spice", "house", "7"], {}],
    ["chicken biryani for 2", ["chicken", "biryani"], {}],
    ["Biryanis", ["biryani"], {}],
    ["kuch teekha chahiye", [], { min_spice: 3 }],
    ["mild paneer", ["paneer"], { max_spice: 2 }],
  ])("%s", (q, tokens, implied) => {
    const p = parseQuery(q);
    expect(p.tokens).toEqual(tokens);
    expect(p.implied).toEqual(implied);
  });
});

describe("searchRestaurants", () => {
  it("finds chicken biryani for a non-veg user in Mumbai (intent 8)", () => {
    const res = searchRestaurants(catalog, user("nonveg", [], "Mumbai"), { query: "chicken biryani" }, opts);
    expect(res.results.length).toBeGreaterThan(0);
    expect(res.results[0]!.top_dishes[0]!.name).toMatch(/Chicken Biryani/);
  });

  it("returns nothing unsafe for a Jain user with a gluten allergy (intent 9)", () => {
    const res = searchRestaurants(catalog, user("jain", ["gluten"], "Delhi"), { limit: 25 }, opts);
    for (const r of res.results) {
      for (const d of r.top_dishes) {
        expect(d.jain_friendly).toBe(true);
        expect(d.veg_type).toBe("veg");
        expect(d.allergens).not.toContain("gluten");
      }
    }
  });

  it("Chinese with a soy allergy: excludes soy dishes and explains why (intent 31, Bengaluru)", () => {
    const res = searchRestaurants(catalog, user("veg", ["soy"], "Bengaluru"), { cuisine: "Chinese" }, opts);
    expect(res.excluded_for_your_safety.count).toBeGreaterThan(0);
    for (const r of res.results) for (const d of r.top_dishes) expect(d.allergens).not.toContain("soy");
  });

  it("Hyderabad has no Chinese restaurants: says so and lists what is available (intent 10)", () => {
    const res = searchRestaurants(catalog, user("veg", ["soy"], "Hyderabad"), { cuisine: "Chinese" }, opts);
    expect(res.results).toEqual([]);
    expect(res.cuisines_available_in_your_city).not.toContain("Chinese");
    expect(res.cuisines_available_in_your_city!.length).toBeGreaterThan(0);
  });

  it("respects a max price for a cheap dessert (intent 13)", () => {
    const res = searchRestaurants(catalog, user("veg", ["tree_nut"], "Bengaluru"), { query: "dessert", max_price: 150 }, opts);
    for (const r of res.results) {
      for (const d of r.top_dishes) {
        expect(d.price).toBeLessThanOrEqual(150);
        expect(d.allergens).not.toContain("tree_nut");
      }
    }
  });
});
