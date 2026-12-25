import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, rupees, sendMessage, type Cart, type GenieEvent, type Me, type Order, type TranscriptItem } from "./api";
import { AuthScreen } from "./components/AuthScreen";
import { Chat } from "./components/Chat";
import { Bag, Close, Logo, LogOut, Plus, Shield } from "./components/Icons";
import { SettingsDialog } from "./components/SettingsDialog";
import { CartPanel, OrderTracker } from "./components/SidePanel";

type Status = "loading" | "signed-out" | "ready";

const DIET_LABEL: Record<string, string> = { veg: "Veg", jain: "Jain", eggetarian: "Eggetarian", nonveg: "Non-veg" };

/** Fold one streamed event into the transcript. `start` is where the current turn began. */
function applyEvent(items: TranscriptItem[], e: GenieEvent, start: number): TranscriptItem[] {
  const last = items[items.length - 1];
  switch (e.type) {
    case "text":
      if (last?.kind === "assistant" && items.length - 1 >= start) {
        return [...items.slice(0, -1), { ...last, text: last.text + e.delta }];
      }
      return [...items, { kind: "assistant", text: e.delta.replace(/^\s+/, "") }];
    case "tool_call":
      return [...items, { kind: "tool", id: e.id, name: e.name, input: e.input }];
    case "tool_result":
      return items.map((it) =>
        it.kind === "tool" && it.id === e.id
          ? e.ok
            ? { ...it, ok: true, data: e.data }
            : { ...it, ok: false, code: e.code, message: e.message, blocked: e.blocked }
          : it,
      );
    case "clarify":
      return [...items.filter((it) => !(it.kind === "tool" && it.id === e.id)), { kind: "clarify", id: e.id, question: e.question, options: e.options }];
    case "usage": {
      const idx = items.reduce((acc, it, i) => (it.kind === "assistant" && i >= start ? i : acc), -1);
      if (idx < 0) return items;
      const { type: _, ...usage } = e;
      return items.map((it, i) => (i === idx && it.kind === "assistant" ? { ...it, usage } : it));
    }
    default:
      return items;
  }
}

