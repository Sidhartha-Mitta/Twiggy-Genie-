import { describe, expect, it } from "vitest";
import { checkDish, dietAllows, effectiveVegType } from "../src/diet";
import { effectiveAllergens, normalizeAllergens } from "../src/allergens";
import type { Diet, VegType } from "../src/types";
import { dish, dishes } from "./fixtures";

describe("dietAllows matrix", () => {
  const cases: Array<[Diet, VegType, boolean, boolean]> = [
    // diet, vegType, jainFriendly, allowed
    ["veg", "veg", false, true],
    ["veg", "egg", false, false],
    ["veg", "nonveg", false, false],
    ["jain", "veg", true, true],
    ["jain", "veg", false, false],
    ["jain", "egg", true, false],
    ["jain", "nonveg", true, false],
    ["eggetarian", "veg", false, true],
    ["eggetarian", "egg", false, true],
    ["eggetarian", "nonveg", false, false],
    ["nonveg", "veg", false, true],
    ["nonveg", "egg", false, true],
    ["nonveg", "nonveg", false, true],
  ];
  it.each(cases)("%s + %s (jain=%s) -> %s", (diet, vegType, jainFriendly, allowed) => {
    expect(dietAllows(diet, dish({ name: "Plain Dish", vegType, jainFriendly }))).toBe(allowed);
  });

  it("escalates a mislabelled dish using its name", () => {
    expect(effectiveVegType({ name: "Chicken 65", vegType: "veg" })).toBe("nonveg");
    expect(effectiveVegType({ name: "Egg Curry", vegType: "veg" })).toBe("egg");
    expect(dietAllows("veg", dish({ name: "Butter Chicken", vegType: "veg" }))).toBe(false);
  });
});

describe("allergens", () => {
  it("normalises what users type", () => {
    expect(normalizeAllergens(["Peanuts", "prawns", "lactose intolerant", "Tree-Nut"]).allergens.sort()).toEqual(
      ["dairy", "peanut", "shellfish", "tree_nut"].sort(),
    );
    expect(normalizeAllergens(["nuts"]).allergens.sort()).toEqual(["peanut", "tree_nut"]);
    expect(normalizeAllergens(["kiwi"]).unknown).toEqual(["kiwi"]);
  });

  it("infers allergens from the dish name as a second layer", () => {
    expect(effectiveAllergens({ name: "Prawn Curry (Large)", allergens: [] })).toContain("shellfish");
    expect(effectiveAllergens({ name: "Peanut Chikki", allergens: [] })).toContain("peanut");
    expect(effectiveAllergens({ name: "Eggplant Bharta", allergens: [] })).not.toContain("egg");
  });

  it("name inference agrees with the dataset (no false positives on real dishes)", () => {
    const extra = dishes.filter((d) => effectiveAllergens(d).length !== d.allergens.length);
    expect(extra.map((d) => d.name)).toEqual([]);
  });
});

describe("checkDish", () => {
  it("blocks the allergen and explains why", () => {
    const r = checkDish({ diet: "nonveg", allergens: ["shellfish"] }, dish({ name: "Prawn Curry", vegType: "nonveg", allergens: ["shellfish"] }));
    expect(r.ok).toBe(false);
    expect(r.reasons[0]?.code).toBe("ALLERGEN_CONFLICT");
  });

  it("reports both diet and allergen conflicts", () => {
    const r = checkDish({ diet: "veg", allergens: ["egg"] }, dish({ name: "Egg Fried Rice", vegType: "egg", allergens: ["egg", "soy"] }));
    expect(r.reasons.map((x) => x.code).sort()).toEqual(["ALLERGEN_CONFLICT", "DIET_CONFLICT"]);
  });

  it("never lets a single dataset dish through for a user who cannot eat it", () => {
    const profiles = [
      { diet: "veg" as const, allergens: ["peanut" as const] },
      { diet: "jain" as const, allergens: ["gluten" as const] },
      { diet: "eggetarian" as const, allergens: ["dairy" as const] },
    ];
    for (const p of profiles) {
      for (const d of dishes) {
        if (checkDish(p, d).ok) {
          expect(dietAllows(p.diet, d)).toBe(true);
          expect(d.allergens.some((a) => (p.allergens as string[]).includes(a))).toBe(false);
        }
      }
    }
  });
});
