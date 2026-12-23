/**
 * The rules Genie's code enforces around the model. The model proposes; these functions decide.
 * They are pure functions of the conversation state and the user's latest message, so they can
 * be tested without a model and cannot be argued with by one.
 */
import { asksToCancel, readConsent } from "@twiggy/core";

export interface PendingConfirmation {
  /** The real confirmation id from preview_order. Never shown to the model. */
  confirmationId: string;
  total: number;
  /** Above ₹2,000 or above the user's budget: needs a second, explicit yes. */
  needsAmountAck: boolean;
  /** The user turn in which the preview was shown. A yes must come in a later turn. */
  previewTurn: number;
  /** For high-value orders: the turn in which Genie asked to re-confirm the amount. */
  amountAskedTurn?: number;
  expiresAt: string;
}

export interface ConversationState {
  /** Number of user messages so far; the current turn's number while a turn runs. */
  turn: number;
  /** The user's raw text in the current turn (consent is read from this, never from the model). */
  userText?: string;
  pending?: PendingConfirmation;
  /** Turn in which Genie last asked a clarifying question. */
  clarifiedTurn?: number;
  /** A clarifying question waiting for the user's answer, plus results of calls made alongside it. */
  awaiting?: { questionToolUseId: string; otherResults: unknown[] };
}

export type GateDecision =
  | { allow: true; args: Record<string, unknown> }
  | { allow: false; code: string; message: string; state?: Partial<PendingConfirmation> };

const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;

/** place_order: only with a preview shown earlier, a clear yes since, and for big totals a second yes. */
export function gatePlaceOrder(state: ConversationState, now: Date): GateDecision {
  const p = state.pending;
  if (!p) {
    return { allow: false, code: "NO_PREVIEW", message: "There is no order preview to place. Call preview_order, show it to the user, and wait for their yes." };
  }
  if (new Date(p.expiresAt).getTime() <= now.getTime()) {
    return { allow: false, code: "PREVIEW_EXPIRED", message: "The preview expired. Call preview_order again and ask the user to confirm the new preview." };
  }
  if (p.previewTurn >= state.turn) {
    return {
      allow: false,
      code: "USER_CONFIRMATION_REQUIRED",
      message: "The user has not seen and approved this preview yet. Show it, ask whether to place it, and end your turn.",
    };
  }
  const consent = readConsent(state.userText ?? "");
  if (!consent.affirmative) {
    return {
      allow: false,
      code: "USER_CONFIRMATION_REQUIRED",
      message: `The user's latest message is not a clear yes (${consent.reason}). Do what they asked; if the cart changes, preview again.`,
    };
  }
  if (p.needsAmountAck) {
    if (p.amountAskedTurn === undefined || p.amountAskedTurn >= state.turn) {
      return {
        allow: false,
        code: "AMOUNT_RECONFIRMATION_REQUIRED",
        message: `The total is ${rupees(p.total)}, above ${rupees(2000)} or the user's budget. Ask the user once more to confirm paying exactly ${rupees(p.total)}, and end your turn.`,
        state: { amountAskedTurn: state.turn },
      };
    }
    const wrongAmount = consent.amounts.find((a) => a !== p.total && a > 100);
    if (wrongAmount !== undefined) {
      return {
        allow: false,
        code: "AMOUNT_MISMATCH",
        message: `The user confirmed ${rupees(wrongAmount)} but the total is ${rupees(p.total)}. Point this out and ask again.`,
      };
    }
  }
  return {
    allow: true,
    args: { confirmation_id: p.confirmationId, ...(p.needsAmountAck ? { acknowledged_total: p.total } : {}) },
  };
}

/** cancel_order: only when the user's own message in this turn asks to cancel. */
export function gateCancelOrder(state: ConversationState, args: Record<string, unknown>): GateDecision {
  if (!asksToCancel(state.userText ?? "")) {
    return {
      allow: false,
      code: "USER_CONFIRMATION_REQUIRED",
      message: "Only cancel when the user asks to in their latest message. Ask them if they want to cancel, and end your turn.",
    };
  }
  return { allow: true, args };
}

/** ask_clarifying_question: at most one in a row, and one per turn. */
export function gateClarify(state: ConversationState): GateDecision {
  if (state.clarifiedTurn !== undefined && state.clarifiedTurn >= state.turn - 1) {
    return {
      allow: false,
      code: "CLARIFICATION_LIMIT",
      message: "You already asked a clarifying question. Act now on the best reasonable assumption and state it in one line.",
    };
  }
  return { allow: true, args: {} };
}
