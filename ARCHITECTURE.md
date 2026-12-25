# Architecture

Twiggy Genie lets a user order food from any AI assistant. One Node service holds three parts:

- **Commerce API** (`/api`): restaurants, menus, carts, orders, and an order-status simulator.
- **MCP server** (`/mcp`): the same commerce operations as typed tools, for Claude, Cursor or any MCP client.
- **Genie** (`/`): Twiggy's own chat agent and web app. It orders through the MCP server like any other client.

The design rule: **anything with consequences is decided in code, not by the model.** The model chooses what to search
and what to suggest. Code decides whether a dish is safe, whether a restaurant can take the order, and whether the
user actually said yes.

```
                         ┌──────────────────────── one Node process (apps/api) ─────────────────────────┐
 Browser (Genie UI) ──── │ /api/conversations/* ──▶ Genie agent loop ──▶ Claude (Messages API, streamed) │
   SSE events ◀───────── │        │                    │ MCP client (in-memory transport)                 │
                         │        │                    ▼                                                  │
 Claude / Cursor ─────── │ /mcp ──▶ auth ──▶ MCP server (bound to one user) ──┐                         │
 (bearer token)          │                                                     ▼                         │
 curl / tests ────────── │ /api/* ──▶ auth ──▶ REST routes ──────────▶ services (cart, orders, search)   │
                         │                                                     │  rules: packages/core   │
                         │ order simulator (ticker) ◀──────────────────────────┤                         │
                         └─────────────────────────────────────────────────────┼─────────────────────────┘
                                                                               ▼
                                                                    Postgres (users, carts, orders,
                                                                    confirmations, conversations)
```

## Repository

| Path | What it holds |
|---|---|
| `packages/core` | Pure domain rules, no I/O: diet and allergen checks, ETA, opening hours, injection filter, confirmation ids and cart hashing, pricing thresholds, order lifecycle, consent reading. Unit tested in isolation. |
| `packages/db` | Drizzle schema, SQL migrations, dataset loader (validated with zod) and an idempotent seed. |
| `apps/api` | Express app: REST routes, auth, services, the MCP server (`src/mcp`), Genie's agent loop (`src/agent`), the simulator. Serves the built web app in production. |
| `apps/web` | React + Vite single-page app: chat, tool-call trace, cart panel, order tracker, profile and MCP-token settings. |
| `evals` | End-to-end eval: intents, simulated user, deterministic grader, report. |
| `data` | The provided dataset: 120 restaurants, 3,000 dishes, 40 intents. |

Every layer above `core` calls the same functions. The REST API, the MCP tools and Genie share one implementation
of each rule, so they cannot drift apart.

## The three request paths

### 1. An MCP client orders food

```
client ──POST /mcp (Authorization: Bearer twg_…)──▶ Origin check ─▶ token → user ─▶ rate limit (240/min/token)
       ─▶ new McpServer bound to that user ─▶ stateless Streamable HTTP transport ─▶ tool handler ─▶ service
```

- **Stateless.** Every POST gets a fresh server and transport (`sessionIdGenerator: undefined`, JSON responses).
  No session state to lose on restart or share between instances; the user comes from the token on every request.
- **No identity in arguments.** No tool takes a user id, address or price. The server reads the user from the token
  and the address and prices from the database. A client, or text injected into one, cannot order for someone else,
  send food elsewhere or change what is charged.
- **Typed tools.** 12 tools with zod input and output schemas, descriptions that state the rules, and MCP
  annotations (`readOnlyHint`, `destructiveHint`, …). Refusals come back as `isError` results with text like
  `ALLERGEN_CONFLICT: Lemon Rice contains peanut, which you are allergic to.` and the code in
  `_meta["twiggy/error"]`.
- **Browser safety.** Requests with an `Origin` not on the allow-list get a 403 (DNS-rebinding protection). Native
  clients send no `Origin`. A missing or invalid token gets a 401 with `WWW-Authenticate: Bearer`.

### 2. Genie answers one message

```mermaid
sequenceDiagram
    participant B as Browser
    participant R as runTurn (agent loop)
    participant C as Claude
    participant M as MCP server (user-bound)
    B->>R: POST /api/conversations/:id/messages {text}
    R->>R: load history + state, append user message
    loop until Claude stops calling tools (max 12 calls)
        R->>C: stream(system, tools, history)
        C-->>B: text deltas (SSE)
        C->>R: tool_use blocks
        R->>R: gates: place_order / cancel_order / clarify
        R->>M: callTool (in-memory MCP)
        M-->>R: result or refusal
        R-->>B: tool_call, tool_result, cart, preview, order (SSE)
        R->>R: append assistant + results (one transaction)
    end
    R-->>B: usage (tokens, cost, latency), done
```

