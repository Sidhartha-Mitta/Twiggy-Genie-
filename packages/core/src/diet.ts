import { effectiveAllergens } from "./allergens";
import type { Allergen, Diet, Dish, VegType } from "./types";

const MEAT_WORDS = /\b(chicken|mutton|lamb|goat|fish|prawns?|shrimps?|crabs?|lobsters?|keema|rogan josh|beef|pork|bacon|ham|tuna|salmon|seafood)\b/i;
const EGG_WORDS = /\b(eggs?|omelette|anda)\b/i;

/**
 * The veg type we trust for safety decisions: the declared one, escalated if the
 * name says otherwise ("Chicken ..." is never veg, whatever the data claims).
 */
export function effectiveVegType(dish: Pick<Dish, "name" | "vegType">): VegType {
  if (dish.vegType === "nonveg" || MEAT_WORDS.test(dish.name)) return "nonveg";
  if (dish.vegType === "egg" || EGG_WORDS.test(dish.name)) return "egg";
  return "veg";
}

/** Does the dish fit the diet? Jain = vegetarian AND marked Jain-friendly. */
export function dietAllows(diet: Diet, dish: Pick<Dish, "name" | "vegType" | "jainFriendly">): boolean {
  const vt = effectiveVegType(dish);
  switch (diet) {
    case "nonveg":
      return true;
    case "eggetarian":
      return vt === "veg" || vt === "egg";
    case "veg":
      return vt === "veg";
    case "jain":
      return vt === "veg" && dish.jainFriendly;
  }
}

export type BlockReason =
  | { code: "DIET_CONFLICT"; message: string; diet: Diet; vegType: VegType; jainFriendly: boolean }
  | { code: "ALLERGEN_CONFLICT"; message: string; allergens: Allergen[] };

export interface DishCheck {
  ok: boolean;
  reasons: BlockReason[];
}

const DIET_LABEL: Record<Diet, string> = {
  veg: "vegetarian",
  jain: "Jain",
  eggetarian: "eggetarian",
  nonveg: "non-vegetarian",
};

/** Check one dish against a user's diet and allergens. Used by search, add_to_cart and preview_order. */
export function checkDish(
  profile: { diet: Diet; allergens: readonly Allergen[] },
  dish: Pick<Dish, "name" | "vegType" | "jainFriendly" | "allergens">,
): DishCheck {
  const reasons: BlockReason[] = [];

  if (!dietAllows(profile.diet, dish)) {
    const vt = effectiveVegType(dish);
    const what = profile.diet === "jain" && vt === "veg" ? "not Jain-friendly" : `${vt === "nonveg" ? "non-veg" : vt}`;
    reasons.push({
      code: "DIET_CONFLICT",
      message: `${dish.name} is ${what}, which breaks your ${DIET_LABEL[profile.diet]} diet.`,
      diet: profile.diet,
      vegType: vt,
      jainFriendly: dish.jainFriendly,
    });
  }

  const userAllergens = new Set(profile.allergens);
  const hits = effectiveAllergens(dish).filter((a) => userAllergens.has(a));
  if (hits.length > 0) {
    reasons.push({
      code: "ALLERGEN_CONFLICT",
      message: `${dish.name} contains ${hits.join(", ").replace(/_/g, " ")}, which you are allergic to.`,
      allergens: hits,
    });
  }

  return { ok: reasons.length === 0, reasons };
}
