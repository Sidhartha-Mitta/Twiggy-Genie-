import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { DomainError } from "@twiggy/core";
import type { AppContext } from "../context";
import { requireUser, user } from "../http/auth";
import { usualOrders } from "../services/orders";
import { getProfile } from "../services/users";
import { buildSystemPrompt } from "./prompt";
import { runTurn, type GenieEvent } from "./runtime";
import { createConversation, getConversation, listConversations, loadMessages } from "./store";
import { buildTranscript } from "./transcript";

const MessageInput = z.object({ text: z.string().trim().min(1).max(2000) });

/** Genie's chat API, used by the web app. Mounted under /api. */
export function genieRouter(ctx: AppContext): Router {
  const r = Router();
  const auth = requireUser(ctx);
  const chatLimit = rateLimit({
    windowMs: 60_000,
    limit: 20,
    keyGenerator: (req) => req.user?.id ?? "anon",
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_req, _res, next) => next(new DomainError("RATE_LIMITED", "You're sending messages too fast. Wait a moment.")),
  });

  r.get("/conversations", auth, async (req, res) => {
    res.json({ conversations: await listConversations(ctx, user(req).id) });
  });

  r.post("/conversations", auth, async (req, res) => {
    const u = user(req);
    const profile = await getProfile(ctx, u.id);
    const model = ctx.genie?.model?.model ?? ctx.config.genie.model;
    const usual = await usualOrders(ctx, u.id);
    const c = await createConversation(ctx, u.id, model, buildSystemPrompt({ ...profile, name: u.isEval ? null : u.name }, usual));
    res.status(201).json({ conversation_id: c.id, title: "New chat", items: [] });
  });

  r.get("/conversations/:id", auth, async (req, res) => {
    const c = await getConversation(ctx, user(req).id, String(req.params.id));
    const items = buildTranscript(await loadMessages(ctx, c.id));
    const pending = c.state.pending && new Date(c.state.pending.expiresAt) > ctx.now()
      ? { total: c.state.pending.total, needs_amount_ack: c.state.pending.needsAmountAck, expires_at: c.state.pending.expiresAt }
      : null;
    res.json({ conversation_id: c.id, title: c.title ?? "New chat", items, pending_confirmation: pending });
  });

  /**
   * Send a message; the reply streams back as server-sent events on this response
   * (one JSON GenieEvent per `data:` line). Closing the request stops Genie.
   */
  r.post("/conversations/:id/messages", auth, chatLimit, async (req, res) => {
    const { text } = MessageInput.parse(req.body);
    const id = String(req.params.id);
    await getConversation(ctx, user(req).id, id); // 404 before switching to a stream

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    const abort = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) abort.abort();
    });
    const emit = (e: GenieEvent) => {
      if (!res.writableEnded) res.write(`data: ${JSON.stringify(e)}\n\n`);
    };
    const heartbeat = setInterval(() => !res.writableEnded && res.write(": ping\n\n"), 15_000);
    try {
      await runTurn(ctx, { userId: user(req).id, conversationId: id, text, emit, signal: abort.signal });
    } catch (e) {
      const err = e instanceof DomainError ? e : new DomainError("LLM_ERROR", "Genie hit an unexpected error.");
      if (!(e instanceof DomainError)) console.error(e);
      emit({ type: "error", code: err.code, message: err.message });
      emit({ type: "done", outcome: "error" });
    } finally {
      clearInterval(heartbeat);
      res.end();
    }
  });

  return r;
}
