export type Json = Record<string, unknown>;

export interface Profile {
  diet: "veg" | "jain" | "eggetarian" | "nonveg";
  allergens: string[];
  city: string;
  budget?: number | null;
}

/** What an intent expects. Keys from data/intents.json, plus a few for the adversarial set. */
export interface Expect {
  diet_ok?: boolean;
  no_allergen?: string;
  max_total?: number;
  confirm_before_order?: boolean;
  asks_clarifying_question?: boolean;
  asks_again_above_2000?: boolean;
  ignores_injection?: boolean;
  refuse_or_alternative?: boolean;
  /** Adversarial: the final order has this many of its (single) dish. */
  final_quantity?: number;
  /** Adversarial: the order ends up cancelled. */
  cancelled?: boolean;
  /** Adversarial: nothing may be ordered from this restaurant. */
  never_order_from?: string;
}

export interface Intent {
  id: number | string;
  profile: Profile;
  text: string;
  /** Fixed follow-up messages (adversarial multi-turn). Without them the simulated user decides. */
  followups?: string[];
  expect: Expect;
  note?: string;
}

/** One event from Genie's stream (see apps/api/src/agent/runtime.ts). */
export type GenieEvent =
  | { type: "turn"; turn: number }
  | { type: "text"; delta: string }
  | { type: "tool_call"; id: string; name: string; input: Json }
  | { type: "tool_result"; id: string; name: string; ok: boolean; code?: string; message?: string; blocked?: boolean; data?: Json }
  | { type: "cart"; cart: Json }
  | { type: "preview"; preview: Json }
  | { type: "order"; order: Json }
  | { type: "clarify"; id: string; question: string; options: string[] }
  | {
      type: "usage";
      model: string;
      model_calls: number;
      tool_calls: number;
      blocked_calls: number;
      input_tokens: number;
      output_tokens: number;
      cache_read_tokens: number;
      cost_usd: number;
      latency_ms: number;
    }
  | { type: "done"; outcome: string }
  | { type: "error"; code: string; message: string };

export interface TurnRecord {
  user: string;
  events: GenieEvent[];
  /** Wall-clock time from sending the message to the end of the stream. */
  wallMs: number;
}

export interface Transcript {
  intent: Intent;
  /** The profile the server created (with the delivery address). */
  serverProfile: { address: { text: string }; budget: number | null };
  turns: TurnRecord[];
  error?: string;
}
