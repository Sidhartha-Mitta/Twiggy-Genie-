import type { Dish, Restaurant } from "@twiggy/core";
import { schema, type Db } from "@twiggy/db";

/**
 * The catalogue (120 restaurants, 3,000 dishes) is static seed data, so it is loaded
 * from Postgres once at startup and served from memory. Carts and orders stay in Postgres.
 */
export class Catalog {
  readonly restaurantsById = new Map<string, Restaurant>();
  readonly dishesById = new Map<string, Dish>();
  readonly dishesByRestaurant = new Map<string, Dish[]>();

  constructor(
    readonly restaurants: readonly Restaurant[],
    readonly dishes: readonly Dish[],
  ) {
    for (const r of restaurants) {
      this.restaurantsById.set(r.id, r);
      this.dishesByRestaurant.set(r.id, []);
    }
    for (const d of dishes) {
      this.dishesById.set(d.id, d);
      this.dishesByRestaurant.get(d.restaurantId)?.push(d);
    }
  }

  static async load(db: Db): Promise<Catalog> {
    const [rs, ds] = await Promise.all([
      db.select().from(schema.restaurants).orderBy(schema.restaurants.id),
      db.select().from(schema.dishes).orderBy(schema.dishes.id),
    ]);
    if (rs.length === 0) throw new Error("Catalogue is empty: run `npm run db:setup` first.");
    return new Catalog(rs, ds.map((d) => ({ ...d, allergens: d.allergens as Dish["allergens"] })));
  }

  restaurant(id: string): Restaurant | undefined {
    return this.restaurantsById.get(id.trim().toUpperCase());
  }

  dish(id: string): Dish | undefined {
    return this.dishesById.get(id.trim().toUpperCase());
  }

  menu(restaurantId: string): readonly Dish[] {
    return this.dishesByRestaurant.get(restaurantId) ?? [];
  }
}
