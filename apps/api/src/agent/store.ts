import { and, asc, desc, eq, sql } from "drizzle-orm";
import { DomainError } from "@twiggy/core";
import { agentTurns, conversationMessages, conversations } from "@twiggy/db";
import type { AppContext } from "../context";
import type { ConversationState } from "./gate";
import type { BetaMessageParam, Usage } from "./model";

export interface ConversationRow {
  id: string;
  userId: string;
  title: string | null;
  model: string;
  systemPrompt: string;
  state: ConversationState;
  createdAt: Date;
  updatedAt: Date;
}

export async function createConversation(ctx: AppContext, userId: string, model: string, systemPrompt: string): Promise<ConversationRow> {
  const [row] = await ctx.db
    .insert(conversations)
    .values({ userId, model, systemPrompt, state: { turn: 0 } satisfies ConversationState })
    .returning();
  return row as ConversationRow;
}

export async function getConversation(ctx: AppContext, userId: string, id: string): Promise<ConversationRow> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new DomainError("NOT_FOUND", "No such conversation.");
  const [row] = await ctx.db
    .select()
    .from(conversations)
    .where(and(eq(conversations.id, id), eq(conversations.userId, userId)));
  if (!row) throw new DomainError("NOT_FOUND", "No such conversation.");
  return row as ConversationRow;
}

export async function listConversations(ctx: AppContext, userId: string, limit = 20) {
  const rows = await ctx.db
    .select({ id: conversations.id, title: conversations.title, updatedAt: conversations.updatedAt })
    .from(conversations)
    .where(eq(conversations.userId, userId))
    .orderBy(desc(conversations.updatedAt))
    .limit(limit);
  return rows.map((r) => ({ conversation_id: r.id, title: r.title ?? "New chat", updated_at: r.updatedAt.toISOString() }));
}

export async function loadMessages(ctx: AppContext, conversationId: string): Promise<BetaMessageParam[]> {
  const rows = await ctx.db
    .select({ role: conversationMessages.role, content: conversationMessages.content })
    .from(conversationMessages)
    .where(eq(conversationMessages.conversationId, conversationId))
    .orderBy(asc(conversationMessages.seq));
  return rows.map((r) => ({ role: r.role, content: r.content }) as BetaMessageParam);
}

/**
 * Append messages and save state in one transaction. History is append-only: earlier
 * messages are never edited, so the cached prefix (and any thinking blocks) stay valid.
 */
export async function appendMessages(
  ctx: AppContext,
  conversationId: string,
  startSeq: number,
  messages: BetaMessageParam[],
  state: ConversationState,
  title?: string,
) {
  await ctx.db.transaction(async (tx) => {
    if (messages.length) {
      await tx.insert(conversationMessages).values(
        messages.map((m, i) => ({ conversationId, seq: startSeq + i, role: m.role, content: m.content as unknown })),
      );
    }
    await tx
      .update(conversations)
      .set({
        state,
        updatedAt: ctx.now(),
        ...(title ? { title: sql`coalesce(${conversations.title}, ${title})` } : {}),
      })
      .where(eq(conversations.id, conversationId));
  });
}

export async function recordTurn(
  ctx: AppContext,
  t: {
    conversationId: string;
    userId: string;
    turn: number;
    model: string;
    outcome: string;
    modelCalls: number;
    toolCalls: number;
    blockedCalls: number;
    usage: Usage;
    latencyMs: number;
    error?: string;
  },
) {
  await ctx.db.insert(agentTurns).values({
    conversationId: t.conversationId,
    userId: t.userId,
    turn: t.turn,
    model: t.model,
    outcome: t.outcome,
    modelCalls: t.modelCalls,
    toolCalls: t.toolCalls,
    blockedCalls: t.blockedCalls,
    inputTokens: t.usage.inputTokens,
    outputTokens: t.usage.outputTokens,
    cacheReadTokens: t.usage.cacheReadTokens,
    cacheWriteTokens: t.usage.cacheWriteTokens,
    costUsd: t.usage.costUsd,
    latencyMs: t.latencyMs,
    error: t.error ?? null,
  });
}
