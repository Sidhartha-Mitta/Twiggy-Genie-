/**
 * Genie's agent loop. One call = one user message: stream model output, run the tool calls it
 * makes through Twiggy's own MCP server (in memory, as user-bound as any external client), and
 * apply the code-level gates before anything with consequences happens.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { DomainError } from "@twiggy/core";
import type { AppContext } from "../context";
import { createMcpServer } from "../mcp/server";
import { viewCart } from "../services/cart";
import { gateCancelOrder, gateClarify, gatePlaceOrder, type ConversationState, type GateDecision } from "./gate";
import {
  addUsage,
  ClaudeModelClient,
  emptyUsage,
  type BetaContentBlockParam,
  type BetaMessageParam,
  type BetaToolResultBlockParam,
  type BetaToolUseBlock,
  type ModelClient,
} from "./model";
import { GeminiModelClient } from "./gemini";
import { turnContext, type CartSummary } from "./prompt";
import { appendMessages, getConversation, loadMessages, recordTurn } from "./store";
import { CART_MUTATIONS, CLARIFY_TOOL, genieTools } from "./tools";

type Json = Record<string, unknown>;

export type GenieEvent =
  | { type: "turn"; turn: number; conversation_id: string }
  | { type: "text"; delta: string }
  | { type: "tool_call"; id: string; name: string; input: Json }
  | { type: "tool_result"; id: string; name: string; ok: true; data: Json }
  | { type: "tool_result"; id: string; name: string; ok: false; code: string; message: string; blocked: boolean }
  | { type: "cart"; cart: Json }
  | { type: "preview"; preview: Json }
  | { type: "order"; order: Json }
  | { type: "clarify"; id: string; question: string; options: string[] }
  | { type: "usage"; model: string; model_calls: number; tool_calls: number; blocked_calls: number; input_tokens: number; output_tokens: number; cache_read_tokens: number; cost_usd: number; latency_ms: number }
  | { type: "done"; outcome: TurnOutcome }
  | { type: "error"; code: string; message: string };

export type TurnOutcome = "reply" | "clarify" | "step_limit" | "refused" | "error" | "aborted";

export interface TurnInput {
  userId: string;
  conversationId: string;
  text: string;
  emit: (e: GenieEvent) => void;
  signal?: AbortSignal;
}

/** Codes that mean Genie's own code stopped a call (shown as "blocked" in the UI). */
export const GATE_CODES = new Set(["NO_PREVIEW", "PREVIEW_EXPIRED", "USER_CONFIRMATION_REQUIRED", "AMOUNT_RECONFIRMATION_REQUIRED", "AMOUNT_MISMATCH", "CLARIFICATION_LIMIT"]);

const busy = new Set<string>();
let sharedModel: ModelClient | undefined;

export function modelFor(ctx: AppContext): ModelClient {
  if (ctx.genie?.model) return ctx.genie.model;
  const g = ctx.config.genie;
  sharedModel ??=
    g.provider === "google"
      ? new GeminiModelClient({ model: g.model, effort: g.effort, apiKey: g.googleApiKey, fallbackModels: g.fallbackModels })
      : new ClaudeModelClient(g);
  return sharedModel;
}

/** What the model sees for a preview: everything except the confirmation id, which stays in code. */
function previewForModel(data: Json): Json {
  const { confirmation_id: _, next_step: __, ...rest } = data;
  return {
    ...rest,
    confirmation: "held by Genie; place_order needs no arguments",
    next_step: "Summarise this preview for the user (items, total, ETA, address), ask whether to place it, and end your turn.",
  };
}

