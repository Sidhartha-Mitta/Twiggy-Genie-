import { describe, expect, it } from "vitest";
import { loadDataset } from "../src/dataset";

describe("loadDataset", () => {
  const { restaurants, dishes } = loadDataset();

  it("loads the full catalogue with dataset ids intact", () => {
    expect(restaurants).toHaveLength(120);
    expect(dishes).toHaveLength(3000);
    expect(restaurants[0]?.id).toBe("R001");
    expect(dishes[0]).toMatchObject({ id: "D0001", restaurantId: "R001", name: "Mysore Masala Dosa" });
  });

  it("has 25 dishes per restaurant", () => {
    const per = new Map<string, number>();
    for (const d of dishes) per.set(d.restaurantId, (per.get(d.restaurantId) ?? 0) + 1);
    expect(new Set(per.values())).toEqual(new Set([25]));
  });

  it("accepts spice level 0 (not spicy), which the dataset README omits", () => {
    expect(dishes.some((d) => d.spiceLevel === 0)).toBe(true);
  });
});
