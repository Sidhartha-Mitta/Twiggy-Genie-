/**
 * Machine-readable error codes shared by the REST API, the MCP server and the agent.
 * Clients branch on `code`; `message` is for humans (and LLMs).
 */
export const ERROR_CODES = [
  "UNAUTHORIZED",
  "VALIDATION_ERROR",
  "RATE_LIMITED",
  "NOT_FOUND",
  "EMAIL_TAKEN",
  "INVALID_CREDENTIALS",
  "UNKNOWN_CITY",
  "OUT_OF_DELIVERY_AREA",
  "RESTAURANT_NOT_FOUND",
  "DISH_NOT_FOUND",
  "RESTAURANT_CLOSED",
  "DIET_CONFLICT",
  "ALLERGEN_CONFLICT",
  "QUANTITY_INVALID",
  "CART_RESTAURANT_MISMATCH",
  "CART_EMPTY",
  "CART_TOO_LARGE",
  "CONFIRMATION_NOT_FOUND",
  "CONFIRMATION_EXPIRED",
  "CONFIRMATION_USED",
  "CART_CHANGED",
  "AMOUNT_ACK_REQUIRED",
  "AMOUNT_ACK_MISMATCH",
  "ORDER_NOT_FOUND",
  "ORDER_NOT_CANCELLABLE",
  "INVALID_TRANSITION",
  "CONVERSATION_BUSY",
  "LLM_NOT_CONFIGURED",
  "LLM_ERROR",
  "GROUP_NOT_FOUND",
  "GROUP_CLOSED",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export class DomainError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "DomainError";
  }

  toJSON() {
    return { code: this.code, message: this.message, ...(this.details ? { details: this.details } : {}) };
  }
}

export function isDomainError(e: unknown): e is DomainError {
  return e instanceof DomainError;
}
