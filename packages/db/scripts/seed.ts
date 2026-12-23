/**
 * Seed restaurants and dishes from data/*.json. Idempotent: re-running upserts by id,
 * so the dataset ids (R001, D0001) used by the automated tests are always preserved.
 */
import { sql } from "drizzle-orm";
import { createDb } from "../src/client";
import { loadDataset } from "../src/dataset";
import { dishes, restaurants } from "../src/schema";

const BATCH = 500;
const { restaurants: rs, dishes: ds } = loadDataset();
const { db, close } = createDb(undefined, { max: 1 });

try {
  await db.transaction(async (tx) => {
    await tx
      .insert(restaurants)
      .values(rs)
      .onConflictDoUpdate({
        target: restaurants.id,
        set: {
          name: sql`excluded.name`, city: sql`excluded.city`, cuisine: sql`excluded.cuisine`,
          description: sql`excluded.description`, lat: sql`excluded.lat`, lng: sql`excluded.lng`,
          rating: sql`excluded.rating`, openHours: sql`excluded.open_hours`, isOpen: sql`excluded.is_open`,
          priceBand: sql`excluded.price_band`,
        },
      });

    for (let i = 0; i < ds.length; i += BATCH) {
      await tx
        .insert(dishes)
        .values(ds.slice(i, i + BATCH))
        .onConflictDoUpdate({
          target: dishes.id,
          set: {
            restaurantId: sql`excluded.restaurant_id`, name: sql`excluded.name`, vegType: sql`excluded.veg_type`,
            jainFriendly: sql`excluded.jain_friendly`, spiceLevel: sql`excluded.spice_level`,
            allergens: sql`excluded.allergens`, price: sql`excluded.price`, prepMinutes: sql`excluded.prep_minutes`,
            rating: sql`excluded.rating`,
          },
        });
    }
  });

  const [counts] = await db.execute<{ restaurants: number; dishes: number }>(
    sql`SELECT (SELECT count(*)::int FROM restaurants) AS restaurants, (SELECT count(*)::int FROM dishes) AS dishes`,
  );
  console.log(`✓ seeded ${counts?.restaurants} restaurants and ${counts?.dishes} dishes`);
} finally {
  await close();
}
