import { useEffect, useState } from "react";
import { api, ApiError, rupees, type Cart, type HostGroup, type Order } from "../api";
import { Bag, Check, Clock, Copy, Minus, Plus, Users } from "./Icons";

const STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
const STEP_LABEL: Record<string, string> = {
  PLACED: "Placed",
  ACCEPTED: "Accepted",
  PREPARING: "Preparing",
  OUT_FOR_DELIVERY: "On the way",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
};

interface CartProps {
  cart: Cart | null;
  /** Genie is replying; edits wait so the cart doesn't change under it. */
  busy: boolean;
  /** Called with the cart after the user changed it here. */
  onEdited: (cart: Cart) => void;
  /** Ask Genie to preview the cart for ordering. */
  onCheckout: () => void;
}

export function CartPanel({ cart, busy, onEdited, onCheckout }: CartProps) {
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const items = cart?.items ?? [];

  const run = async (key: string, op: () => Promise<Cart>) => {
    setPending(key);
    setError(null);
    try {
      onEdited(await op());
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not update the cart.");
    } finally {
      setPending(null);
    }
  };
  const locked = busy || pending !== null;

  return (
    <div className="panel">
      <div className="panel-head">
        <span className="panel-icon">
          <Bag size={17} />
        </span>
        <div className="panel-head-text">
          <div className="panel-title">Your cart</div>
          {cart?.restaurant && <div className="panel-sub">{cart.restaurant.name}</div>}
        </div>
        {items.length > 0 && <span className="count">{cart?.item_count ?? items.length}</span>}
      </div>
      {items.length === 0 ? (
        <div className="empty-cart">
          <span className="empty-cart-art" aria-hidden>
            🍽️
          </span>
          <p>Your cart is empty</p>
          <span>Ask Genie for something and it will appear here.</span>
        </div>
      ) : (
        <>
          <ul className="cart-lines">
            {items.map((i) => (
              <li key={i.dish_id} className={pending === i.dish_id ? "pending" : ""}>
                <div className="cart-line-main">
                  <span className="cart-line-name">
                    {i.name}
                    {/* The catalogue has different dishes with the same name; the unit price tells them apart. */}
                    {items.filter((x) => x.name === i.name).length > 1 && <span className="muted small"> · {rupees(i.unit_price ?? i.price ?? 0)} each</span>}
                  </span>
                  <span className="cart-line-price">{rupees(i.line_total ?? (i.unit_price ?? i.price ?? 0) * i.quantity)}</span>
                </div>
                {i.issues?.map((x, k) => (
                  <div key={k} className="error-text small">
                    {x}
                  </div>
                ))}
                <div className="cart-line-controls">
                  <div className="stepper" role="group" aria-label={`Quantity of ${i.name}`}>
                    <button
                      onClick={() => void run(i.dish_id, () => (i.quantity <= 1 ? api.removeItem(i.dish_id) : api.setQuantity(i.dish_id, i.quantity - 1)))}
                      disabled={locked}
                      aria-label={i.quantity <= 1 ? `Remove ${i.name}` : `One less ${i.name}`}
                    >
                      <Minus size={14} />
                    </button>
                    <span aria-live="polite">{i.quantity}</span>
                    <button onClick={() => void run(i.dish_id, () => api.setQuantity(i.dish_id, i.quantity + 1))} disabled={locked} aria-label={`One more ${i.name}`}>
                      <Plus size={14} />
                    </button>
                  </div>
                  <button className="link-btn" onClick={() => void run(i.dish_id, () => api.removeItem(i.dish_id))} disabled={locked}>
                    Remove
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <div className="total-row">
            <span>Total</span>
            <strong>{rupees(cart?.total)}</strong>
          </div>
          {cart?.eta_minutes != null && (
            <div className="meta">
              <span>
                <Clock size={14} /> ~{cart.eta_minutes} min
              </span>
              <span>Free delivery</span>
            </div>
          )}
          {cart?.amount_needs_reconfirmation && <div className="warn small">Above ₹2,000 or your budget: you'll confirm the amount twice.</div>}
          {cart?.issues
            ?.filter((x) => !items.some((i) => i.issues?.includes(typeof x === "string" ? x : x.message)))
            .map((x, k) => (
              <div key={k} className="error-text small">
                {typeof x === "string" ? x : x.message}
              </div>
            ))}
          {error && <div className="error-text small">{error}</div>}
          <div className="cart-actions">
            <button className="btn primary" onClick={onCheckout} disabled={locked || cart?.can_checkout === false}>
              Review & order
            </button>
            <button className="btn ghost small" onClick={() => void run("all", () => api.clearCart())} disabled={locked}>
              Empty cart
            </button>
          </div>
          <p className="cart-foot">Genie shows you the bill first. Nothing is ordered until you say yes.</p>
        </>
      )}
    </div>
  );
}

/** Live order status. The app pushes updates over SSE; a slow poll is only a safety net. */
export function OrderTracker({ order, onUpdate }: { order: Order | null; onUpdate: (o: Order) => void }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!order || order.status === "DELIVERED" || order.status === "CANCELLED") return;
    const id = setInterval(async () => {
      try {
        onUpdate(await api.order(order.order_id));
      } catch {
        /* keep the last known state */
      }
      tick((n) => n + 1);
    }, 30_000);
    return () => clearInterval(id);
  }, [order?.order_id, order?.status, onUpdate]);

  if (!order) return null;
  const cancelled = order.status === "CANCELLED";
  const current = STEPS.indexOf(order.status as (typeof STEPS)[number]);
  return (
    <div className="panel order-panel">
      <div className="panel-head">
        <span className={`live-dot ${cancelled || order.status === "DELIVERED" ? "off" : ""}`} aria-hidden />
        <div className="panel-head-text">
          <div className="panel-title">{cancelled ? "Order cancelled" : order.status === "DELIVERED" ? "Delivered" : "Order on its way"}</div>
          <div className="panel-sub">{order.restaurant.name}</div>
        </div>
      </div>
      {cancelled ? (
        <p className="error-text small">This order was cancelled.</p>
      ) : (
        <ol className="steps">
          {STEPS.map((s, i) => (
            <li key={s} className={i < current ? "done" : i === current ? "current" : ""}>
              {STEP_LABEL[s]}
            </li>
          ))}
        </ol>
      )}
      <div className="meta">
        <span>{rupees(order.total)}</span>
        {!cancelled && order.status !== "DELIVERED" && (
          <span>
            <Clock size={14} /> about {order.minutes_remaining} min to go
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * Group order (host side): share a link, watch friends add dishes, then pull them into the cart.
 * The server only lets friends add dishes that fit the host's diet and allergies.
 */
export function GroupPanel({ cart, busy, onMerged }: { cart: Cart | null; busy: boolean; onMerged: (cart: Cart, note: string) => void }) {
  const [group, setGroup] = useState<HostGroup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () =>
      api
        .activeGroup()
        .then((r) => alive && setGroup(r.group))
        .catch(() => {});
    void load();
    const id = setInterval(load, 5000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  const act = async (fn: () => Promise<void>) => {
    setWorking(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Something went wrong.");
    } finally {
      setWorking(false);
    }
  };

  const link = group ? `${window.location.origin}/g/${group.code}` : "";
  const copy = async () => {
    await navigator.clipboard?.writeText(link).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };
  const hasCart = (cart?.items.length ?? 0) > 0;

  return (
    <div className="panel group-panel">
      <div className="panel-head">
        <span className="panel-icon">
          <Users size={17} />
        </span>
        <div className="panel-head-text">
          <div className="panel-title">Order with friends</div>
          <div className="panel-sub">{group ? group.restaurant.name : "Share a link, everyone adds a dish"}</div>
        </div>
      </div>
      {!group ? (
        <>
          <p className="muted small">
            Friends open your link and pick from {cart?.restaurant?.name ?? "your restaurant"}'s menu, filtered to your diet and allergies. You review the bill before
            anything is ordered.
          </p>
          <button className="btn small wide-ish" onClick={() => void act(async () => setGroup((await api.createGroup()).group))} disabled={!hasCart || working}>
            <Users size={15} /> Start a group order
          </button>
          {!hasCart && <p className="hint">Add a dish to your cart first, so friends know the restaurant.</p>}
        </>
      ) : (
        <>
          <div className="share-row">
            <input readOnly value={link} aria-label="Group order link" onFocus={(e) => e.target.select()} />
            <button className="btn small" onClick={() => void copy()} aria-label="Copy link">
              {copied ? <Check size={15} /> : <Copy size={15} />}
            </button>
          </div>
          {group.items.length === 0 ? (
            <p className="muted small">Waiting for friends to add dishes…</p>
          ) : (
            <ul className="group-lines">
              {group.items.map((i) => (
                <li key={i.item_id}>
                  <span className="who">{i.participant_name}</span>
                  <span className="what">
                    {i.name} × {i.quantity}
                  </span>
                  <span className="price">{rupees(i.line_total)}</span>
                </li>
              ))}
            </ul>
          )}
          {error && <div className="error-text small">{error}</div>}
          <div className="cart-actions">
            <button
              className="btn primary small"
              disabled={busy || working || group.items.length === 0}
              onClick={() =>
                void act(async () => {
                  const r = await api.mergeGroup();
                  setGroup(null);
                  const added = r.added.map((a) => `${a.name} × ${a.quantity}`).join(", ");
                  const skipped = r.rejected.length ? ` Skipped: ${r.rejected.map((x) => `${x.name} (${x.reason})`).join("; ")}.` : "";
                  onMerged(r.cart, `Added your friends' picks to the cart: ${added}.${skipped}`);
                })
              }
            >
              Add {group.items.length} to my cart
            </button>
            <button className="btn ghost small" disabled={working} onClick={() => void act(async () => (await api.cancelGroup(), setGroup(null)))}>
              End
            </button>
          </div>
        </>
      )}
      {!group && error && <div className="error-text small">{error}</div>}
    </div>
  );
}