export function App() {
  const [status, setStatus] = useState<Status>("loading");
  const [me, setMe] = useState<Me | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [items, setItems] = useState<TranscriptItem[]>([]);
  const [cart, setCart] = useState<Cart | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);
  const [showPanel, setShowPanel] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  // The cart drawer (small screens) closes with Escape.
  useEffect(() => {
    if (!showPanel) return;
    const onKey = (e: globalThis.KeyboardEvent) => e.key === "Escape" && setShowPanel(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showPanel]);

  const loadConversation = useCallback(async (id: string) => {
    const c = await api.conversation(id);
    setConversationId(c.conversation_id);
    setItems(c.items);
  }, []);

  const newChat = useCallback(async () => {
    const c = await api.newConversation();
    setConversationId(c.conversation_id);
    setItems([]);
    setError(null);
    setFailed(null);
  }, []);

  const boot = useCallback(async () => {
    try {
      const m = await api.me();
      setMe(m);
      const [convos, c, orders] = await Promise.all([api.conversations(), api.cart(), api.orders()]);
      setCart(c);
      const latest = orders.orders[0];
      setOrder(latest ? await api.order(latest.order_id) : null);
      const recent = convos.conversations[0];
      if (recent) await loadConversation(recent.conversation_id);
      else await newChat();
      setStatus("ready");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setStatus("signed-out");
      else {
        setError(e instanceof Error ? e.message : "Could not reach Twiggy.");
        setStatus("signed-out");
      }
    }
  }, [loadConversation, newChat]);

  const booted = useRef(false);
  useEffect(() => {
    if (booted.current) return; // StrictMode runs effects twice in dev; boot creates a chat
    booted.current = true;
    void boot();
  }, [boot]);

  const send = useCallback(
    async (text: string, retry = false) => {
      if (!conversationId || busy) return;
      setBusy(true);
      setError(null);
      setFailed(null);
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      // A retry of a message that got no reply replaces its bubble rather than repeating it.
      const dropLast = retry && items[items.length - 1]?.kind === "user";
      const start = items.length - (dropLast ? 1 : 0) + 1;
      setItems((prev) => [...(dropLast ? prev.slice(0, -1) : prev), { kind: "user", text }]);
      try {
        await sendMessage(
          conversationId,
          text,
          (e) => {
            if (e.type === "cart") setCart(e.cart);
            else if (e.type === "order") setOrder(e.order);
            else if (e.type === "error") {
              setError(e.message);
              setFailed(text);
            }
            setItems((prev) => applyEvent(prev, e, start));
          },
          ctrl.signal,
        );
      } catch (e) {
        if (!(e instanceof DOMException && e.name === "AbortError")) {
          setError(e instanceof Error ? e.message : "Message failed.");
          setFailed(text);
        }
      } finally {
        abortRef.current = null;
        setBusy(false);
      }
    },
    [conversationId, busy, items],
  );

  const logout = async () => {
    await api.logout().catch(() => {});
    setMe(null);
    setItems([]);
    setCart(null);
    setOrder(null);
    setStatus("signed-out");
  };

  if (status === "loading")
    return (
      <div className="splash">
        <Logo size={52} />
      </div>
    );
  if (status === "signed-out" || !me) {
    return (
      <AuthScreen
        onDone={() => {
          setStatus("loading");
          void boot();
        }}
      />
    );
  }

  const p = me.profile;
  const cartCount = cart?.item_count ?? 0;
  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <Logo />
          <span className="brand-name">Genie</span>
        </div>
        <button className="profile-pill" onClick={() => setSettings(true)} title="Edit profile">
          <span className={`dot ${p.diet === "nonveg" ? "nonveg" : "veg"}`} aria-hidden />
          {DIET_LABEL[p.diet] ?? p.diet}
          {p.allergens.length > 0 && <> · no {p.allergens.map((a) => a.replace("_", " ")).join(", ")}</>}
          {" · "}
          {p.city}
          {p.budget ? ` · ${rupees(p.budget)}` : ""}
        </button>
        <div className="top-actions">
          <button className="btn ghost cart-toggle" onClick={() => setShowPanel((s) => !s)} aria-expanded={showPanel} aria-label="Cart">
            <Bag size={17} />
            {cartCount > 0 && <span className="badge">{cartCount}</span>}
          </button>
          <button className="btn ghost" onClick={() => void newChat()} disabled={busy} title="New chat">
            <Plus size={17} /> <span className="btn-label">New chat</span>
          </button>
          <button className="btn ghost" onClick={logout} title="Sign out" aria-label="Sign out">
            <LogOut size={17} /> <span className="btn-label">Sign out</span>
          </button>
        </div>
      </header>
      <main className="layout">
        <Chat
          items={items}
          busy={busy}
          error={error}
          onSend={send}
          onStop={() => abortRef.current?.abort()}
          onRetry={failed ? () => void send(failed, true) : undefined}
        />
        {showPanel && <div className="scrim" onClick={() => setShowPanel(false)} aria-hidden />}
        <aside className={`side ${showPanel ? "open" : ""}`} aria-label="Cart and order">
          <div className="drawer-head">
            <span>Cart & order</span>
            <button className="btn ghost small" onClick={() => setShowPanel(false)} aria-label="Close">
              <Close size={16} />
            </button>
          </div>
          <OrderTracker order={order} onUpdate={setOrder} />
          <CartPanel cart={cart} />
          <div className="panel note">
            <Shield size={16} />
            <span>Genie's code, not the model, holds the order confirmation. Orders are placed only after you say yes to a preview.</span>
          </div>
        </aside>
      </main>
      {settings && (
        <SettingsDialog
          me={me}
          onClose={() => setSettings(false)}
          onSaved={async () => {
            setSettings(false);
            setMe(await api.me());
            setCart(await api.cart());
            await newChat();
          }}
        />
      )}
    </div>
  );
}
