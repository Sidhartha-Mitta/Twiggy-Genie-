import "./polyfills";
import { existsSync } from "node:fs";
import path from "node:path";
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
import { genieRouter } from "./agent/http";
import { mcpRouter } from "./mcp/http";

export function createApp(ctx: AppContext) {
  const app = express();
  app.disable("x-powered-by");
  if (ctx.config.trustProxy) app.set("trust proxy", 1);

  app.use(
    helmet({
      // The app may be served over plain HTTP (a server IP, a LAN address). Forcing the upgrade
      // makes the browser fetch the app's own scripts over https:// and the page loads blank.
      // HTTPS deployments terminate TLS in front of us; HSTS stays on and browsers ignore it over HTTP.
      contentSecurityPolicy: { directives: { upgradeInsecureRequests: null } },
    }),
  );
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());

  const webDist = ctx.config.webDist ? path.resolve(ctx.config.webDist) : "";
  const serveWeb = Boolean(webDist && existsSync(path.join(webDist, "index.html")));
  if (!serveWeb) {
    app.get("/", (_req, res) => {
      res.json({ name: "Twiggy", api: "/api", mcp: "/mcp", health: "/api/health" });
    });
  }
  const apiCors = cors({ origin: ctx.config.corsOrigins, credentials: true });
  app.use("/api", apiCors, apiRouter(ctx), genieRouter(ctx));
  app.use(
    "/mcp",
    cors({
      origin: ctx.config.mcpAllowedOrigins,
      allowedHeaders: ["authorization", "content-type", "mcp-protocol-version", "mcp-session-id", "last-event-id"],
      exposedHeaders: ["mcp-session-id", "www-authenticate"],
    }),
    mcpRouter(ctx),
  );
  if (serveWeb) {
    // The Genie web app: static assets, and index.html for client-side routes.
    app.use(express.static(webDist, { index: "index.html", maxAge: "1h" }));
    app.use((req, res, next) => {
      if (req.method !== "GET" || req.path.startsWith("/api") || req.path.startsWith("/mcp")) return next();
      res.sendFile(path.join(webDist, "index.html"));
    });
  }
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
