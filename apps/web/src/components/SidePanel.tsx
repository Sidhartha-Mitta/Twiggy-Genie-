import { useEffect, useState } from "react";
import { api, rupees, type Cart, type Order } from "../api";
import { Bag, Clock } from "./Icons";

const STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
const STEP_LABEL: Record<string, string> = {
  PLACED: "Placed",
  ACCEPTED: "Accepted",
  PREPARING: "Preparing",
  OUT_FOR_DELIVERY: "On the way",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
};

export function CartPanel({ cart }: { cart: Cart | null }) {
  const items = cart?.items ?? [];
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
          <ul className="lines">
            {items.map((i) => (
              <li key={i.dish_id}>
                <span>
                  {i.name} <span className="muted">× {i.quantity}</span>
                </span>
                <span>{rupees(i.line_total ?? (i.unit_price ?? i.price ?? 0) * i.quantity)}</span>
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
          {cart?.issues?.map((x, k) => (
            <div key={k} className="error-text small">
              {typeof x === "string" ? x : x.message}
            </div>
          ))}
        </>
      )}
    </div>
  );
}

/** Live order status. Polls while the order is moving (SSE comes later). */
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
    }, 5000);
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