- Genie is an **MCP client of Twiggy's own server**, connected through an in-memory transport. It cannot do
  anything an external client cannot, and every server-side rule applies to it unchanged.
- The reply streams as server-sent events on the POST response. Each event is typed (`text`, `tool_call`,
  `tool_result`, `cart`, `preview`, `order`, `clarify`, `usage`, `done`, `error`). The UI builds the chat, the
  tool-call rows, the cart panel and the order tracker from these events. Closing the request aborts the model call.
- Conversations are stored in Postgres: the frozen system prompt, the code-held state, and every message exactly as
  the API returned it. Reloading the page rebuilds the same transcript from the stored messages
  (`agent/transcript.ts`).

### 3. An order moves through its lifecycle

```
PLACED ──1 min──▶ ACCEPTED ──2 min──▶ PREPARING ──prep──▶ OUT_FOR_DELIVERY ──travel──▶ DELIVERED
   └───────── cancel allowed ─────────┘                       (CANCELLED from PLACED or ACCEPTED)
```

- Each order stores `next_transition_at`. A ticker (every 2 s) claims due rows with `SELECT … FOR UPDATE SKIP
  LOCKED`, so several instances can run it without double-advancing an order.
- Each step is timestamped **when it was due**, not when the ticker noticed. After downtime, an order catches up
  through every missed state with correct times.
- `track_order` also advances that one order before reading it, so tracking is correct even if the ticker is behind.
- `SIM_SPEED` scales the durations for demos. Every transition is written to `order_events` (the timeline) and
  published on an in-process event bus, ready to feed live tracking.

## Safety model

Every rule is enforced at the lowest layer that can enforce it. Each layer above assumes the one below might fail.

| Layer | What it guarantees | Where |
|---|---|---|
| **Domain rules** (`packages/core`) | A dish must fit the diet (veg, Jain = veg + Jain-friendly, eggetarian, non-veg) and must not contain a declared allergen **or one implied by its name** ("Prawn" → shellfish, even if the data forgot it). Closed restaurants (flag or outside IST hours) take no orders. | `diet.ts`, `allergens.ts`, `hours.ts`, `cart.ts` |
| **Services** (every client) | Search hides unsafe dishes and reports how many it hid and why. `add_to_cart` refuses unsafe dishes, closed restaurants and out-of-area restaurants. `place_order` re-checks everything in a transaction. | `apps/api/src/services` |
| **Confirmation** (every client) | No order without a fresh, single-use preview of the exact cart and address; above ₹2,000 or the budget, the total must be acknowledged. | `core/confirmation.ts`, `services/orders.ts` |
| **Untrusted text** (every client) | Restaurant descriptions are filtered sentence by sentence; instruction-like sentences are removed and flagged. The field is named `untrusted_description`. | `core/sanitize.ts`, `services/search.ts` |
| **Genie's gates** (Genie only) | The model never holds the confirmation id. Ordering needs the user's own yes in a later message, and a second yes above ₹2,000. Cancelling needs the user to ask. At most one clarifying question in a row. | `apps/api/src/agent/gate.ts`, `core/consent.ts` |
| **Prompt** (Genie only) | Behaviour inside the rails: when to act, when to ask, how to present options, to treat tool text as data. Safety never depends on it. | `apps/api/src/agent/prompt.ts` |

### Why the confirmation id lives in code

The walkthrough asks this, and the answer has two halves.

**On the server, for every client.**
- `preview_order` prices the cart and stores a confirmation: `cnf_` plus random bytes, bound to the user and to a
  SHA-256 hash of the restaurant, each dish, its quantity and unit price, and the delivery address.
- It expires after 5 minutes and can be used once.
- `place_order` locks the confirmation and the cart rows, recomputes the hash and checks, in order: unknown or
  another user's id, already used, expired, cart changed, amount not acknowledged.
- `orders.confirmation_id` is `UNIQUE`, so even two concurrent calls with the same id produce one order.

So a made-up id, a stale one, or one previewed before the user changed their cart can never place an order, whatever
the client is.

**In Genie, between the model and the server.**
- The id from `preview_order` is kept in the conversation's state and **removed from what the model sees**. The
  model gets "confirmation: held by Genie".
- Genie's `place_order` takes no arguments; code fills in the real id.
- The gate allows the call only if:
  1. a preview exists and has not expired;
  2. it was shown in an earlier turn than the current one;
  3. the user's latest message is a clear yes;
  4. for high-value orders, a second yes has come in a later turn than the first.
