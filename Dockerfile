# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# Cafe QR — container build
# The backend uses Node's built-in `node:sqlite` (no native modules), so there
# is nothing to compile at install time: pure-JS `npm ci` only.
#
# IMPORTANT: `server/node_modules` is gitignored, so it is NOT part of the
# build context. The runtime stage installs dependencies itself from the
# committed package-lock.json (never `COPY server/node_modules`, which would
# fail because that directory does not exist in the repo / build context).
# ---------------------------------------------------------------------------

# ---- Build stage: compile the React frontend ----
FROM node:22-bookworm AS build
WORKDIR /build
COPY client ./client
RUN cd client && npm ci && npm run build

# ---- Runtime stage ----
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app

# Install server dependencies from the committed lockfile (pure JS, no node-gyp)
COPY server/package.json server/package-lock.json ./server/
RUN cd server && npm ci --omit=dev

# Application code + seed database + uploaded files
COPY server/src ./server/src
COPY server/data ./server/data
COPY server/uploads ./server/uploads

# Built frontend (the server serves client/dist)
COPY --from=build /build/client/dist ./client/dist

# Persistent-volume mount point (Fly mounts `cafe_data` here; see fly.toml).
# DATA_DIR=/data and UPLOAD_DIR=/data/uploads come from fly.toml [env], so the
# database and uploads survive restarts/redeploys. On first boot against an
# empty volume, db.js copies the seed DB from /app/server/data/cafe.db.
RUN mkdir -p /data/uploads

WORKDIR /app/server
EXPOSE 3001
# --experimental-sqlite is required for node:sqlite on Node 22
CMD ["node", "--experimental-sqlite", "src/index.js"]
