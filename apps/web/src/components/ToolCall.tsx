import { useState } from "react";
import { rupees, type Json, type TranscriptItem } from "../api";
import { Check, Chevron, Clock, Close, Pin, Shield } from "./Icons";

type ToolItem = Extract<TranscriptItem, { kind: "tool" }>;

const LABELS: Record<string, string> = {
  search_restaurants: "Searched restaurants",
  get_menu: "Opened menu",
  add_to_cart: "Added to cart",
  update_cart_item: "Updated cart",
  view_cart: "Checked cart",
  clear_cart: "Cleared cart",
  preview_order: "Previewed order",
  place_order: "Placed order",
  track_order: "Tracked order",
  cancel_order: "Cancelled order",
  list_my_orders: "Looked up past orders",
  get_my_profile: "Read your profile",
  ask_clarifying_question: "Clarifying question",
};

function argSummary(name: string, input: Json): string {
  const parts: string[] = [];
  if (typeof input.query === "string") parts.push(`“${input.query}”`);
  if (typeof input.cuisine === "string") parts.push(input.cuisine);
  if (input.veg_only) parts.push("veg");
  if (typeof input.max_price === "number") parts.push(`≤ ${rupees(input.max_price)}`);
  if (typeof input.max_eta_minutes === "number") parts.push(`≤ ${input.max_eta_minutes} min`);
  if (typeof input.min_rating === "number") parts.push(`★ ${input.min_rating}+`);
  if (typeof input.min_spice === "number") parts.push(`spice ${input.min_spice}+`);
  if (typeof input.restaurant_id === "string") parts.push(input.restaurant_id);
  if (typeof input.dish_id === "string") parts.push(`${input.dish_id}${typeof input.quantity === "number" ? ` × ${input.quantity}` : ""}`);
  if (name === "place_order" && input.confirmation_id) parts.push("(model-supplied id ignored)");
  return parts.join(" · ");
}

function resultSummary(t: ToolItem): string {
  const d = t.data ?? {};
  switch (t.name) {
    case "search_restaurants": {
      const n = Number(d.total_matches ?? 0);
      const ex = (d.excluded_for_your_safety as { count?: number } | undefined)?.count ?? 0;
      return `${n} match${n === 1 ? "" : "es"}${ex ? ` · ${ex} dishes hidden for your safety` : ""}`;
    }
    case "get_menu": {
      const c = d.counts as { total?: number; available_to_you?: number } | undefined;
      return c ? `${c.available_to_you}/${c.total} dishes available to you` : "";
    }
    case "add_to_cart":
    case "update_cart_item":
    case "view_cart":
    case "clear_cart":
      return `${d.item_count ?? 0} items · ${rupees(d.total as number)}`;
    case "preview_order":
      return `${rupees(d.total as number)} · ${d.eta_minutes} min`;
    case "place_order":
    case "track_order":
    case "cancel_order":
      return String(d.status ?? "");
    default:
      return "";
  }
}

export function ToolCall({ item }: { item: ToolItem }) {
  const [open, setOpen] = useState(false);
  const state = item.ok === undefined ? "running" : item.ok ? "ok" : item.blocked ? "blocked" : "error";
  const summary = argSummary(item.name, item.input);
  return (
    <div className={`tool tool-${state}`}>
      <button className="tool-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="tool-icon" aria-hidden>
          {state === "running" ? (
            <span className="spinner" />
          ) : state === "ok" ? (
            <Check size={13} />
          ) : state === "blocked" ? (
            <Shield size={13} />
          ) : (
            <Close size={13} />
          )}
        </span>
        <span className="tool-name">{LABELS[item.name] ?? item.name}</span>
        {summary && <span className="tool-args">{summary}</span>}
        <span className="tool-result">
          {state === "ok" && resultSummary(item)}
          {state === "blocked" && "Blocked by Genie"}
          {state === "error" && item.code}
        </span>
        <span className={`tool-chevron ${open ? "open" : ""}`} aria-hidden>
          <Chevron size={14} />
        </span>
      </button>
      {!item.ok && item.message && item.ok !== undefined && <div className="tool-msg">{item.message}</div>}
      {open && (
        <div className="tool-detail">
          <div className="tool-detail-label">
            <code>{item.name}</code> input
          </div>
          <pre>{JSON.stringify(item.input, null, 2)}</pre>
          {item.data && (
            <>
              <div className="tool-detail-label">result</div>
              <pre>{JSON.stringify(item.data, null, 2).slice(0, 4000)}</pre>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** The order preview, with buttons that send the user's answer. Genie's code does the rest. */
export function PreviewCard({ data, active, onAnswer }: { data: Json; active: boolean; onAnswer: (text: string) => void }) {
  const items = (data.items as Array<{ name: string; quantity: number; line_total: number }>) ?? [];
  const restaurant = data.restaurant as { name: string } | undefined;
  const ack = Boolean(data.requires_amount_ack);
  return (
    <div className={`card preview ${active ? "" : "inactive"}`}>
      <div className="card-head">
        <div>
          <div className="eyebrow">Order preview</div>
          <div className="card-title">{restaurant?.name}</div>
        </div>
        <span className="pill-tag">Not placed yet</span>
      </div>
      <ul className="lines">
        {items.map((i, k) => (
          <li key={k}>
            <span>
              {i.name} × {i.quantity}
            </span>
            <span>{rupees(i.line_total)}</span>
          </li>
        ))}
      </ul>
      <div className="total-row">
        <span>Total</span>
        <strong>{rupees(data.total as number)}</strong>
      </div>
      <div className="meta">
        <span>
          <Clock size={14} /> ~{String(data.eta_minutes)} min
        </span>
        <span>
          <Pin size={14} /> {String(data.delivery_address)}
        </span>
      </div>
      {ack && (
        <div className="warn small">
          Above ₹2,000 or your budget: Genie will ask you to confirm {rupees(data.total as number)} a second time.
        </div>
      )}
      {active && (
        <div className="card-actions">
          <button className="btn primary" onClick={() => onAnswer("Yes, place it")}>
            <Check size={16} /> Place order
          </button>
          <button className="btn" onClick={() => onAnswer("Not yet, I want to change something")}>
            Change something
          </button>
        </div>
      )}
    </div>
  );
}
