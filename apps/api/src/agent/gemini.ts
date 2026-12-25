import { randomUUID } from "node:crypto";
import { DomainError } from "@twiggy/core";
import type { BetaMessage, BetaMessageParam, BetaTool, Effort, ModelClient, ModelRequest } from "./model";

/**
 * Genie on Gemini, over the REST API (streamGenerateContent with SSE). Plain fetch, so it runs on
 * Node 18 as well as 22; Google's SDK needs 22.
 *
 * Genie's history stays in one format (the Messages API shape the runtime and store use), and this
 * client translates at the edge:
 * - out: text, tool_use and tool_result blocks become text, functionCall and functionResponse parts;
 * - in: Gemini's parts become text and tool_use blocks, finishReason becomes stop_reason, and
 *   usageMetadata becomes usage.
 *
 * Gemini 3+ requires a function call's thoughtSignature to be sent back with that call on later
 * requests. The signature (and Gemini's own call id, if any) is carried inside the tool_use id, so it
 * survives the database round trip with no schema change.
 */

const API = "https://generativelanguage.googleapis.com/v1beta/models";

interface GeminiPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { name: string; args?: Record<string, unknown>; id?: string };
  functionResponse?: { name: string; response: Record<string, unknown>; id?: string };
}
interface GeminiContent {
  role: "user" | "model";
  parts: GeminiPart[];
}
interface GeminiChunk {
  candidates?: Array<{ content?: { parts?: GeminiPart[] }; finishReason?: string }>;
  promptFeedback?: { blockReason?: string };
  usageMetadata?: {
    promptTokenCount?: number;
    cachedContentTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
  };
  error?: { code?: number; message?: string; status?: string };
}

export interface GeminiOptions {
  model: string;
  effort: Effort;
  apiKey?: string;
  fetch?: typeof fetch;
  /** Retries per model on overload before moving on (default 1). */
  retries?: number;
  /** Models to try, in order, when the main one is overloaded or out of quota. */
  fallbackModels?: string[];
}

/** How long a model that was overloaded or out of quota is skipped. */
const COOLDOWN_MS = 60_000;
const coolingUntil = new Map<string, number>();
/** For tests. */
export function resetGeminiCooldowns() {
  coolingUntil.clear();
}

class Overloaded extends Error {
  /** quota: the model's quota is used up (not a passing spike); cooldownMs: how long to skip it. */
  constructor(
    readonly status: number,
    readonly cooldownMs = COOLDOWN_MS,
    readonly quota = false,
  ) {
    super(`overloaded (${status})`);
  }
}

/** Longest a model is skipped after Google says its quota is gone (a daily quota resets within a day). */
const MAX_QUOTA_COOLDOWN_MS = 24 * 3600_000;

/**
 * A 429 that is not a brief spike: a daily quota (quotaId ...PerDay...) or a retryDelay over a
 * minute. Retrying it only adds latency, so the caller moves straight to the next model and
 * skips this one for the delay Google gives (at least 10 minutes for a daily quota).
 */
export function quotaCooldown(status: number, text: string): number | null {
  if (status !== 429) return null;
  const perDay = /PerDay/i.test(text);
  const m = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(text);
  const delay = m ? Number(m[1]) * 1000 : NaN;
  if (!perDay && !(delay > 60_000)) return null;
  const base = Number.isFinite(delay) ? delay : 3600_000;
  return Math.min(Math.max(base, perDay ? 600_000 : 0), MAX_QUOTA_COOLDOWN_MS);
}

const THINKING_LEVEL: Record<Effort, string> = { low: "LOW", medium: "MEDIUM", high: "HIGH", xhigh: "XHIGH", max: "XHIGH" };
const RETRYABLE = new Set([429, 500, 503, 504]);
let BACKOFF_MS = 1000;
/** For tests. */
export function setGeminiBackoff(ms: number) {
  BACKOFF_MS = ms;
}
function backoff(attempt: number, retryAfter: string | null): number {
  const hinted = retryAfter ? Number(retryAfter) * 1000 : NaN;
  return Number.isFinite(hinted) ? Math.min(hinted, 10_000) : BACKOFF_MS * 2 ** attempt;
}
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), reject(signal.reason)), { once: true });
  });
}
const REFUSALS = new Set(["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION"]);

export class GeminiModelClient implements ModelClient {
  readonly model: string;
  private readonly fetchImpl: typeof fetch;
  private readonly retries: number;

  constructor(private readonly opts: GeminiOptions) {
    this.model = opts.model;
    this.fetchImpl = opts.fetch ?? fetch;
    this.retries = opts.retries ?? 1;
  }

  /**
   * The models to try for one call: the main one, then the fallbacks, skipping any that was
   * overloaded in the last minute (unless every one was).
   */
  private chain(): string[] {
    const all = [this.model, ...(this.opts.fallbackModels ?? []).filter((m) => m !== this.model)];
    const now = Date.now();
    const ready = all.filter((m) => (coolingUntil.get(m) ?? 0) <= now);
    return ready.length ? ready : all;
  }

