# Twiggy: the API, the MCP server (/mcp) and the Genie web app, in one service.
# Migrates and seeds (idempotent) on start.

# --- build the web app --------------------------------------------------------
FROM node:22-alpine AS web
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
RUN npm ci --include-workspace-root --workspace @twiggy/web --no-fund --no-audit
COPY tsconfig.base.json ./
COPY apps/web ./apps/web
RUN npm run build -w @twiggy/web

# --- runtime ------------------------------------------------------------------
FROM node:22-alpine
WORKDIR /app

# Install only the workspaces the API needs, using the lockfile.
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY apps/api/package.json apps/api/
RUN npm ci --include-workspace-root --workspace @twiggy/core --workspace @twiggy/db --workspace @twiggy/api --no-fund --no-audit

COPY tsconfig.base.json ./
COPY --chown=node:node data ./data
COPY --chown=node:node packages ./packages
COPY --chown=node:node apps/api ./apps/api
COPY --from=web --chown=node:node /app/apps/web/dist ./apps/web/dist

ENV NODE_ENV=production \
    PORT=4000 \
    TRUST_PROXY=true \
    WEB_DIST=/app/apps/web/dist \
    NPM_CONFIG_UPDATE_NOTIFIER=false
EXPOSE 4000

USER node
CMD ["sh", "-c", "npm run db:migrate && npm run db:seed && npm run start:api"]
