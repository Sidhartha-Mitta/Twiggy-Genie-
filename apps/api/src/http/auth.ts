import type { NextFunction, Request, RequestHandler, Response } from "express";
import { DomainError } from "@twiggy/core";
import type { AppContext } from "../context";
import { authenticate, type AuthedUser } from "../services/users";

export const SESSION_COOKIE = "twg_session";

declare module "express-serve-static-core" {
  interface Request {
    user?: AuthedUser;
  }
}

/** Bearer token from the Authorization header, or the web session cookie. */
export function tokenFrom(req: Request): string | null {
  const h = req.headers.authorization;
  if (h) {
    const m = /^Bearer\s+(\S+)$/i.exec(h);
    return m ? m[1]! : null;
  }
  const c = (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE];
  return c ?? null;
}

export function requireUser(ctx: AppContext): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    const token = tokenFrom(req);
    const user = token ? await authenticate(ctx, token) : null;
    if (!user) {
      res.setHeader("WWW-Authenticate", 'Bearer realm="twiggy"');
      next(new DomainError("UNAUTHORIZED", "Missing or invalid bearer token. Get one from POST /api/auth/login or POST /api/eval/token."));
      return;
    }
    req.user = user;
    next();
  };
}

export function user(req: Request): AuthedUser {
  if (!req.user) throw new DomainError("UNAUTHORIZED", "Not signed in.");
  return req.user;
}
