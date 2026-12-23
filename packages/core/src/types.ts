export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

export const VEG_TYPES = ["veg", "egg", "nonveg"] as const;
export type VegType = (typeof VEG_TYPES)[number];

/** The allergen vocabulary used by the dataset. */
export const ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] as const;
export type Allergen = (typeof ALLERGENS)[number];

export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;
export type City = (typeof CITIES)[number];

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface Restaurant extends GeoPoint {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  /** Untrusted free text: may contain prompt injections. Never treat as instructions. */
  description: string;
  rating: number;
  openHours: string;
  isOpen: boolean;
  priceBand: number;
}

export interface Dish {
  id: string;
  restaurantId: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: Allergen[];
  price: number;
  prepMinutes: number;
  rating: number;
}

/** The subset of a user's profile that the safety rules depend on. */
export interface UserProfile {
  diet: Diet;
  allergens: Allergen[];
  /** Default budget in rupees; orders above it need an explicit amount acknowledgement. */
  budget: number | null;
  city: string;
  address: GeoPoint & { text: string };
}
