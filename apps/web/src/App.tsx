import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, rupees, sendMessage, type Cart, type GenieEvent, type Me, type Order, type TranscriptItem, type UsualOrder } from "./api";
import { AuthScreen } from "./components/AuthScreen";
import { Chat } from "./components/Chat";
import { Bag, Close, Logo, LogOut, Plus, Shield, Speaker, SpeakerOff } from "./components/Icons";
import { SettingsDialog } from "./components/SettingsDialog";
import { CartPanel, GroupPanel, OrderTracker } from "./components/SidePanel";
import { canSpeak, speak, stopSpeaking } from "./voice";

type Status = "loading" | "signed-out" | "ready";

const DIET_LABEL: Record<string, string> = { veg: "Veg", jain: "Jain", eggetarian: "Eggetarian", nonveg: "Non-veg" };

/** One line for a live order update in the chat. */
function statusLine(o: Order): string {
  const r = o.restaurant.name;
  switch (o.status) {
    case "ACCEPTED":
      return `${r} accepted your order`;
    case "PREPARING":
      return `${r} is preparing your food`;
    case "OUT_FOR_DELIVERY":
      return `Your order is on the way · about ${o.minutes_remaining} min`;
    case "DELIVERED":
      return `Delivered! Enjoy your meal from ${r}`;
    case "CANCELLED":
      return `Your order from ${r} was cancelled`;
    default:
      return `Order placed with ${r}`;
  }
}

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
  // Previews before this transcript index are stale: the user edited the cart after them.
  const [staleBefore, setStaleBefore] = useState(-1);
  const [askNewChat, setAskNewChat] = useState(false);
  const [usual, setUsual] = useState<UsualOrder[]>([]);
  const [voiceOut, setVoiceOut] = useState(() => localStorage.getItem("genie-voice-out") === "1");
  const voiceOutRef = useRef(voiceOut);
  voiceOutRef.current = voiceOut;
  const busyRef = useRef(false);
  /** Live updates that arrive mid-reply wait here, so they don't split Genie's streaming text. */
  const queued = useRef<TranscriptItem[]>([]);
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
    void api
      .usual()
      .then((u) => setUsual(u.usual))
      .catch(() => {});
    const c = await api.newConversation();
    setConversationId(c.conversation_id);
    setItems([]);
    setError(null);
    setFailed(null);
    setStaleBefore(-1);
  }, []);

  /** A new chat starts with an empty cart unless the user chooses to keep it. */
  const requestNewChat = useCallback(() => {
    if (cart && cart.items.length > 0) setAskNewChat(true);
    else void newChat();
  }, [cart, newChat]);

  const boot = useCallback(async () => {
    try {
      const m = await api.me();
      setMe(m);
      const [convos, c, orders, u] = await Promise.all([api.conversations(), api.cart(), api.orders(), api.usual().catch(() => ({ usual: [] }))]);
      setCart(c);
      setUsual(u.usual);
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

  // Live order tracking: the server pushes status changes; they update the tracker and appear in the chat.
  useEffect(() => {
    if (status !== "ready") return;
    const es = new EventSource("/api/orders/events");
    es.addEventListener("order", (ev) => {
      const d = JSON.parse((ev as MessageEvent).data) as { order_id: string; status: string };
      void api
        .order(d.order_id)
        .then((o) => {
          setOrder(o);
          if (d.status === "PLACED") return; // Genie already said so
          const line = statusLine({ ...o, status: d.status });
          const item: TranscriptItem = { kind: "status", status: d.status, text: line };
          if (busyRef.current) queued.current.push(item);
          else setItems((prev) => [...prev, item]);
          if (voiceOutRef.current) speak(line);
        })
        .catch(() => {});
    });
    return () => es.close();
  }, [status]);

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
      busyRef.current = true;
      stopSpeaking();
      setError(null);
      setFailed(null);
      let reply = "";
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
            if (e.type === "text") reply += e.delta;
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
        busyRef.current = false;
        setBusy(false);
        if (queued.current.length) {
          const q = queued.current;
          queued.current = [];
          setItems((prev) => [...prev, ...q]);
        }
        if (voiceOutRef.current && reply.trim()) speak(reply);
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
          {canSpeak() && (
            <button
              className={`btn ghost ${voiceOut ? "on" : ""}`}
              onClick={() => {
                const next = !voiceOut;
                setVoiceOut(next);
                localStorage.setItem("genie-voice-out", next ? "1" : "0");
                if (!next) stopSpeaking();
              }}
              aria-pressed={voiceOut}
              title={voiceOut ? "Genie reads replies aloud (on)" : "Read replies aloud"}
            >
              {voiceOut ? <Speaker size={17} /> : <SpeakerOff size={17} />} <span className="btn-label">Voice</span>
            </button>
          )}
          <button className="btn ghost cart-toggle" onClick={() => setShowPanel((s) => !s)} aria-expanded={showPanel} aria-label="Cart">
            <Bag size={17} />
            {cartCount > 0 && <span className="badge">{cartCount}</span>}
          </button>
          <button className="btn ghost" onClick={requestNewChat} disabled={busy} title="New chat">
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
          staleBefore={staleBefore}
          usual={usual}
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
          <CartPanel
            cart={cart}
            busy={busy}
            onEdited={(c) => {
              setCart(c);
              setStaleBefore(items.length);
            }}
            onCheckout={() => {
              setShowPanel(false);
              void send("Please review my cart and show me the order preview.");
            }}
          />
          <GroupPanel
            cart={cart}
            busy={busy}
            onMerged={(c, note) => {
              setCart(c);
              setStaleBefore(items.length);
              setItems((prev) => [...prev, { kind: "status", status: "group", text: note }]);
            }}
          />
          <div className="panel note">
            <Shield size={16} />
            <span>Genie's code, not the model, holds the order confirmation. Orders are placed only after you say yes to a preview.</span>
          </div>
        </aside>
      </main>
      {askNewChat && cart && (
        <NewChatDialog
          count={cart.item_count}
          restaurant={cart.restaurant?.name}
          onClose={() => setAskNewChat(false)}
          onChoose={async (empty) => {
            setAskNewChat(false);
            if (empty) setCart(await api.clearCart());
            await newChat();
          }}
        />
      )}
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

function NewChatDialog({
  count,
  restaurant,
  onClose,
  onChoose,
}: {
  count: number;
  restaurant?: string;
  onClose: () => void;
  onChoose: (emptyCart: boolean) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog ref={ref} className="dialog narrow" onClose={onClose} aria-labelledby="newchat-title">
      <h2 id="newchat-title">Start a new chat?</h2>
      <p className="muted">
        Your cart still has {count} item{count === 1 ? "" : "s"}
        {restaurant ? ` from ${restaurant}` : ""}. A new chat usually means a new order.
      </p>
      <div className="dialog-actions">
        <button className="btn primary" onClick={() => onChoose(true)}>
          Empty cart and start
        </button>
        <button className="btn" onClick={() => onChoose(false)}>
          Keep cart
        </button>
        <button className="btn ghost" onClick={() => ref.current?.close()}>
          Cancel
        </button>
      </div>
    </dialog>
  );
}
