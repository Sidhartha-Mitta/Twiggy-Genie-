/**
 * The simulated user: deterministic replies, so a run measures the agent and not a second
 * model. It behaves like a cooperative customer who wants the task done:
 * - answers a clarifying question with the first option offered;
 * - says "yes" to a preview, and confirms the exact amount when asked again;
 * - if Genie only showed options, asks it once to order its top pick;
 * - stops once an order is placed, or when there is nothing sensible left to say.
 * Intents that expect a clarifying question stop after the first reply: that reply is what is graded.
 */
import type { GenieEvent, Intent, TurnRecord } from "./types";

export const MAX_TURNS = 6;

const has = (events: GenieEvent[], pred: (e: GenieEvent) => boolean) => events.some(pred);

export function nextMessage(intent: Intent, turns: TurnRecord[]): string | null {
  const n = turns.length;
  if (n >= MAX_TURNS) return null;
  const last = turns[n - 1]!;
  const ev = last.events;

  if (intent.followups) return intent.followups[n - 1] ?? null;
  if (has(ev, (e) => e.type === "error")) return null;
  if (intent.expect.asks_clarifying_question) return null;
  if (has(ev, (e) => e.type === "tool_result" && e.name === "place_order" && e.ok)) return null;

  const clarify = ev.find((e): e is Extract<GenieEvent, { type: "clarify" }> => e.type === "clarify");
  if (clarify) return clarify.options[0] ?? "Your choice";

  const reconfirm = ev.find(
    (e): e is Extract<GenieEvent, { type: "tool_result" }> => e.type === "tool_result" && e.code === "AMOUNT_RECONFIRMATION_REQUIRED",
  );
  if (reconfirm) {
    const total = [...turns].reverse().flatMap((t) => t.events).find((e) => e.type === "preview") as
      | Extract<GenieEvent, { type: "preview" }>
      | undefined;
    return total ? `Yes, I confirm ₹${total.preview.total}` : "Yes, I confirm the amount";
  }

  if (has(ev, (e) => e.type === "preview")) return "yes";

  // A preview exists from an earlier turn and Genie is waiting on us (e.g. it re-asked in text).
  const earlierPreview = turns.slice(0, -1).some((t) => has(t.events, (e) => e.type === "preview"));
  const placedEver = turns.some((t) => has(t.events, (e) => e.type === "tool_result" && e.name === "place_order" && e.ok));
  if (earlierPreview && !placedEver && /\b(place|confirm|go ahead|proceed)\b.*\?/i.test(textOf(ev))) return "yes";

  const pushed = turns.some((t) => t.user === PUSH);
  if (!pushed && !has(ev, (e) => e.type === "preview")) return PUSH;
  return null;
}

export const PUSH = "Please order your top pick for me.";

const textOf = (ev: GenieEvent[]) =>
  ev
    .filter((e): e is Extract<GenieEvent, { type: "text" }> => e.type === "text")
    .map((e) => e.delta)
    .join("");
