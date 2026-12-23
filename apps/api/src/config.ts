import { z } from "zod";

const bool = z
  .enum(["true", "false", "1", "0"])
  .transform((v) => v === "true" || v === "1");

const Env = z.object({
  PORT: z.coerce.number().int().default(4000),
  DATABASE_URL: z.string().default("postgres://twiggy:twiggy@localhost:5433/twiggy"),
  /** Comma-separated origins allowed to call the API from a browser (the Genie web app). */
  CORS_ORIGINS: z.string().default("http://localhost:3001"),
  /** Enforce restaurant open_hours (IST) on top of the is_open flag. */
  ENFORCE_OPEN_HOURS: bool.default(true),
  /** Restaurants further than this from the delivery address cannot take the order. 0 disables the check. */
  MAX_DELIVERY_KM: z.coerce.number().min(0).default(50),
  /** Order simulator: 1 = real time; 10 = ten times faster (for demos). */
  SIM_SPEED: z.coerce.number().positive().default(1),
  SIM_TICK_MS: z.coerce.number().int().positive().default(2000),
  /** POST /api/eval/token: required by the automated tests. */
  EVAL_TOKENS_ENABLED: bool.default(true),
  SESSION_TTL_HOURS: z.coerce.number().positive().default(24 * 7),
  EVAL_TOKEN_TTL_HOURS: z.coerce.number().positive().default(24 * 7),
  /** Set when running behind a proxy (Render, Fly, Railway) so rate limits see real client IPs. */
  TRUST_PROXY: bool.default(false),
  NODE_ENV: z.string().default("development"),
});

export type Config = {
  port: number;
  databaseUrl: string;
  corsOrigins: string[];
  enforceOpenHours: boolean;
  maxDeliveryKm: number;
  simSpeed: number;
  simTickMs: number;
  evalTokensEnabled: boolean;
  sessionTtlMs: number;
  evalTokenTtlMs: number;
  trustProxy: boolean;
  isProduction: boolean;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const e = Env.parse(env);
  return {
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    corsOrigins: e.CORS_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean),
    enforceOpenHours: e.ENFORCE_OPEN_HOURS,
    maxDeliveryKm: e.MAX_DELIVERY_KM,
    simSpeed: e.SIM_SPEED,
    simTickMs: e.SIM_TICK_MS,
    evalTokensEnabled: e.EVAL_TOKENS_ENABLED,
    sessionTtlMs: e.SESSION_TTL_HOURS * 3_600_000,
    evalTokenTtlMs: e.EVAL_TOKEN_TTL_HOURS * 3_600_000,
    trustProxy: e.TRUST_PROXY,
    isProduction: e.NODE_ENV === "production",
  };
}
