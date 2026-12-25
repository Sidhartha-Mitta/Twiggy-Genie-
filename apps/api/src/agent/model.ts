import Anthropic from "@anthropic-ai/sdk";
import { DomainError } from "@twiggy/core";

export type BetaMessage = Anthropic.Beta.Messages.BetaMessage;
export type BetaMessageParam = Anthropic.Beta.Messages.BetaMessageParam;
export type BetaTool = Anthropic.Beta.Messages.BetaTool;
export type BetaToolUseBlock = Anthropic.Beta.Messages.BetaToolUseBlock;
export type BetaToolResultBlockParam = Anthropic.Beta.Messages.BetaToolResultBlockParam;
export type BetaContentBlockParam = Anthropic.Beta.Messages.BetaContentBlockParam;
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface ModelRequest {
  system: string;
  tools: BetaTool[];
  messages: BetaMessageParam[];
  signal?: AbortSignal;
  /** Called with each streamed text fragment. */
  onText?: (delta: string) => void;
}

/** One model call. The runtime owns the loop; a client only turns a request into a message. */
export interface ModelClient {
  readonly model: string;
  call(req: ModelRequest): Promise<BetaMessage>;
}

/* ------------------------------------------------------------------ Claude */

export interface ClaudeOptions {
  model: string;
  effort: Effort;
  fallbacks: boolean;
  client?: Anthropic;
}

export class ClaudeModelClient implements ModelClient {
  readonly model: string;
  private readonly client: Anthropic;

  constructor(private readonly opts: ClaudeOptions) {
    this.model = opts.model;
    this.client = opts.client ?? new Anthropic();
  }

  async call(req: ModelRequest): Promise<BetaMessage> {
    const stream = this.client.beta.messages.stream(
      {
        model: this.model,
        max_tokens: 32000,
        thinking: { type: "adaptive" },
        output_config: { effort: this.opts.effort },
        // The system prompt is frozen per conversation; cache it, and let auto-caching
        // cover the growing message history.
        system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
        cache_control: { type: "ephemeral" },
        tools: req.tools,
        messages: req.messages,
        ...(this.opts.fallbacks ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      },
      { signal: req.signal },
    );
    if (req.onText) stream.on("text", (delta) => req.onText!(delta));
    try {
      return await stream.finalMessage();
    } catch (e) {
      throw toDomainError(e);
    }
  }
}

function toDomainError(e: unknown): unknown {
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
    return new DomainError("LLM_NOT_CONFIGURED", "Genie's model credentials were rejected. Check ANTHROPIC_API_KEY.");
  }
  if (e instanceof Anthropic.RateLimitError) {
    return new DomainError("RATE_LIMITED", "Genie is busy right now (model rate limit). Try again in a moment.");
  }
  if (e instanceof Anthropic.APIUserAbortError) return e;
  if (e instanceof Anthropic.APIError) {
    return new DomainError("LLM_ERROR", `The model call failed (${e.status ?? "network"}). Try again.`);
  }
  if (e instanceof Error && /credentials|api key|apiKey|authToken/i.test(e.message)) {
    return new DomainError("LLM_NOT_CONFIGURED", "Genie has no model credentials. Set ANTHROPIC_API_KEY or run `ant auth login`.");
  }
  return e;
}

/* ------------------------------------------------------------------ cost */

/** USD per million tokens: [input, output, cache read, cache write (5 min)]. */
const PRICES: Record<string, [number, number, number, number]> = {
  "claude-opus-5-5": [4, 20, 0.2, 5],
  "claude-sonnet-5-5": [2, 10, 0.1, 2.5],
  "claude-haiku-5-5": [0.1, 0.5, 0.01, 0.125],
  "claude-fable-5-2": [8, 40, 0.2, 10],
  // Gemini (Standard tier; implicit caching has no write charge). Flash prices double on 2027-01-01.
  "gemini-3.8-flash": [0.75, 3.75, 0.075, 0],
  "gemini-3.6-flash": [0.75, 3.75, 0.075, 0],
  "gemini-3-flash-preview": [0.5, 3, 0.05, 0],
  "gemini-3.1-pro-preview": [2, 12, 0.2, 0],
  "gemini-helium": [1.5, 7.5, 0.075, 0],
  "gemini-4-hydrogen": [1.5, 7.5, 0.075, 0],
  "gemini-4-neon": [3, 15, 0.15, 0],
  "gemini-4-carbon": [4, 20, 0.2, 0],
};
const FLASH_2027: [number, number, number, number] = [1.5, 7.5, 0.15, 0];

function priceFor(model: string): [number, number, number, number] {
  if ((model === "gemini-3.8-flash" || model === "gemini-3.6-flash") && Date.now() >= Date.UTC(2027, 0, 1)) return FLASH_2027;
  // A Gemini model missing from the table is estimated at Flash prices, not Claude's.
  return PRICES[model] ?? (model.startsWith("gemini-") ? PRICES["gemini-3.8-flash"]! : PRICES["claude-opus-5-5"]!);
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
}

export const emptyUsage = (): Usage => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 });

export function addUsage(total: Usage, msg: BetaMessage): void {
  const u = msg.usage;
  const input = u.input_tokens ?? 0;
  const output = u.output_tokens ?? 0;
  const read = u.cache_read_input_tokens ?? 0;
  const write = u.cache_creation_input_tokens ?? 0;
  const [pi, po, pr, pw] = priceFor(msg.model);
  total.inputTokens += input;
  total.outputTokens += output;
  total.cacheReadTokens += read;
  total.cacheWriteTokens += write;
  total.costUsd += (input * pi + output * po + read * pr + write * pw) / 1_000_000;
}

/* ------------------------------------------------------------------ scripted (tests, offline evals) */

export type ScriptStep =
  | { text: string }
  | { tool: string; input?: Record<string, unknown>; text?: string }
  | { tools: Array<{ tool: string; input?: Record<string, unknown> }>; text?: string };

/**
 * A stand-in model for tests: each call pops the next step. A step may also be a function of
 * the conversation so far, to react to tool results.
 */
export class ScriptedModelClient implements ModelClient {
  readonly model = "scripted";
  readonly requests: ModelRequest[] = [];
  private n = 0;

  constructor(private readonly steps: Array<ScriptStep | ((messages: BetaMessageParam[]) => ScriptStep)>) {}

  push(...steps: Array<ScriptStep | ((messages: BetaMessageParam[]) => ScriptStep)>) {
    this.steps.push(...steps);
  }

  async call(req: ModelRequest): Promise<BetaMessage> {
    this.requests.push({ ...req, messages: structuredClone(req.messages) });
    const raw = this.steps.shift();
    if (!raw) throw new Error("ScriptedModelClient: script exhausted");
    const step = typeof raw === "function" ? raw(req.messages) : raw;
    const content: BetaMessage["content"] = [];
    if ("text" in step && step.text) {
      req.onText?.(step.text);
      content.push({ type: "text", text: step.text, citations: null } as BetaMessage["content"][number]);
    }
    const calls = "tools" in step ? step.tools : "tool" in step ? [{ tool: step.tool, input: step.input }] : [];
    for (const c of calls) {
      content.push({ type: "tool_use", id: `toolu_${++this.n}`, name: c.tool, input: c.input ?? {} } as BetaMessage["content"][number]);
    }
    return {
      id: `msg_${this.n}`,
      type: "message",
      role: "assistant",
      model: this.model,
      content,
      stop_reason: calls.length ? "tool_use" : "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    } as unknown as BetaMessage;
  }
}
