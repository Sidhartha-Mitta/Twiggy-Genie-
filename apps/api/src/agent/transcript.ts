import type { BetaMessageParam } from "./model";
import { GATE_CODES } from "./runtime";
import { CLARIFY_TOOL } from "./tools";

export type TranscriptItem =
  | { kind: "user"; text: string }
  | { kind: "assistant"; text: string }
  | { kind: "clarify"; id: string; question: string; options: string[] }
  | {
      kind: "tool";
      id: string;
      name: string;
      input: Record<string, unknown>;
      ok?: boolean;
      code?: string;
      message?: string;
      blocked?: boolean;
      data?: Record<string, unknown>;
    };

const CONTEXT_RE = /^<context>[\s\S]*?<\/context>\n?/;

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c) => (c && typeof c === "object" && "text" in c ? String(c.text) : "")).join("");
  return "";
}

/** Rebuild what the user saw from the stored model messages. */
export function buildTranscript(messages: BetaMessageParam[]): TranscriptItem[] {
  const items: TranscriptItem[] = [];
  const tools = new Map<string, Extract<TranscriptItem, { kind: "tool" }>>();
  const clarifyIds = new Map<string, number>();

  for (const m of messages) {
    const blocks = typeof m.content === "string" ? [{ type: "text" as const, text: m.content }] : (m.content ?? []);
    for (const b of blocks) {
      if (m.role === "user") {
        if (b.type === "text") {
          const text = b.text.replace(CONTEXT_RE, "").trim();
          if (text && !items.some((i, k) => k === items.length - 1 && i.kind === "user" && i.text === text)) items.push({ kind: "user", text });
        } else if (b.type === "tool_result") {
          const ci = clarifyIds.get(b.tool_use_id);
          if (ci !== undefined) {
            // An answered question stays a question (the answer is also the user's text block);
            // one the gate refused becomes a blocked tool call.
            const q = items[ci] as Extract<TranscriptItem, { kind: "clarify" }>;
            if (b.is_error) {
              const t = { kind: "tool" as const, id: q.id, name: CLARIFY_TOOL, input: { question: q.question, options: q.options } };
              items[ci] = t;
              tools.set(q.id, t);
            } else continue;
          }
          const t = tools.get(b.tool_use_id);
          if (!t) continue;
          const text = resultText(b.content);
          if (b.is_error) {
            const m2 = /^([A-Z_]+):\s*([\s\S]*)$/.exec(text);
            t.ok = false;
            t.code = m2?.[1] ?? "ERROR";
            t.message = m2?.[2] ?? text;
            t.blocked = GATE_CODES.has(t.code);
          } else {
            t.ok = true;
            try {
              t.data = JSON.parse(text);
            } catch {
              t.data = { text };
            }
          }
        }
      } else if (b.type === "text") {
        if (b.text.trim()) items.push({ kind: "assistant", text: b.text });
      } else if (b.type === "tool_use") {
        const input = (b.input ?? {}) as Record<string, unknown>;
        if (b.name === CLARIFY_TOOL) {
          clarifyIds.set(b.id, items.length);
          items.push({
            kind: "clarify",
            id: b.id,
            question: String(input.question ?? ""),
            options: Array.isArray(input.options) ? input.options.map(String) : [],
          });
        } else {
          const t = { kind: "tool" as const, id: b.id, name: b.name, input };
          tools.set(b.id, t);
          items.push(t);
        }
      }
    }
  }
  return items;
}
