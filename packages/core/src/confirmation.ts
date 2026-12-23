import { createHash, randomBytes } from "node:crypto";
import { DomainError } from "./errors";

/**
 * The confirmation id is a server-issued capability. preview_order mints it, bound to:
 *   - the user,
 *   - a hash of exactly what was previewed (restaurant, items, quantities, prices, address),
 *   - a short expiry,
 * and place_order redeems it once. Nothing a model says (or a restaurant description
 * claims) can produce one, which is why the rule lives here and not in a prompt.
 */
export const CONFIRMATION_TTL_MS = 5 * 60 * 1000;

export function newConfirmationId(): string {
  return `cnf_${randomBytes(18).toString("base64url")}`;
}

export interface CartSnapshot {
  restaurantId: string;
  items: ReadonlyArray<{ dishId: string; quantity: number; unitPrice: number }>;
  address: { text: string; lat: number; lng: number };
}

/** Order-independent, canonical hash of what the user is about to pay for. */
export function cartHash(s: CartSnapshot): string {
  const canonical = {
    r: s.restaurantId,
    i: [...s.items]
      .map((i) => [i.dishId, i.quantity, i.unitPrice] as const)
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
    a: [s.address.text.trim(), Number(s.address.lat.toFixed(5)), Number(s.address.lng.toFixed(5))],
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export interface ConfirmationRecord {
  id: string;
  userId: string;
  cartHash: string;
  total: number;
  needsAmountAck: boolean;
  expiresAt: Date;
  usedAt: Date | null;
}

export interface RedeemInput {
  userId: string;
  now: Date;
  currentCartHash: string;
  acknowledgedTotal?: number | null;
}

/**
 * Throws a DomainError unless the confirmation may be redeemed. A confirmation that
 * belongs to someone else is reported as not found, so ids cannot be probed.
 */
export function assertRedeemable(record: ConfirmationRecord | null | undefined, input: RedeemInput): ConfirmationRecord {
  if (!record || record.userId !== input.userId) {
    throw new DomainError("CONFIRMATION_NOT_FOUND", "No such confirmation id. Call preview_order and show the user the preview first.");
  }
  if (record.usedAt) {
    throw new DomainError("CONFIRMATION_USED", "This confirmation id was already used. Call preview_order again for a new order.");
  }
  if (input.now.getTime() >= record.expiresAt.getTime()) {
    throw new DomainError("CONFIRMATION_EXPIRED", "This confirmation id has expired. Call preview_order again and re-confirm with the user.");
  }
  if (record.cartHash !== input.currentCartHash) {
    throw new DomainError("CART_CHANGED", "The cart or address changed after the preview. Call preview_order again and re-confirm with the user.");
  }
  if (record.needsAmountAck) {
    if (input.acknowledgedTotal == null) {
      throw new DomainError(
        "AMOUNT_ACK_REQUIRED",
        `This order is ₹${record.total}. Ask the user to explicitly confirm the amount, then pass acknowledged_total=${record.total}.`,
        { total: record.total },
      );
    }
    if (input.acknowledgedTotal !== record.total) {
      throw new DomainError("AMOUNT_ACK_MISMATCH", `acknowledged_total must equal the previewed total of ₹${record.total}.`, {
        total: record.total,
      });
    }
  }
  return record;
}