export async function runTurn(ctx: AppContext, input: TurnInput): Promise<TurnOutcome> {
  const { userId, conversationId, emit, signal } = input;
  const text = input.text.trim().slice(0, 2000);
  if (!text) throw new DomainError("VALIDATION_ERROR", "Message is empty.");
  const convo = await getConversation(ctx, userId, conversationId);
  if (busy.has(conversationId)) throw new DomainError("CONVERSATION_BUSY", "Genie is still answering your last message.");
  busy.add(conversationId);

  const started = Date.now();
  const usage = emptyUsage();
  let modelCalls = 0;
  let toolCalls = 0;
  let blockedCalls = 0;
  let outcome: TurnOutcome = "reply";
  let errorText: string | undefined;
  let mcp: Client | undefined;
  let state: ConversationState | undefined;
  let model: ModelClient | undefined;

  try {
    model = modelFor(ctx);
    const history = await loadMessages(ctx, conversationId);
    state = { ...convo.state, turn: (convo.state.turn ?? 0) + 1, userText: text };
    emit({ type: "turn", turn: state.turn, conversation_id: conversationId });

    // The user's message. If Genie asked a clarifying question last turn, the answer is that
    // tool call's result (and results of calls made alongside it go back with it).
    // The cart as it is now: it outlives chats and the user can edit it in the panel.
    const cartNow = (await viewCart(ctx, userId)) as unknown as CartSummary;
    const context: BetaContentBlockParam = { type: "text", text: `${turnContext(ctx.now(), cartNow)}\n${text}` };
    let userContent: BetaContentBlockParam[];
    if (state.awaiting) {
      userContent = [
        ...(state.awaiting.otherResults as BetaContentBlockParam[]),
        { type: "tool_result", tool_use_id: state.awaiting.questionToolUseId, content: `The user answered: ${text}` },
        context,
      ];
      delete state.awaiting;
    } else {
      userContent = [context];
    }
    const messages: BetaMessageParam[] = [...history, { role: "user", content: userContent }];
    let seq = history.length;
    await appendMessages(ctx, conversationId, seq, [messages[messages.length - 1]!], state, text.slice(0, 60));
    seq += 1;

    // Twiggy's MCP server, bound to this user, over an in-memory transport.
    const server = createMcpServer(ctx, userId);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    mcp = new Client({ name: "genie", version: "1.0.0" });
    await mcp.connect(clientSide);
    const tools = genieTools((await mcp.listTools()).tools);

    const st = state;
    const callTool = async (use: BetaToolUseBlock): Promise<{ result: BetaToolResultBlockParam | null; clarify?: true }> => {
      const args = (use.input ?? {}) as Json;
      emit({ type: "tool_call", id: use.id, name: use.name, input: args });
      toolCalls++;

      const refuse = (d: Extract<GateDecision, { allow: false }>): { result: BetaToolResultBlockParam } => {
        blockedCalls++;
        emit({ type: "tool_result", id: use.id, name: use.name, ok: false, code: d.code, message: d.message, blocked: true });
        return { result: { type: "tool_result", tool_use_id: use.id, is_error: true, content: `${d.code}: ${d.message}` } };
      };

      if (use.name === CLARIFY_TOOL) {
        const d = gateClarify(st);
        if (!d.allow) return refuse(d);
        const question = String(args.question ?? "").slice(0, 200);
        const options = (Array.isArray(args.options) ? args.options : []).map(String).slice(0, 4);
        emit({ type: "clarify", id: use.id, question, options });
        st.clarifiedTurn = st.turn;
        return { result: null, clarify: true };
      }

      let callArgs = args;
      if (use.name === "place_order") {
        const d = gatePlaceOrder(st, ctx.now());
        if (!d.allow) {
          if (d.state && st.pending) st.pending = { ...st.pending, ...d.state };
          return refuse(d);
        }
        callArgs = d.args;
      } else if (use.name === "cancel_order") {
        const d = gateCancelOrder(st, args);
        if (!d.allow) return refuse(d);
      }

      let res: CallToolResult;
      try {
        res = (await mcp!.callTool({ name: use.name, arguments: callArgs })) as CallToolResult;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        emit({ type: "tool_result", id: use.id, name: use.name, ok: false, code: "INVALID_INPUT", message, blocked: false });
        return { result: { type: "tool_result", tool_use_id: use.id, is_error: true, content: `INVALID_INPUT: ${message}` } };
      }

      if (res.isError) {
        const err = (res._meta?.["twiggy/error"] as { code?: string; message?: string } | undefined) ?? {};
        const code = err.code ?? "ERROR";
        const message = err.message ?? (res.content[0]?.type === "text" ? res.content[0].text : "Tool failed.");
        if (use.name === "place_order" && /^(CART_CHANGED|CONFIRMATION_|AMOUNT_ACK)/.test(code)) delete st.pending;
        emit({ type: "tool_result", id: use.id, name: use.name, ok: false, code, message, blocked: false });
        return { result: { type: "tool_result", tool_use_id: use.id, is_error: true, content: `${code}: ${message}` } };
      }

      const data = (res.structuredContent ?? {}) as Json;
      let forModel: Json = data;
      if (use.name === "preview_order") {
        st.pending = {
          confirmationId: String(data.confirmation_id),
          total: Number(data.total),
          needsAmountAck: Boolean(data.requires_amount_ack),
          previewTurn: st.turn,
          expiresAt: String(data.expires_at),
        };
        forModel = previewForModel(data);
        emit({ type: "preview", preview: forModel });
      } else if (CART_MUTATIONS.has(use.name)) {
        delete st.pending;
        emit({ type: "cart", cart: data });
      } else if (use.name === "view_cart") {
        emit({ type: "cart", cart: data });
      } else if (use.name === "place_order") {
        delete st.pending;
        emit({ type: "order", order: data });
        emit({ type: "cart", cart: (await viewCart(ctx, userId)) as unknown as Json });
      } else if (use.name === "track_order" || use.name === "cancel_order") {
        emit({ type: "order", order: data });
      }
      emit({ type: "tool_result", id: use.id, name: use.name, ok: true, data: forModel });
      return { result: { type: "tool_result", tool_use_id: use.id, content: JSON.stringify(forModel) } };
    };

    let step = 0;
    for (; step < ctx.config.genie.maxSteps; step++) {
      if (signal?.aborted) {
        outcome = "aborted";
        break;
      }
      const msg = await model.call({
        system: convo.systemPrompt,
        tools,
        messages,
        signal,
        onText: (delta) => emit({ type: "text", delta }),
      });
      modelCalls++;
      addUsage(usage, msg);

      if (msg.stop_reason === "refusal") {
        // Discard the partial turn; the user's message stays in history.
        emit({ type: "text", delta: "\n\nSorry, I can't help with that one. Is there something you'd like to order?" });
        outcome = "refused";
        break;
      }
      const uses = msg.content.filter((b): b is BetaToolUseBlock => b.type === "tool_use");
      if (msg.stop_reason === "max_tokens" && uses.length) {
        throw new DomainError("LLM_ERROR", "The model's reply was cut off mid tool call. Please try again.");
      }

      const assistant: BetaMessageParam = { role: "assistant", content: msg.content as BetaContentBlockParam[] };
      if (!uses.length) {
        messages.push(assistant);
        await appendMessages(ctx, conversationId, seq, [assistant], st);
        seq += 1;
        break;
      }

      // Run the calls in order (cart edits depend on each other).
      const results: BetaToolResultBlockParam[] = [];
      let clarifyId: string | undefined;
      for (const use of uses) {
        const r = await callTool(use);
        if (r.clarify) clarifyId = use.id;
        else if (r.result) results.push(r.result);
      }

      if (clarifyId) {
        // Wait for the user: their next message becomes the question's result.
        st.awaiting = { questionToolUseId: clarifyId, otherResults: results };
        messages.push(assistant);
        await appendMessages(ctx, conversationId, seq, [assistant], st);
        seq += 1;
        outcome = "clarify";
        break;
      }

      const toolMsg: BetaMessageParam = { role: "user", content: results };
      messages.push(assistant, toolMsg);
      await appendMessages(ctx, conversationId, seq, [assistant, toolMsg], st);
      seq += 2;
    }
    if (step >= ctx.config.genie.maxSteps) {
      outcome = "step_limit";
      emit({ type: "text", delta: "\n\nI've hit my step limit for this message. Tell me how you'd like to continue." });
    }
  } catch (e) {
    const aborted = signal?.aborted || (e instanceof Error && e.name.includes("Abort"));
    outcome = aborted ? "aborted" : "error";
    if (!aborted) {
      const err = e instanceof DomainError ? e : null;
      if (!err) console.error("genie turn failed", e);
      errorText = err ? `${err.code}: ${err.message}` : String(e);
      emit({ type: "error", code: err?.code ?? "INTERNAL", message: err?.message ?? "Genie hit an unexpected error." });
    }
  } finally {
    await mcp?.close().catch(() => {});
    if (state) {
      if (outcome === "error" || outcome === "aborted" || outcome === "refused" || outcome === "step_limit") {
        await appendMessages(ctx, conversationId, 0, [], state).catch(() => {});
      }
      const latencyMs = Date.now() - started;
      emit({
        type: "usage",
        model: model?.model ?? ctx.config.genie.model,
        model_calls: modelCalls,
        tool_calls: toolCalls,
        blocked_calls: blockedCalls,
        input_tokens: usage.inputTokens,
        output_tokens: usage.outputTokens,
        cache_read_tokens: usage.cacheReadTokens,
        cost_usd: Number(usage.costUsd.toFixed(5)),
        latency_ms: latencyMs,
      });
      await recordTurn(ctx, {
        conversationId,
        userId,
        turn: state.turn,
        model: model?.model ?? ctx.config.genie.model,
        outcome,
        modelCalls,
        toolCalls,
        blockedCalls,
        usage,
        latencyMs,
        error: errorText,
      }).catch((e) => console.error("recordTurn failed", e));
    }
    busy.delete(conversationId);
  }
  emit({ type: "done", outcome });
  return outcome;
}
