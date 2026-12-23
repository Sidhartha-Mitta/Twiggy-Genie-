import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { TranscriptItem } from "../api";
import { RichText } from "./RichText";
import { PreviewCard, ToolCall } from "./ToolCall";

const SUGGESTIONS = [
  "Something spicy under ₹300, in 30 minutes",
  "Paneer biryani for two",
  "I'm hungry",
  "Kuch halka sa khana hai, 200 ke andar",
];

interface Props {
  items: TranscriptItem[];
  busy: boolean;
  error: string | null;
  onSend: (text: string) => void;
  onStop: () => void;
}

export function Chat({ items, busy, error, onSend, onStop }: Props) {
  const [draft, setDraft] = useState("");
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [items, busy]);

  const send = (text: string) => {
    const t = text.trim();
    if (!t || busy) return;
    onSend(t);
    setDraft("");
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

  return (
    <section className="chat" aria-label="Chat with Genie">
      <div className="messages" role="log" aria-live="polite">
        {items.length === 0 && (
          <div className="empty">
            <h1>What are you craving?</h1>
            <p className="muted">
              Genie searches, fills your cart and shows you the bill. Nothing is ordered until you say yes.
            </p>
            <div className="chips">
              {SUGGESTIONS.map((s) => (
                <button key={s} className="chip" onClick={() => send(s)} disabled={busy}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {items.map((it, i) => {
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
              );
            case "clarify":
              return (
                <div key={i} className="msg assistant">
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
              );
            case "tool":
              return (
                <div key={i} className="msg tool-row">
                  <ToolCall item={it} />
                  {it.name === "preview_order" && it.ok && it.data && (
                    <PreviewCard data={it.data} active={!busy && i === lastPreview && i > lastUser} onAnswer={send} />
                  )}
                </div>
              );
          }
        })}
        {busy && items[items.length - 1]?.kind !== "assistant" && (
          <div className="msg assistant">
            <div className="typing" aria-label="Genie is thinking">
              <span />
              <span />
              <span />
            </div>
          </div>
        )}
        {error && <div className="error-banner">{error}</div>}
        <div ref={endRef} />
      </div>
      <form className="composer" onSubmit={submit}>
        <textarea
          ref={inputRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKey}
          placeholder="Ask Genie for food… (Hinglish works too)"
          rows={1}
          maxLength={2000}
          aria-label="Message"
        />
        {busy ? (
          <button type="button" className="btn" onClick={onStop}>
            Stop
          </button>
        ) : (
          <button type="submit" className="btn primary" disabled={!draft.trim()}>
            Send
          </button>
        )}
      </form>
    </section>
  );
}
