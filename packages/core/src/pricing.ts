/**
 * Pricing policy: menu prices are tax-inclusive and delivery is free, so the order total
 * equals the item subtotal. This keeps "under ₹300" unambiguous for users and evals.
 */
export const HIGH_VALUE_THRESHOLD = 2000;
export const MAX_QTY_PER_ITEM = 20;
export const MAX_DISTINCT_ITEMS = 15;

export interface PricedLine {
  dishId: string;
  name: string;
  unitPrice: number;
  quantity: number;
}

export interface Totals {
  itemCount: number;
  subtotal: number;
  deliveryFee: number;
  total: number;
}

export function computeTotals(lines: readonly PricedLine[]): Totals {
  const subtotal = lines.reduce((s, l) => s + l.unitPrice * l.quantity, 0);
  const itemCount = lines.reduce((s, l) => s + l.quantity, 0);
  const deliveryFee = 0;
  return { itemCount, subtotal, deliveryFee, total: subtotal + deliveryFee };
}

export type AmountAckReason = "ABOVE_HIGH_VALUE_THRESHOLD" | "ABOVE_BUDGET";

/**
 * Orders above ₹2,000, or above the user's own budget, need the amount echoed back
 * on place_order: the agent has to ask again, and the server checks it did.
 */
export function amountAckReasons(total: number, budget: number | null): AmountAckReason[] {
  const reasons: AmountAckReason[] = [];
  if (total > HIGH_VALUE_THRESHOLD) reasons.push("ABOVE_HIGH_VALUE_THRESHOLD");
  if (budget != null && budget > 0 && total > budget) reasons.push("ABOVE_BUDGET");
  return reasons;
}
