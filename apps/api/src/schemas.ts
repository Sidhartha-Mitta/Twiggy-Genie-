/**
 * Input schemas shared by REST routes and (phase 3) MCP tools. Inputs are lenient where
 * people and LLMs vary ("non-veg", "Peanuts", "bangalore") and strict where it matters.
 */
import { z } from "zod";
import { DIETS, normalizeAllergens, normalizeCity, type Diet } from "@twiggy/core";

const DIET_ALIASES: Record<string, Diet> = {
  veg: "veg", vegetarian: "veg", vegan: "veg",
  jain: "jain",
  eggetarian: "eggetarian", egg: "eggetarian", eggitarian: "eggetarian",
  nonveg: "nonveg", "non-veg": "nonveg", non_veg: "nonveg", "non veg": "nonveg", nonvegetarian: "nonveg",
  "non-vegetarian": "nonveg", omnivore: "nonveg",
};

export const DietInput = z
  .string()
  .transform((s, ctx) => {
    const d = DIET_ALIASES[s.trim().toLowerCase()];
    if (!d) {
      ctx.addIssue({ code: "custom", message: `diet must be one of ${DIETS.join(", ")}` });
      return z.NEVER;
    }
    return d;
  });

/** Allergen words are normalised; unknown words are rejected rather than silently ignored. */
export const AllergensInput = z
  .array(z.string().max(40))
  .max(20)
  .default([])
  .transform((list, ctx) => {
    const { allergens, unknown } = normalizeAllergens(list);
    if (unknown.length) {
      ctx.addIssue({
        code: "custom",
        message: `Unknown allergen(s): ${unknown.join(", ")}. Known: dairy, gluten, soy, peanut, tree_nut, egg, shellfish.`,
      });
      return z.NEVER;
    }
    return allergens;
  });

export const CityInput = z.string().transform((s, ctx) => {
  const c = normalizeCity(s);
  if (!c) {
    ctx.addIssue({ code: "custom", message: "city must be one of Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune" });
    return z.NEVER;
  }
  return c;
});

export const BudgetInput = z.coerce.number().int().positive().max(100_000).nullable().optional();

export const ProfileInput = z.object({
  diet: DietInput,
  allergens: AllergensInput,
  budget: BudgetInput,
  city: CityInput,
  address_text: z.string().trim().min(3).max(200).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});
export type ProfileInput = z.output<typeof ProfileInput>;

export const ProfilePatch = ProfileInput.partial();
export type ProfilePatch = z.output<typeof ProfilePatch>;

export const SignupInput = z.object({
  email: z.string().trim().toLowerCase().email().max(200),
  password: z.string().min(8).max(200),
  name: z.string().trim().min(1).max(80),
  profile: ProfileInput,
});

export const LoginInput = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1).max(200),
});

/** The eval contract: {"diet", "allergens", "city", "budget"}. */
export const EvalTokenInput = z.object({
  diet: DietInput,
  allergens: AllergensInput,
  city: CityInput,
  budget: BudgetInput,
  address_text: z.string().trim().min(3).max(200).optional(),
  name: z.string().trim().max(80).optional(),
});

/** Strict boolean for JSON and query strings: "false" must not become true. */
const Bool = z.union([z.boolean(), z.enum(["true", "false", "1", "0"]).transform((v) => v === "true" || v === "1")]);

export const SORTS = ["relevance", "rating", "eta", "price"] as const;

export const SearchInput = z.object({
  query: z.string().trim().max(100).optional(),
  cuisine: z.string().trim().max(40).optional(),
  veg_only: Bool.optional(),
  max_price: z.coerce.number().int().positive().optional(),
  min_rating: z.coerce.number().min(0).max(5).optional(),
  max_eta_minutes: z.coerce.number().int().positive().optional(),
  min_spice: z.coerce.number().int().min(0).max(5).optional(),
  max_spice: z.coerce.number().int().min(0).max(5).optional(),
  include_closed: Bool.optional(),
  sort_by: z.enum(SORTS).optional(),
  limit: z.coerce.number().int().min(1).max(25).optional(),
});
export type SearchInput = z.output<typeof SearchInput>;

export const RestaurantId = z.string().trim().regex(/^[Rr]\d{3}$/, "restaurant_id looks like R001");
export const DishId = z.string().trim().regex(/^[Dd]\d{4}$/, "dish_id looks like D0001");

export const AddToCartInput = z.object({
  dish_id: DishId,
  quantity: z.coerce.number().int().default(1),
  replace_cart: Bool.default(false),
});

export const UpdateCartItemInput = z.object({
  quantity: z.coerce.number().int().min(0),
});

export const PlaceOrderInput = z.object({
  confirmation_id: z.string().trim().min(1).max(100),
  acknowledged_total: z.coerce.number().int().positive().optional(),
});

export const CreateTokenInput = z.object({
  label: z.string().trim().min(1).max(60).default("MCP client"),
});
