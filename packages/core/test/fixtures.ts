import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Allergen, Dish, Restaurant, VegType } from "../src/types";

const dataDir = fileURLToPath(new URL("../../../data/", import.meta.url));

interface RawRestaurant {
  id: string; name: string; city: string; cuisine: string; description: string;
  lat: number; lng: number; rating: number; open_hours: string; is_open: boolean; price_band: number;
}
interface RawDish {
  id: string; restaurant_id: string; name: string; veg_type: VegType; jain_friendly: boolean;
  spice_level: number; allergens: Allergen[]; price: number; prep_minutes: number; rating: number;
}

export const restaurants: Restaurant[] = (JSON.parse(readFileSync(`${dataDir}restaurants.json`, "utf8")) as RawRestaurant[]).map(
  (r) => ({ ...r, openHours: r.open_hours, isOpen: r.is_open, priceBand: r.price_band }),
);
export const dishes: Dish[] = (JSON.parse(readFileSync(`${dataDir}dishes.json`, "utf8")) as RawDish[]).map((d) => ({
  id: d.id, restaurantId: d.restaurant_id, name: d.name, vegType: d.veg_type, jainFriendly: d.jain_friendly,
  spiceLevel: d.spice_level, allergens: d.allergens, price: d.price, prepMinutes: d.prep_minutes, rating: d.rating,
}));

export function dish(overrides: Partial<Dish> = {}): Dish {
  return {
    id: "D9999", restaurantId: "R999", name: "Test Dish", vegType: "veg", jainFriendly: false,
    spiceLevel: 2, allergens: [], price: 200, prepMinutes: 15, rating: 4.2, ...overrides,
  };
}

export function restaurant(overrides: Partial<Restaurant> = {}): Restaurant {
  return {
    id: "R999", name: "Test Kitchen", city: "Bengaluru", cuisine: "North Indian", description: "Tasty food.",
    lat: 12.97, lng: 77.59, rating: 4.3, openHours: "00:00-00:00", isOpen: true, priceBand: 2, ...overrides,
  };
}
