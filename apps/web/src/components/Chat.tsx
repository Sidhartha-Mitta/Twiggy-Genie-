import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactElement } from "react";
import type { TranscriptItem, UsualOrder } from "../api";
import { useSpeechInput } from "../voice";
import { Alert, Check, Chevron, Mic, Repeat, Retry, Scooter, Send, Shield, Sparkle, Stop } from "./Icons";
import { RichText } from "./RichText";
import { PreviewCard, ToolCall } from "./ToolCall";

/** Suggestions for the time of day in India (IST), so the first screen fits the moment. */
function moment(now = new Date()) {
  const h = Number(new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", hour12: false }).format(now)) % 24;
  if (h >= 5 && h < 11)
    return {
      greeting: "Good morning",
      meal: "breakfast",
      ideas: [
        { emoji: "🥞", text: "Masala dosa and filter coffee" },
        { emoji: "🫓", text: "Aloo paratha with curd, under ₹200" },
        { emoji: "🥣", text: "Something light for breakfast" },
      ],
    };
  if (h >= 11 && h < 16)
    return {
      greeting: "Good afternoon",
      meal: "lunch",
      ideas: [
        { emoji: "🍱", text: "A filling thali for lunch under ₹300" },
        { emoji: "🍛", text: "Biryani that arrives in 30 minutes" },
        { emoji: "🥗", text: "Healthy lunch, not too spicy" },
      ],
    };
  if (h >= 16 && h < 19)
    return {
      greeting: "Good evening",
      meal: "evening snacks",
      ideas: [
        { emoji: "☕", text: "Chai-time snacks under ₹200" },
        { emoji: "🥙", text: "Pav bhaji or something chatpata" },
        { emoji: "🍟", text: "Quick bites that arrive in 25 minutes" },
      ],
    };
  if (h >= 19 && h < 23)
    return {
      greeting: "Good evening",
      meal: "dinner",
      ideas: [
        { emoji: "🌶️", text: "Something spicy under ₹300, in 30 minutes" },
        { emoji: "🧆", text: "Paneer dinner for two" },
        { emoji: "⭐", text: "Top-rated North Indian for dinner" },
      ],
    };
  return {
    greeting: "Up late?",
    meal: "a late-night bite",
    ideas: [
      { emoji: "🌙", text: "Late-night craving, whatever is still open" },
      { emoji: "⚡", text: "Something quick, arriving in 30 minutes" },
      { emoji: "🍨", text: "Something sweet" },
    ],
  };
}
const HINGLISH = { emoji: "🗣️", text: "Kuch halka sa khana hai, 200 ke andar" };

interface Props {
  items: TranscriptItem[];
  busy: boolean;
  error: string | null;
  onSend: (text: string) => void;
  onStop: () => void;
  /** Resend the message that failed; absent when there is nothing to retry. */
  onRetry?: () => void;
  /** Previews before this index are stale (the cart was edited by hand since). */
  staleBefore?: number;
  /** Preference memory: the user's usual orders, for the first screen. */
  usual?: UsualOrder[];
}

type ToolItem = Extract<TranscriptItem, { kind: "tool" }>;
type Block = { kind: "item"; item: TranscriptItem; index: number } | { kind: "tools"; tools: Array<{ item: ToolItem; index: number }> };

/** Consecutive tool calls form one block, so a long search reads as one step, not a wall of rows. */
function toBlocks(items: TranscriptItem[]): Block[] {
  const out: Block[] = [];
  items.forEach((item, index) => {
    const last = out[out.length - 1];
    if (item.kind === "tool") {
      if (last?.kind === "tools") last.tools.push({ item, index });
      else out.push({ kind: "tools", tools: [{ item, index }] });
    } else out.push({ kind: "item", item, index });
  });
  return out;
}

const SHORT: Record<string, string> = {
  search_restaurants: "searched",
  get_menu: "opened a menu",
  add_to_cart: "added to cart",
  update_cart_item: "updated cart",
  view_cart: "checked cart",
  clear_cart: "cleared cart",
  preview_order: "previewed",
  place_order: "placed order",
  track_order: "tracked",
  cancel_order: "cancelled",
  list_my_orders: "looked up orders",
  get_my_profile: "read profile",
};

function ToolGroup({ tools, live, renderTool }: { tools: Array<{ item: ToolItem; index: number }>; live: boolean; renderTool: (t: { item: ToolItem; index: number }) => ReactElement }) {
  const [open, setOpen] = useState(false);
  // Short groups, the turn in progress, and anything blocked or failed stay expanded.
  const notable = tools.some((t) => t.item.ok === false);
  if (tools.length <= 2 || live || notable || open) {
    return (
      <>
        {tools.length > 2 && !live && !notable && (
          <div className="msg tool-row">
            <button className="tool-group-toggle" onClick={() => setOpen(false)} aria-expanded>
              <span className="steps-count">{tools.length}</span>
              <span className="steps-names">Hide steps</span>
            </button>
          </div>
        )}
        {tools.map(renderTool)}
      </>
    );
  }
  const names = [...new Set(tools.map((t) => SHORT[t.item.name] ?? t.item.name))];
  const withCards = tools.filter((t) => t.item.name === "preview_order" && t.item.ok);
  return (
    <>
      <div className="msg tool-row">
        <button className="tool-group-toggle" onClick={() => setOpen(true)} aria-expanded={false}>
          <span className="steps-count">{tools.length}</span>
          <span className="steps-names">
            {tools.length} steps: {names.join(", ")}
          </span>
          <Chevron size={13} />
        </button>
      </div>
      {withCards.map(renderTool)}
    </>
  );
}

function Avatar() {
  return (
    <div className="avatar" aria-hidden>
      <Sparkle size={15} />
    </div>
  );
}

export function Chat({ items, busy, error, onSend, onStop, onRetry, staleBefore = -1, usual = [] }: Props) {
  const [draft, setDraft] = useState("");
  const voice = useSpeechInput(setDraft, (text) => send(text));
  const now = moment();
  const top = usual[0];
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [items, busy, error]);

  const send = (text: string) => {
    const t = text.trim();
    if (!t || busy) return;
    onSend(t);
    setDraft("");
    inputRef.current?.focus();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    send(draft);
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send(draft);
    }
  };

  // Answers (preview buttons, question chips) are only live after the last thing the user said.
  const lastUser = items.reduce((acc, it, i) => (it.kind === "user" ? i : acc), -1);
  const lastPreview = items.reduce((acc, it, i) => (it.kind === "tool" && it.name === "preview_order" && it.ok ? i : acc), -1);

  const renderTool = ({ item: it, index: i }: { item: ToolItem; index: number }) => (
    <div key={i} className="msg tool-row">
      <ToolCall item={it} />
      {it.name === "preview_order" && it.ok && it.data && (
        <PreviewCard data={it.data} active={!busy && i === lastPreview && i > lastUser && i >= staleBefore} onAnswer={send} />
      )}
    </div>
  );

  return (
    <section className="chat" aria-label="Chat with Genie">
      <div className="messages" role="log" aria-live="polite">
        {items.length === 0 && (
          <div className="hero">
            <div className="hero-badge">
              <Sparkle size={14} /> {now.greeting}
            </div>
            <h1>
              What's for <span className="grad-text">{now.meal}</span>?
            </h1>
            <p className="hero-sub">Genie searches, fills your cart and shows you the bill. Nothing is ordered until you say yes.</p>
            {top && top.dishes[0] && (
              <button className="usual-card" onClick={() => send(`Order my usual from ${top.name}.`)} disabled={busy}>
                <span className="usual-icon">
                  <Repeat size={18} />
                </span>
                <span className="usual-text">
                  <span className="eyebrow">Your usual</span>
                  <strong>
                    {top.dishes
                      .slice(0, 2)
                      .map((d) => `${d.name} × ${d.usual_quantity}`)
                      .join(", ")}
                  </strong>
                  <span className="muted small">
                    from {top.name} · ordered {top.orders} time{top.orders === 1 ? "" : "s"}
                  </span>
                </span>
                <span className="usual-cta">Order again</span>
              </button>
            )}
            <div className="suggest-grid">
              {[...now.ideas, HINGLISH].map((s) => (
                <button key={s.text} className="suggest" onClick={() => send(s.text)} disabled={busy}>
                  <span className="suggest-emoji" aria-hidden>
                    {s.emoji}
                  </span>
                  <span>{s.text}</span>
                </button>
              ))}
            </div>
            <div className="trust">
              <span>
                <Shield size={15} /> Allergy-safe search
              </span>
              <span>
                <Check size={15} /> Orders only after your yes
              </span>
              <span>
                <Sparkle size={15} /> Hinglish welcome
              </span>
              {voice.supported && (
                <span>
                  <Mic size={15} /> Tap the mic to talk
                </span>
              )}
            </div>
          </div>
        )}
        {toBlocks(items).map((block, bi, blocks) => {
          if (block.kind === "tools") {
            const live = busy && bi === blocks.length - 1;
            return <ToolGroup key={`g${block.tools[0]!.index}`} tools={block.tools} live={live} renderTool={renderTool} />;
          }
          const { item: it, index: i } = block;
          switch (it.kind) {
            case "user":
              return (
                <div key={i} className="msg user">
                  <div className="bubble">{it.text}</div>
                </div>
              );
            case "assistant":
              return (
                <div key={i} className="msg assistant">
                  <Avatar />
                  <div className="msg-body">
                    <div className="bubble">
                      <RichText text={it.text} />
                    </div>
                    {it.usage && (
                      <div className="usage" title={`${it.usage.input_tokens} in · ${it.usage.output_tokens} out · ${it.usage.cache_read_tokens} cached`}>
                        {it.usage.model} · {it.usage.model_calls} model call{it.usage.model_calls === 1 ? "" : "s"} · {it.usage.tool_calls} tool
                        {it.usage.tool_calls === 1 ? "" : "s"}
                        {it.usage.blocked_calls ? ` · ${it.usage.blocked_calls} blocked` : ""} · {(it.usage.latency_ms / 1000).toFixed(1)}s · $
                        {it.usage.cost_usd.toFixed(4)}
                      </div>
                    )}
                  </div>
                </div>
              );
            case "status":
              return (
                <div key={i} className="msg status">
                  <span className={`status-pill s-${it.status.toLowerCase()}`}>
                    <Scooter size={15} /> {it.text}
                  </span>
                </div>
              );
            case "clarify":
              return (
                <div key={i} className="msg assistant">
                  <Avatar />
                  <div className="msg-body">
                    <div className="bubble clarify">
                      <p>{it.question}</p>
                      <div className="chips">
                        {it.options.map((o) => (
                          <button key={o} className="chip" disabled={busy || i < lastUser} onClick={() => send(o)}>
                            {o}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              );
            default:
              return null;
          }
        })}
        {busy && items[items.length - 1]?.kind !== "assistant" && (
          <div className="msg assistant">
            <Avatar />
            <div className="typing" aria-label="Genie is thinking">
              <span />
              <span />
              <span />
            </div>
          </div>
        )}
        {error && (
          <div className="error-card" role="alert">
            <span className="error-icon">
              <Alert size={18} />
            </span>
            <div className="error-text-block">
              <strong>Genie couldn't reply</strong>
              <span>{error}</span>
            </div>
            {onRetry && !busy && (
              <button className="btn small" onClick={onRetry}>
                <Retry size={15} /> Try again
              </button>
            )}
          </div>
        )}
        <div ref={endRef} />
      </div>
      <form className="composer" onSubmit={submit}>
        <div className="composer-box">
          {voice.supported && (
            <button
              type="button"
              className={`mic-btn ${voice.listening ? "on" : ""}`}
              onClick={voice.listening ? voice.stop : voice.start}
              disabled={busy}
              aria-label={voice.listening ? "Stop listening" : "Speak your order"}
              title={voice.listening ? "Listening… tap to stop" : "Speak your order"}
            >
              <Mic size={18} />
            </button>
          )}
          <textarea
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKey}
            placeholder={voice.listening ? "Listening…" : "What would you like to eat?"}
            rows={1}
            maxLength={2000}
            aria-label="Message"
          />
          {busy ? (
            <button type="button" className="send-btn stop" onClick={onStop} aria-label="Stop">
              <Stop size={18} />
            </button>
          ) : (
            <button type="submit" className="send-btn" disabled={!draft.trim()} aria-label="Send">
              <Send size={19} />
            </button>
          )}
        </div>
        <div className="composer-hint">{voice.error ?? "Enter to send · Shift + Enter for a new line · Hinglish works too"}</div>
      </form>
    </section>
  );
}
