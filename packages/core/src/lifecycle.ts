import { DomainError } from "./errors";

export const ORDER_STATUSES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

const FLOW: OrderStatus[] = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
const CANCELLABLE: ReadonlySet<OrderStatus> = new Set(["PLACED", "ACCEPTED"]);

export function nextStatus(s: OrderStatus): OrderStatus | null {
  const i = FLOW.indexOf(s);
  return i >= 0 && i < FLOW.length - 1 ? FLOW[i + 1]! : null;
}

export function isTerminal(s: OrderStatus): boolean {
  return s === "DELIVERED" || s === "CANCELLED";
}

/** Once the kitchen starts cooking, the order can no longer be cancelled. */
export function isCancellable(s: OrderStatus): boolean {
  return CANCELLABLE.has(s);
}

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  if (to === "CANCELLED") return isCancellable(from);
  return nextStatus(from) === to;
}

export function assertTransition(from: OrderStatus, to: OrderStatus): void {
  if (!canTransition(from, to)) {
    if (to === "CANCELLED") {
      throw new DomainError("ORDER_NOT_CANCELLABLE", `Orders can only be cancelled before the kitchen starts preparing (current status: ${from}).`);
    }
    throw new DomainError("INVALID_TRANSITION", `Cannot move an order from ${from} to ${to}.`);
  }
}

/**
 * How long the simulator keeps an order in each status, in real minutes.
 * Divided by SIM_SPEED so demos and tests can run the lifecycle in seconds.
 */
export function minutesInStatus(s: OrderStatus, order: { prepMinutes: number; travelMinutes: number }): number | null {
  switch (s) {
    // PLACED + ACCEPTED together form the cancellation window (3 real minutes at SIM_SPEED=1).
    case "PLACED":
      return 1;
    case "ACCEPTED":
      return 2;
    case "PREPARING":
      return order.prepMinutes;
    case "OUT_FOR_DELIVERY":
      return order.travelMinutes;
    default:
      return null;
  }
}

/** When the order should leave status `s`, given when it entered it. */
export function nextTransitionAt(
  s: OrderStatus,
  enteredAt: Date,
  order: { prepMinutes: number; travelMinutes: number },
  simSpeed = 1,
): Date | null {
  const m = minutesInStatus(s, order);
  if (m == null) return null;
  return new Date(enteredAt.getTime() + (m * 60_000) / Math.max(simSpeed, 0.0001));
}
