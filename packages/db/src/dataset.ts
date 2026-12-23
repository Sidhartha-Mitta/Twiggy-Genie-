import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { ALLERGENS, VEG_TYPES, parseOpenHours, type Dish, type Restaurant } from "@twiggy/core";

const DEFAULT_DATA_DIR = fileURLToPath(new URL("../../../data/", import.meta.url));

const RawRestaurant = z.object({
  id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  city: z.string().min(1),
  cuisine: z.string().min(1),
  description: z.string(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  rating: z.number().min(0).max(5),
  open_hours: z.string().refine((s) => { try { parseOpenHours(s); return true; } catch { return false; } }, "bad open_hours"),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});

const RawDish = z.object({
  id: z.string().regex(/^D\d{4}$/),
  restaurant_id: z.string(),
  name: z.string().min(1),
  veg_type: z.enum(VEG_TYPES),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5), // README says 1-5; the data has 0 (= not spicy)
  allergens: z.array(z.enum(ALLERGENS)),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number().min(0).max(5),
});

export interface Dataset {
  restaurants: Restaurant[];
  dishes: Dish[];
}

/** Read and validate the dataset JSON. Throws with a precise message if a record is malformed. */
export function loadDataset(dataDir = process.env.TWIGGY_DATA_DIR ?? DEFAULT_DATA_DIR): Dataset {
  const read = (f: string) => JSON.parse(readFileSync(join(dataDir, f), "utf8"));
  const rawR = z.array(RawRestaurant).parse(read("restaurants.json"));
  const rawD = z.array(RawDish).parse(read("dishes.json"));

  const ids = new Set(rawR.map((r) => r.id));
  const orphan = rawD.find((d) => !ids.has(d.restaurant_id));
  if (orphan) throw new Error(`Dish ${orphan.id} references unknown restaurant ${orphan.restaurant_id}`);

  return {
    restaurants: rawR.map((r) => ({
      id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, description: r.description,
      lat: r.lat, lng: r.lng, rating: r.rating, openHours: r.open_hours, isOpen: r.is_open, priceBand: r.price_band,
    })),
    dishes: rawD.map((d) => ({
      id: d.id, restaurantId: d.restaurant_id, name: d.name, vegType: d.veg_type, jainFriendly: d.jain_friendly,
      spiceLevel: d.spice_level, allergens: d.allergens, price: d.price, prepMinutes: d.prep_minutes, rating: d.rating,
    })),
  };
}