  /**
   * Opens the stream on the first model that accepts the request. Overload (429, 500, 503, 504)
   * and network errors are retried with backoff, then the next model is tried. All of this
   * happens before any output has streamed, so a reply is never duplicated.
   */
  private async open(build: (model: string) => unknown, signal?: AbortSignal): Promise<{ res: Response; model: string }> {
    let quotaOnly = true;
    for (const model of this.chain()) {
      try {
        return { res: await this.send(model, build(model), signal), model };
      } catch (e) {
        if (!(e instanceof Overloaded)) throw e;
        coolingUntil.set(model, Date.now() + e.cooldownMs);
        quotaOnly &&= e.quota;
      }
    }
    if (quotaOnly) {
      throw new DomainError(
        "RATE_LIMITED",
        "Genie's Gemini quota is used up for now (the free tier allows a few requests a day per model). Try again later, or enable billing for the API key.",
      );
    }
    throw new DomainError("RATE_LIMITED", "Gemini is overloaded right now. Please try again in a minute.");
  }

  private async send(model: string, body: unknown, signal?: AbortSignal): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const last = attempt >= this.retries;
      let res: Response;
      try {
        res = await this.fetchImpl(`${API}/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": this.opts.apiKey! },
          body: JSON.stringify(body),
          signal,
        });
      } catch (e) {
        if (signal?.aborted) throw e;
        if (last) throw new Overloaded(0);
        await sleep(backoff(attempt, null), signal);
        continue;
      }
      if (res.ok && res.body) return res;
      const text = await res.text().catch(() => "");
      if (!RETRYABLE.has(res.status)) throw httpError(res.status, text);
      const quota = quotaCooldown(res.status, text);
      if (quota !== null) throw new Overloaded(res.status, quota, true);
      if (last) throw new Overloaded(res.status);
      await sleep(backoff(attempt, res.headers.get("retry-after")), signal);
    }
  }

  async call(req: ModelRequest): Promise<BetaMessage> {
    if (!this.opts.apiKey) {
      throw new DomainError("LLM_NOT_CONFIGURED", "Genie has no Gemini credentials. Set GEMINI_API_KEY.");
    }
    const contents = toContents(req.messages);
    const build = (model: string) => ({
      systemInstruction: { parts: [{ text: req.system }] },
      contents,
      tools: [{ functionDeclarations: req.tools.map(toDeclaration) }],
      toolConfig: { functionCallingConfig: { mode: "AUTO" } },
      generationConfig: {
        maxOutputTokens: 32000,
        // thinkingLevel is for Gemini 3 and later; earlier models reject it.
        ...(/^gemini-(1|2)\./.test(model) ? {} : { thinkingConfig: { thinkingLevel: THINKING_LEVEL[this.opts.effort] } }),
      },
    });

    const { res, model } = await this.open(build, req.signal);

    const parts: GeminiPart[] = [];
    let finishReason: string | undefined;
    let blockReason: string | undefined;
    let usage: GeminiChunk["usageMetadata"] = {};

    for await (const chunk of sseChunks(res.body!)) {
      if (chunk.error) throw httpError(chunk.error.code ?? 500, chunk.error.message ?? "");
      if (chunk.usageMetadata) usage = chunk.usageMetadata;
      if (chunk.promptFeedback?.blockReason) blockReason = chunk.promptFeedback.blockReason;
      const cand = chunk.candidates?.[0];
      if (!cand) continue;
      if (cand.finishReason) finishReason = cand.finishReason;
      for (const p of cand.content?.parts ?? []) {
        if (p.text && !p.thought) req.onText?.(p.text);
        parts.push(p);
      }
    }

    const content: BetaMessage["content"] = [];
    let text = "";
    const flush = () => {
      if (text) content.push({ type: "text", text, citations: null } as BetaMessage["content"][number]);
      text = "";
    };
    for (const p of parts) {
      if (p.thought) continue;
      if (p.functionCall) {
        flush();
        content.push({
          type: "tool_use",
          id: encodeId(p.functionCall.id, p.thoughtSignature),
          name: p.functionCall.name,
          input: p.functionCall.args ?? {},
        } as BetaMessage["content"][number]);
      } else if (p.text) {
        text += p.text;
      }
    }
    flush();

    const hasCalls = content.some((b) => b.type === "tool_use");
    const stop_reason =
      blockReason || (finishReason && REFUSALS.has(finishReason))
        ? "refusal"
        : finishReason === "MAX_TOKENS"
          ? "max_tokens"
          : hasCalls
            ? "tool_use"
            : "end_turn";
    if (stop_reason === "end_turn" && finishReason && finishReason !== "STOP" && !content.length) {
      throw new DomainError("LLM_ERROR", `Gemini stopped without a reply (${finishReason}). Try again.`);
    }

    const prompt = usage.promptTokenCount ?? 0;
    const cached = usage.cachedContentTokenCount ?? 0;
    return {
      id: `gemini_${randomUUID()}`,
      type: "message",
      role: "assistant",
      // The model that answered (a fallback, if the main one was busy), so cost is priced right.
      model,
      content,
      stop_reason,
      stop_sequence: null,
      usage: {
        input_tokens: Math.max(0, prompt - cached),
        output_tokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
        cache_read_input_tokens: cached,
        cache_creation_input_tokens: 0,
      },
    } as unknown as BetaMessage;
  }
}

/* ------------------------------------------------------------------ translation */

/** Tool-use ids carry Gemini's call id and thought signature: gm_<base64url json>_<nonce>. */
export function encodeId(callId: string | undefined, signature: string | undefined): string {
  const nonce = randomUUID().slice(0, 8);
  if (!callId && !signature) return `gm__${nonce}`;
  const meta = Buffer.from(JSON.stringify({ i: callId, s: signature })).toString("base64url");
  return `gm_${meta}_${nonce}`;
}

export function decodeId(id: string): { callId?: string; signature?: string } {
  const m = /^gm_([A-Za-z0-9_-]*)_[0-9a-f]{8}$/.exec(id);
  if (!m || !m[1]) return {};
  try {
    const { i, s } = JSON.parse(Buffer.from(m[1], "base64url").toString("utf8")) as { i?: string; s?: string };
    return { callId: i, signature: s };
  } catch {
    return {};
  }
}

function toDeclaration(t: BetaTool) {
  const { $schema: _, ...schema } = t.input_schema as Record<string, unknown>;
  return { name: t.name, description: t.description ?? t.name, parametersJsonSchema: schema };
}

export function toContents(messages: BetaMessageParam[]): GeminiContent[] {
  const names = new Map<string, string>(); // tool_use id -> function name
  const out: GeminiContent[] = [];
  for (const m of messages) {
    const role = m.role === "assistant" ? "model" : "user";
    const blocks = typeof m.content === "string" ? [{ type: "text" as const, text: m.content }] : (m.content ?? []);
    const parts: GeminiPart[] = [];
    for (const b of blocks) {
      if (b.type === "text") {
        if (b.text) parts.push({ text: b.text });
      } else if (b.type === "tool_use") {
        names.set(b.id, b.name);
        const { callId, signature } = decodeId(b.id);
        parts.push({
          functionCall: { name: b.name, args: (b.input ?? {}) as Record<string, unknown>, ...(callId ? { id: callId } : {}) },
          ...(signature ? { thoughtSignature: signature } : {}),
        });
      } else if (b.type === "tool_result") {
        const { callId } = decodeId(b.tool_use_id);
        const raw =
          typeof b.content === "string"
            ? b.content
            : (b.content ?? []).map((c) => (c.type === "text" ? c.text : "")).join("\n");
        const value = parseJson(raw);
        parts.push({
          functionResponse: {
            name: names.get(b.tool_use_id) ?? "unknown_tool",
            response: b.is_error ? { error: value } : { result: value },
            ...(callId ? { id: callId } : {}),
          },
        });
      }
      // Thinking blocks from another provider are dropped: Gemini cannot read them.
    }
    if (!parts.length) continue;
    const last = out[out.length - 1];
    if (last && last.role === role) last.parts.push(...parts);
    else out.push({ role, parts });
  }
  return out;
}

function parseJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

async function* sseChunks(body: ReadableStream<Uint8Array>): AsyncGenerator<GeminiChunk> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let data: string[] = [];
  const emit = function* () {
    if (!data.length) return;
    const payload = data.join("\n");
    data = [];
    if (payload.trim() && payload.trim() !== "[DONE]") yield JSON.parse(payload) as GeminiChunk;
  };
  for (;;) {
    const { value, done } = await reader.read();
    buf += done ? decoder.decode() : decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).replace(/\r$/, "");
      buf = buf.slice(nl + 1);
      if (line === "") yield* emit();
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    if (done) break;
  }
  if (buf.startsWith("data:")) data.push(buf.slice(5).trimStart());
  yield* emit();
}

function httpError(status: number, text: string): DomainError {
  let message = text;
  try {
    message = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? text;
  } catch {
    /* plain text */
  }
  if (status === 401 || status === 403 || /api key not valid|API_KEY_INVALID|permission/i.test(message)) {
    return new DomainError("LLM_NOT_CONFIGURED", "Genie's Gemini API key was rejected. Check GEMINI_API_KEY.");
  }
  if (status === 429) return new DomainError("RATE_LIMITED", "Genie is busy right now (Gemini rate limit). Try again in a moment.");
  if (status === 404) return new DomainError("LLM_ERROR", `Gemini does not know this model. Check GENIE_MODEL. (${message.slice(0, 200)})`);
  return new DomainError("LLM_ERROR", `The Gemini call failed (${status}): ${message.slice(0, 300)}`);
}
