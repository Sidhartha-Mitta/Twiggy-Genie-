import "./polyfills";
import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { createDb, type Db } from "@twiggy/db";
import { Catalog } from "./catalog";
import { loadConfig, type Config } from "./config";
import { EventBus, type AppContext } from "./context";
import { errorHandler } from "./http/errors";
import { apiRouter } from "./http/routes";
import { mcpRouter } from "./mcp/http";

export function createApp(ctx: AppContext) {
  const app = express();
  app.disable("x-powered-by");
  if (ctx.config.trustProxy) app.set("trust proxy", 1);

  app.use(helmet());
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());

  app.get("/", (_req, res) => {
    res.json({ name: "Twiggy", api: "/api", mcp: "/mcp", health: "/api/health" });
  });
  app.use("/api", cors({ origin: ctx.config.corsOrigins, credentials: true }), apiRouter(ctx));
  app.use(
    "/mcp",
    cors({
      origin: ctx.config.mcpAllowedOrigins,
      allowedHeaders: ["authorization", "content-type", "mcp-protocol-version", "mcp-session-id", "last-event-id"],
      exposedHeaders: ["mcp-session-id", "www-authenticate"],
    }),
    mcpRouter(ctx),
  );
  app.use((_req, res) => {
    res.status(404).json({ error: { code: "NOT_FOUND", message: "No such route." } });
  });
  app.use(errorHandler);
  return app;
}

/** Wire up config, database, catalogue and event bus. */
export async function createContext(overrides: Partial<Config> = {}, db?: Db): Promise<AppContext & { close: () => Promise<void> }> {
  const config = { ...loadConfig(), ...overrides };
  const conn = db ? { db, close: async () => {} } : createDb(config.databaseUrl);
  const catalog = await Catalog.load(conn.db);
  return { db: conn.db, catalog, config, bus: new EventBus(), now: () => new Date(), close: conn.close };
}
