# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# Cafe QR — container build
# The backend now uses Node's built-in `node:sqlite` (no native modules), so
# there is nothing to compile at install time: pure-JS `npm ci` only.
# ---------------------------------------------------------------------------

# ---- Build stage ----
FROM node:22-bookworm AS build
WORKDIR /build

# Frontend: install deps and build static assets
COPY client ./client
RUN cd client && npm ci && npm run build

# Backend: install pure-JS deps (no better-sqlite3 / node-gyp)
COPY server/package.json server/package-lock.json ./server/
RUN cd server && npm ci --omit=dev

# ---- Runtime stage ----
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app

# Server runtime
COPY server/package.json ./server/package.json
COPY server/node_modules ./server/node_modules
COPY server/src ./server/src

# Seed/sample database and uploads directory
COPY server/data ./server/data
COPY server/uploads ./server/uploads

# Built frontend (server serves client/dist)
COPY --from=build /build/client/dist ./client/dist

WORKDIR /app/server
EXPOSE 3001
# --experimental-sqlite is required for node:sqlite on Node 22
CMD ["node", "--experimental-sqlite", "src/index.js"]