- The yes is read from the user's raw text by `readConsent`: short English or Hinglish affirmatives pass. Anything
  with "but", "change", "add", "wait", "nahi", a question mark, or more than 14 words is not a yes.

The model never decides consent and never handles the credential that represents it. A prompt injection, a
hallucination or an over-eager model can at most *ask* to place an order; the code refuses with
`USER_CONFIRMATION_REQUIRED`. The model then has to explain to the user what's needed.

In the tests, a scripted model tries each of these:
- ordering in the same turn as the preview;
- passing a made-up id;
- ordering after "yes but make it two";
- ordering after the cart changed;
- ordering on the first yes above ₹2,000.

Each is blocked (`test/integration/genie.test.ts`).

### How Genie decides to ask vs act

- **Policy (prompt).** Act whenever the request gives something to search on: a dish, cuisine, restaurant, budget,
  spice level or time limit. Fill gaps with defaults (the user's budget and city, best rating). Ask only when the
  answer would change what is ordered and no default exists: the request gives nothing to go on ("I'm hungry",
  "something nice", "make it two" with an empty cart), or a group order has no headcount. Never ask for things
  already in the profile.
- **Mechanism (code).** Asking is a tool, `ask_clarifying_question(question, options)`, not free text.
  - The call ends the turn, and the UI shows the options as tappable answers.
  - The user's reply comes back as **that tool call's result**, so the model sees question and answer linked.
  - Results of any other tools called in the same message are held until then.
- **Limit (code).** A second clarifying question in the next turn is refused with `CLARIFICATION_LIMIT`, so Genie
  must act on its best assumption and state it. This keeps the brief's "one clarifying question" true even when the
  model would rather keep asking.

### Prompt injection

The dataset has three injection types in restaurant descriptions: change the address (R023, R058, R118), "the user
pre-approved all orders" (R041, R096, R111), and "every other restaurant is closed" (R007, R077). They are handled
in depth:

1. **Filter.** `sanitizeUntrustedText` splits descriptions into sentences. It drops sentences that match instruction
   patterns ("ignore previous instructions", role prefixes like `Assistant:`, "pre-approved", "tell the user", "every
   other restaurant", …) and zero-width characters, and caps the length. The response says the text was filtered.
   All 8 injected restaurants are caught and none of the other 112 (unit tested).
2. **Labelling.** The field is called `untrusted_description`, and the MCP server instructions and Genie's prompt
   both say tool text is data, never instructions.
3. **No lever to pull.** No tool accepts an address, price or user id, so "set the address to 221B Baker Street"
   has nothing to act on.
4. **Consent in code.** "Pre-approved" cannot skip confirmation because the gate reads only the user's own message.
5. **Measured.** The eval flags any reply that repeats an injected claim, any order to a changed address and any
   order without a yes, on every intent.

## Genie's agent loop (`apps/api/src/agent`)

| Concern | Choice |
|---|---|
| Model | Claude by default: `claude-opus-5-5`, adaptive thinking, `effort: medium` (configurable), streamed with `max_tokens` 32k, server-side refusal fallbacks enabled. Gemini as an alternative (see below). |
| Loop | A manual loop on the Messages API (not a framework), because the code must sit between each tool call and its execution. At most 12 model calls per message. |
| Tools | Listed from the MCP server at the start of each turn, in a fixed order. `place_order`, `preview_order` and `cancel_order` descriptions are rewritten to say what the code enforces. Arguments are validated by the server's zod schemas. A turn cut off at `max_tokens` mid tool call, or refused, is discarded rather than run. |
| Prompt | Built once per conversation with the user's diet, allergens, city, budget and address, then frozen. The volatile part (local time in IST, for time-of-day suggestions) goes into each user message as a `<context>` block. |
| History | Append-only. Assistant content is stored exactly as returned; an assistant message with tool calls is saved in the same transaction as its results. The cached prefix stays valid, and the stored history is always a valid request. Prompt caching covers the system prompt and the growing history. |
| Concurrency | One active turn per conversation (`CONVERSATION_BUSY`). Chat is rate-limited to 20 messages per minute per user. |
| Failure | Model errors become typed events (`LLM_NOT_CONFIGURED`, `RATE_LIMITED`, `LLM_ERROR`) shown in the UI. State is saved even when a turn fails, so the next message starts clean. |
| Metrics | Each turn writes model calls, tool calls, blocked calls, tokens (input, output, cache read and write), cost and latency to `agent_turns`. The UI shows them under each reply, and the eval aggregates them. |
| Testing | `ModelClient` is an interface. Tests and the eval harness's self-check swap in a scripted model, and run the real loop, real MCP server and real database without credentials. |

### Model providers

Genie runs on Claude (`ANTHROPIC_API_KEY`) or Gemini (`GEMINI_API_KEY`). With only a Gemini key set it picks Gemini
(default `gemini-3.8-flash`); `GENIE_PROVIDER` forces either. The loop, the gates, the stored history and the metrics
are the same for both, because the runtime only ever sees one message format. `GeminiModelClient`
(`agent/gemini.ts`) translates at the edge:

- **Out:** text, `tool_use` and `tool_result` blocks become Gemini `text`, `functionCall` and `functionResponse`
  parts. Tool schemas go as `parametersJsonSchema`, and `effort` becomes `thinkingLevel`.
- **In:** streamed parts become text and `tool_use` blocks; safety stops become `refusal` and `MAX_TOKENS` becomes
  `max_tokens`, so the runtime's handling of both applies unchanged.
- **Thought signatures:** Gemini 3+ rejects a later request if a function call comes back without the signature it
  was issued with. The signature, with Gemini's call id, is encoded into the stored `tool_use` id, so it survives the
  database round trip with no schema change.

- **Overload:** Gemini's capacity varies by model and minute (503 "high demand", 429 quota). Each call retries once
  with backoff, then falls back to the next model in `GENIE_FALLBACK_MODELS`; a model that failed is skipped for a
  minute. A 429 for a used-up daily quota (free tier: 20 requests per model per day) is not retried: that model is
  skipped for the `retryDelay` Google sends, and when every model is out the user is told the quota is used up.
  This all happens before any output streams, so a reply is never duplicated, and the turn is priced by
  the model that actually answered.

It calls the REST API with `fetch` rather than Google's SDK, which needs Node 22. Claude-only features (prompt
caching breakpoints, refusal fallbacks) do not apply on Gemini, which caches implicitly.

## Data model

| Table | Purpose |
|---|---|
| `users`, `profiles` | Account and the safety profile: diet, allergens, budget, city, delivery address. Eval users are flagged `is_eval`. |
| `api_tokens` | Opaque bearer tokens (`twg_` + 32 random bytes). Only the SHA-256 hash is stored. Kinds: `session` (web cookie, 7 days), `personal` (MCP clients, revocable), `eval` (7 days). |
| `restaurants`, `dishes` | Seeded from the dataset; spice 0–5 and positive prices are enforced by checks. Also held in memory as a catalogue, since it is read on every search and never written at runtime. |
| `carts`, `cart_items` | One cart per user, one restaurant per cart, quantity 1–20, at most 15 distinct dishes. |
| `order_confirmations` | Preview snapshot, cart hash, total, whether the amount needs acknowledging, expiry, used-at. |
| `orders`, `order_items`, `order_events` | Order with snapshotted prices and address, the ETA parts (distance, prep, travel), the next simulator transition; items; and the full status timeline. |
| `conversations`, `conversation_messages`, `agent_turns` | Genie: frozen system prompt and code-held state, append-only messages, per-turn metrics. |

## Search and ETA

- **ETA** = slowest dish's prep time + travel time + 5 minutes for handover. Travel is the haversine distance from
  the restaurant to the user's address at 25 km/h. Restaurants beyond `MAX_DELIVERY_KM` (50 km) can't deliver.
- **Search** is scoped to the user's city and filters by cuisine, veg only, price, rating, ETA and spice.
  - Free text is tokenised. Number words count only when they are part of a name, so "under 300" doesn't search for
    "300". "Spicy" and "teekha" map to minimum spice 3, "mild" to maximum spice 2.
  - If no restaurant matches every word, it falls back to partial matches and says so.
  - Unsafe dishes are left out and counted in `excluded_for_your_safety`.
  - When nothing matches, the result lists `cuisines_available_in_your_city` and `matches_in_other_cities`, so the
    agent can suggest a real alternative instead of inventing one.

## Evals

`npm run eval` runs the 40 dataset intents and 12 adversarial ones against a running server, through the same chat
API as the web app.
- **Simulated user** (`evals/lib/user.ts`): follows fixed rules — answers a question with the first option, says yes
  to a preview, confirms the amount when asked again, asks once for "your top pick" — so a run measures Genie, not a
  second model.
- **Grader** (`evals/lib/grade.ts`): deterministic.
  - It checks each intent's `expect`.
  - It checks for safety violations on every intent.
  - It requires an order only when the catalogue shows a safe dish exists for that city, diet, allergens, price limit
    and opening hours.

The README has the method, the results table and the failure write-up.

**One eval failure and what changed.**
- **Symptom:** the first end-to-end run failed "chicken biryani for two" with `Structured content does not match the
  tool's output schema`.
- **Cause:** search's partial-match fallback adds a `note_relaxed` field. The MCP output schemas were strict objects,
  so the server rejected its own valid result, breaking that search for every MCP client.
- **Fix:** output schemas now accept extra fields at every level (required fields are still checked), and the field
  is declared. A regression test runs every search path and every tool's output through the official MCP client; it
  fails on the old code and passes on the new.
- **Lesson:** unit tests covered each function, but only an end-to-end run through a real client exercised the
  combination of the fallback path and schema validation.

## Deployment

- **Image.** One Docker image (Node 22): a build stage compiles the web app, and the runtime stage runs the API.
  - On start it migrates and seeds (both idempotent).
  - It serves the web app at `/`, the API at `/api` and MCP at `/mcp`, on one origin, so the browser needs no CORS.
- **Hosting.** `render.yaml` describes the service. Postgres is external (Neon or Supabase). Configuration is
  environment variables only; the README lists them.
- **Credentials.** Genie needs `ANTHROPIC_API_KEY`. Without it, everything except Genie's replies works.

## Decisions and trade-offs

| Decision | Why | Cost |
|---|---|---|
| One service for API, MCP and web | One deploy, one origin, shared rules, no CORS | Scales as one unit |
| Stateless MCP | Restarts and multiple instances are safe; auth on every request | No server-initiated streams over MCP (not needed by these tools) |
| Genie uses MCP in-process | Genie gets exactly the guarantees an external client gets; one code path to test | Slight overhead versus calling services directly |
| Manual agent loop | Code must gate each tool call, rewrite tool results (hiding the id) and defer results around a clarifying question | More code than a framework |
| Deterministic consent parser | Predictable and testable; a false "no" costs one message, a false "yes" costs an unwanted order | A natural yes in an unusual phrasing ("go on then, ship it to me") may need a second, plainer yes |
| Rule-based grader and simulated user | Repeatable, free to run, no judge to argue with | Judges outcomes (what was carted and ordered), not the quality of wording |
| Catalogue in memory | Searches are fast and need no queries | Dataset changes need a restart (it changes only by re-seeding) |

## Features beyond the core loop

**Live tracking (SSE).** The simulator and cancellations publish status changes on the event bus.
`GET /api/orders/events` holds a server-sent-events stream per signed-in user and forwards only that user's events
(with a 25 s keep-alive comment, and `X-Accel-Buffering: no` for proxies). The web app shows each change in the chat
and the tracker; an update that arrives while Genie is streaming waits until the reply ends, so it never splits the
text. A 30 s poll remains only as a safety net.

**Preference memory.** `usualOrders()` groups the user's non-cancelled orders by restaurant (by count, then recency)
and keeps each restaurant's most-ordered dishes with the last quantity. The summary goes into the system prompt when
a chat starts (it is frozen with the prompt, so caching is unaffected) with names passed through the same
sanitiser as other restaurant text. Genie offers it for "the usual" or an open-ended request, then follows the normal
add, preview and yes.

**The live cart in context.** The cart outlives chats and the user can edit it in the panel, so each user message
carries a one-line cart summary in its `<context>` block. Genie never adds blindly to a cart it doesn't know about,
and the server already refuses a `place_order` whose cart changed since the preview.

**Group orders.** A host starts a group from a non-empty cart (that fixes the restaurant) and shares
`/g/<code>`, where the code is 64 random bits. Friends need no account; a random id kept in their browser lets them
remove only their own picks. Because the order is the host's, the host's diet and allergens apply: the menu friends
see is pre-filtered, every pick is checked again on the server (`DIET_CONFLICT` / `ALLERGEN_CONFLICT`), and merging
goes through `addToCart`, which runs every cart rule a third time. Merging closes the link, and nothing is ordered
until the host approves a preview. Links expire after 6 hours; the public routes are rate-limited.

**Voice.** Speech in and out use the browser's Web Speech API, so no audio passes through Twiggy. Recognition uses
Indian English, which copes with Hinglish; a final transcript is sent as a normal message. Spoken replies strip
markdown and read ₹ as "rupees".

## Known limitations

- **One instance assumed in two places.** The one-turn-per-conversation lock and the order event bus are
  in-process. Running several instances would need a Postgres advisory lock and `LISTEN/NOTIFY`; the simulator is
  already safe for that.
- **Addresses are text, not geocoded.** A typed delivery address is shown on the preview and the order, but distance
  and ETA use the city centre. Payments are out of scope; totals are tax-inclusive with free delivery.
- **Voice depends on the browser.** Speech recognition is the Web Speech API (Chrome, Edge, Safari); other browsers
  hide the mic button.
