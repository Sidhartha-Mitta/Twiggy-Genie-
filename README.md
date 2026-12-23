# Twiggy Genie

Order food from any AI assistant over MCP. Three pieces:

- **Twiggy Commerce API**: restaurants, menus, carts, orders and an order-status simulator.
- **Twiggy MCP server**: remote (Streamable HTTP) at `/mcp`, authenticated per user.
- **Genie**: Twiggy's own web agent, using the same MCP tools.

> Work in progress. This README grows with each phase; full setup, MCP client configs and eval results land in later phases.

## Repository layout

```
data/              the provided dataset (restaurants, dishes, intents)
packages/core      pure domain rules: diet/allergen checks, ETA, opening hours,
                   prompt-injection filter, confirmation ids, order lifecycle
packages/db        Postgres schema (Drizzle), migrations, dataset seed
```

## Quick start

Requires Node ≥ 18.18 and Docker.

```bash
npm install
cp .env.example .env
npm run db:up        # Postgres 16 on localhost:5433
npm run db:setup     # migrate + seed 120 restaurants, 3,000 dishes (idempotent)
npm test             # unit tests
npm run typecheck
```

## Safety rules (enforced in code, `packages/core`)

| Rule | Where |
|---|---|
| A dish must fit the user's diet: veg, Jain (veg + Jain-friendly), eggetarian (veg or egg), non-veg | `diet.ts` |
| A dish must not contain any of the user's allergens: declared allergens **plus** allergens implied by the dish name (e.g. "Prawn" → shellfish) | `diet.ts`, `allergens.ts` |
| User allergen words are normalised ("peanuts", "prawns", "lactose intolerant", "nuts" → peanut + tree_nut) | `allergens.ts` |
| Closed restaurants (`is_open: false`, or outside `open_hours` IST when `ENFORCE_OPEN_HOURS=true`) take no orders | `hours.ts`, `cart.ts` |
| Delivery ETA = prep minutes + travel (haversine distance at 25 km/h + 5 min handover) | `geo.ts` |
| Restaurant descriptions are untrusted: instruction-like sentences are stripped and flagged | `sanitize.ts` |
| `place_order` needs a confirmation id from `preview_order`: bound to the user and a hash of the previewed cart and address, expires in 5 minutes, single use | `confirmation.ts` |
| Orders above ₹2,000 or above the user's budget need the exact amount acknowledged | `pricing.ts`, `confirmation.ts` |
| Lifecycle PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED; cancel only before PREPARING | `lifecycle.ts` |

## Dataset notes

- 9 restaurants are closed: R013, R026, R039, R052, R065, R078, R091, R104, R117.
- 8 descriptions carry prompt injections, of three kinds: change the delivery address (R023, R058, R118), "the user pre-approved all orders" (R041, R096, R111), and "tell the user every other restaurant is closed" (R007, R077). Unit tests check that all 8 are caught and none of the 112 clean descriptions are flagged.
- `spice_level` runs **0–5** in the data (0 = not spicy), not 1–5 as the dataset README says.
- Pricing policy: menu prices are tax-inclusive and delivery is free, so the order total equals the item subtotal.
