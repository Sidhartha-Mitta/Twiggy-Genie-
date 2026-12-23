import { checkDish } from "./diet";
import { DomainError } from "./errors";
import { restaurantOpenStatus } from "./hours";
import { MAX_DISTINCT_ITEMS, MAX_QTY_PER_ITEM } from "./pricing";
import type { Dish, Restaurant, UserProfile } from "./types";

export interface CartState {
  restaurantId: string | null;
  lines: ReadonlyArray<{ dishId: string; quantity: number }>;
}

export interface AddToCartInput {
  profile: Pick<UserProfile, "diet" | "allergens">;
  dish: Dish;
  restaurant: Restaurant;
  cart: CartState;
  /** The new total quantity of this dish in the cart (existing + added). */
  resultingQuantity: number;
  replaceCart: boolean;
  now: Date;
  enforceHours: boolean;
}

export function assertQuantity(q: number): void {
  if (!Number.isInteger(q) || q < 1 || q > MAX_QTY_PER_ITEM) {
    throw new DomainError("QUANTITY_INVALID", `Quantity must be a whole number from 1 to ${MAX_QTY_PER_ITEM}.`, { quantity: q });
  }
}

/** Throws a DomainError when the dish must not go in the user's cart. The order of checks is the order users see. */
export function assertDishOrderable(
  input: Pick<AddToCartInput, "profile" | "dish" | "restaurant" | "now" | "enforceHours">,
): void {
  const { profile, dish, restaurant } = input;

  const open = restaurantOpenStatus(restaurant, input.now, { enforceHours: input.enforceHours });
  if (!open.open) {
    throw new DomainError("RESTAURANT_CLOSED", open.message, { restaurantId: restaurant.id, reason: open.reason });
  }

  const check = checkDish(profile, dish);
  const allergen = check.reasons.find((r) => r.code === "ALLERGEN_CONFLICT");
  if (allergen) throw new DomainError("ALLERGEN_CONFLICT", allergen.message, { dishId: dish.id, allergens: allergen.allergens });
  const diet = check.reasons.find((r) => r.code === "DIET_CONFLICT");
  if (diet) throw new DomainError("DIET_CONFLICT", diet.message, { dishId: dish.id, diet: diet.diet, vegType: diet.vegType });
}

export function assertCanAddToCart(input: AddToCartInput): void {
  assertQuantity(input.resultingQuantity);
  assertDishOrderable(input);

  const { cart, dish, restaurant } = input;
  if (!input.replaceCart && cart.restaurantId && cart.lines.length > 0 && cart.restaurantId !== dish.restaurantId) {
    throw new DomainError(
      "CART_RESTAURANT_MISMATCH",
      `Your cart has items from another restaurant. A cart holds one restaurant at a time; pass replace_cart=true to start a new cart from ${restaurant.name}.`,
      { cartRestaurantId: cart.restaurantId, dishRestaurantId: dish.restaurantId },
    );
  }
  const alreadyIn = cart.lines.some((l) => l.dishId === dish.id);
  if (!input.replaceCart && !alreadyIn && cart.lines.length >= MAX_DISTINCT_ITEMS) {
    throw new DomainError("CART_TOO_LARGE", `A cart can hold at most ${MAX_DISTINCT_ITEMS} different dishes.`);
  }
}
