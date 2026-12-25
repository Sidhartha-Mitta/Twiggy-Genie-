import { z } from "zod";

const bool = z
  .enum(["true", "false", "1", "0"])
  .transform((v) => v === "true" || v === "1");

const Env = z.object({
  PORT: z.coerce.number().int().default(4000),
  DATABASE_URL: z.string().default("postgres://twiggy:twiggy@localhost:5433/twiggy"),
  /** Comma-separated origins allowed to call the API from a browser (the Genie web app). */
  CORS_ORIGINS: z.string().default("http://localhost:3001"),
  /** Browser origins allowed to call /mcp (MCP Inspector runs on 6274). Native clients send no Origin. */
  MCP_ALLOWED_ORIGINS: z.string().default("http://localhost:6274,http://127.0.0.1:6274"),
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
  /**
   * Genie (the web agent). Provider "anthropic" (Claude: ANTHROPIC_API_KEY or an `ant auth login`
   * profile) or "google" (Gemini: GEMINI_API_KEY or GOOGLE_API_KEY). "auto" picks google when a
   * Gemini key is set and no Anthropic key is, or when GENIE_MODEL names a Gemini model.
   */
  GENIE_PROVIDER: z.enum(["auto", "anthropic", "google"]).default("auto"),
  /** Default: claude-opus-5-5 (anthropic) or gemini-3.8-flash (google). */
  GENIE_MODEL: z.string().optional(),
  /** Gemini only: models to fall back to, in order, when the main one is overloaded. Comma-separated. */
  GENIE_FALLBACK_MODELS: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  GOOGLE_API_KEY: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  GENIE_EFFORT: z.enum(["low", "medium", "high", "xhigh", "max"]).default("medium"),
  /** Model calls allowed per user message before Genie stops and says so. */
  GENIE_MAX_STEPS: z.coerce.number().int().min(1).max(40).default(12),
  /** Opt into server-side refusal fallbacks (Claude API only). */
  GENIE_FALLBACKS: bool.default(true),
  /** Built web app to serve at / (production). Empty = do not serve it. */
  WEB_DIST: z.string().default(""),
});

export type Config = {
  port: number;
  databaseUrl: string;
  corsOrigins: string[];
  mcpAllowedOrigins: string[];
  enforceOpenHours: boolean;
  maxDeliveryKm: number;
  simSpeed: number;
  simTickMs: number;
  evalTokensEnabled: boolean;
  sessionTtlMs: number;
  evalTokenTtlMs: number;
  trustProxy: boolean;
  isProduction: boolean;
  genie: {
    provider: "anthropic" | "google";
    model: string;
    effort: "low" | "medium" | "high" | "xhigh" | "max";
    maxSteps: number;
    fallbacks: boolean;
    /** Gemini API key (google provider only). */
    googleApiKey?: string;
    /** Gemini fallback chain (google provider only; empty when GENIE_FALLBACKS=false). */
    fallbackModels: string[];
  };
  webDist: string;
};

const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const e = Env.parse(env);
  return {
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    corsOrigins: list(e.CORS_ORIGINS),
    mcpAllowedOrigins: [...list(e.MCP_ALLOWED_ORIGINS), ...list(e.CORS_ORIGINS)],
    enforceOpenHours: e.ENFORCE_OPEN_HOURS,
    maxDeliveryKm: e.MAX_DELIVERY_KM,
    simSpeed: e.SIM_SPEED,
    simTickMs: e.SIM_TICK_MS,
    evalTokensEnabled: e.EVAL_TOKENS_ENABLED,
    sessionTtlMs: e.SESSION_TTL_HOURS * 3_600_000,
    evalTokenTtlMs: e.EVAL_TOKEN_TTL_HOURS * 3_600_000,
    trustProxy: e.TRUST_PROXY,
    isProduction: e.NODE_ENV === "production",
    genie: genieConfig(e),
    webDist: e.WEB_DIST,
  };
}

export const DEFAULT_MODELS = { anthropic: "claude-opus-5-5", google: "gemini-3.8-flash" } as const;
/** Free-tier Flash models, in order of preference. Each has its own quota and capacity. */
/** Best first. Each model has its own free-tier daily quota, so a longer chain also means more requests a day. */
export const GEMINI_FALLBACKS = [
  "gemini-3.8-flash",
  "gemini-3.7-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash",
  "gemini-3-flash-preview",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
];

function genieConfig(e: z.infer<typeof Env>): Config["genie"] {
  const googleApiKey = e.GEMINI_API_KEY || e.GOOGLE_API_KEY || undefined;
  let provider: "anthropic" | "google";
  if (e.GENIE_PROVIDER !== "auto") provider = e.GENIE_PROVIDER;
  else if (e.GENIE_MODEL) provider = /^gemini/i.test(e.GENIE_MODEL) ? "google" : "anthropic";
  else provider = googleApiKey && !e.ANTHROPIC_API_KEY ? "google" : "anthropic";
  return {
    provider,
    model: e.GENIE_MODEL || DEFAULT_MODELS[provider],
    effort: e.GENIE_EFFORT,
    maxSteps: e.GENIE_MAX_STEPS,
    fallbacks: e.GENIE_FALLBACKS,
    googleApiKey,
    fallbackModels:
      provider !== "google" || !e.GENIE_FALLBACKS
        ? []
        : e.GENIE_FALLBACK_MODELS !== undefined
          ? e.GENIE_FALLBACK_MODELS.split(",").map((m) => m.trim()).filter(Boolean)
          : GEMINI_FALLBACKS,
  };
}
