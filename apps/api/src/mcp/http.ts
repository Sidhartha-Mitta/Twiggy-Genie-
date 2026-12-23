import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Router, type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import type { AppContext } from "../context";
import { tokenFrom } from "../http/auth";
import { authenticate } from "../services/users";
import { createMcpServer } from "./server";

function jsonRpcError(res: Response, status: number, code: number, message: string) {
  res.status(status).json({ jsonrpc: "2.0", error: { code, message }, id: null });
}

/**
 * Remote MCP over Streamable HTTP at /mcp, stateless: every POST gets a fresh server
 * bound to the user behind the bearer token. Nothing is kept between requests, so any
 * number of API instances can serve /mcp.
 */
export function mcpRouter(ctx: AppContext): Router {
  const r = Router();
  const allowedOrigins = new Set(ctx.config.mcpAllowedOrigins);

  // DNS-rebinding protection: browsers send Origin; native MCP clients usually do not.
  r.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin && !allowedOrigins.has(origin)) {
      jsonRpcError(res, 403, -32000, `Origin ${origin} is not allowed.`);
      return;
    }
    next();
  });

  r.use(async (req: Request, res: Response, next: NextFunction) => {
    const token = tokenFrom(req);
    const user = token ? await authenticate(ctx, token) : null;
    if (!user) {
      res.setHeader("WWW-Authenticate", 'Bearer realm="twiggy", error="invalid_token"');
      jsonRpcError(res, 401, -32001, "Missing or invalid bearer token. Get one with POST /api/eval/token or from your Twiggy profile.");
      return;
    }
    req.user = user;
    next();
  });

  r.use(
    rateLimit({
      windowMs: 60_000,
      limit: 240,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      keyGenerator: (req) => req.user!.tokenId,
      handler: (_req, res) => jsonRpcError(res, 429, -32000, "Too many requests, slow down."),
    }),
  );

  r.post("/", async (req: Request, res: Response) => {
    const user = req.user!;
    const server = createMcpServer(ctx, user.id);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      console.error("MCP request failed", e);
      if (!res.headersSent) jsonRpcError(res, 500, -32603, "Internal server error");
    }
  });

  // Stateless server: no server-initiated streams or sessions to resume or delete.
  r.get("/", (_req, res) => jsonRpcError(res, 405, -32000, "Method not allowed: this server is stateless, use POST."));
  r.delete("/", (_req, res) => jsonRpcError(res, 405, -32000, "Method not allowed: this server is stateless."));

  return r;
}
