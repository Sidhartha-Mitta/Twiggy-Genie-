import type { ErrorRequestHandler } from "express";
import { ZodError } from "zod";
import { isDomainError, type ErrorCode } from "@twiggy/core";

const STATUS: Partial<Record<ErrorCode, number>> = {
  UNAUTHORIZED: 401,
  INVALID_CREDENTIALS: 401,
  VALIDATION_ERROR: 400,
  QUANTITY_INVALID: 400,
  UNKNOWN_CITY: 400,
  RATE_LIMITED: 429,
  NOT_FOUND: 404,
  RESTAURANT_NOT_FOUND: 404,
  DISH_NOT_FOUND: 404,
  ORDER_NOT_FOUND: 404,
  CONFIRMATION_NOT_FOUND: 404,
  EMAIL_TAKEN: 409,
  RESTAURANT_CLOSED: 409,
  OUT_OF_DELIVERY_AREA: 409,
  CART_RESTAURANT_MISMATCH: 409,
  CART_EMPTY: 409,
  CART_TOO_LARGE: 409,
  CART_CHANGED: 409,
  CONFIRMATION_USED: 409,
  AMOUNT_ACK_REQUIRED: 409,
  AMOUNT_ACK_MISMATCH: 409,
  ORDER_NOT_CANCELLABLE: 409,
  INVALID_TRANSITION: 409,
  CONFIRMATION_EXPIRED: 410,
  CONVERSATION_BUSY: 409,
  LLM_NOT_CONFIGURED: 503,
  LLM_ERROR: 502,
  GROUP_NOT_FOUND: 404,
  GROUP_CLOSED: 410,
  DIET_CONFLICT: 422,
  ALLERGEN_CONFLICT: 422,
};

export function httpStatusFor(code: ErrorCode): number {
  return STATUS[code] ?? 400;
}

export function zodMessage(e: ZodError): string {
  return e.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message)).join("; ");
}

/** Every error leaves the API as {error: {code, message, details?}}. Internal errors never leak details. */
export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (isDomainError(err)) {
    res.status(httpStatusFor(err.code)).json({ error: err.toJSON() });
    return;
  }
  if (err instanceof ZodError) {
    res.status(400).json({ error: { code: "VALIDATION_ERROR", message: zodMessage(err) } });
    return;
  }
  if (err?.type === "entity.parse.failed") {
    res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Request body is not valid JSON." } });
    return;
  }
  if (err?.type === "entity.too.large") {
    res.status(413).json({ error: { code: "VALIDATION_ERROR", message: "Request body too large." } });
    return;
  }
  console.error(err);
  res.status(500).json({ error: { code: "INTERNAL", message: "Something went wrong." } });
};
