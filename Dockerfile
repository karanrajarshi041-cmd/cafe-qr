# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# Cafe QR — container build
# Data lives in Cloud Firestore (Firebase Admin SDK); uploads prefer Firebase
# Storage with a local-disk fallback. No native modules: pure-JS `npm ci`.
#
# IMPORTANT: `server/node_modules` is gitignored, so it is NOT part of the
# build context. The runtime stage installs dependencies itself from the
# committed package-lock.json (never `COPY server/node_modules`, which would
# fail because that directory does not exist in the repo / build context).
# ---------------------------------------------------------------------------

# ---- Build stage: compile the React frontend ----
FROM node:22-bookworm AS build
WORKDIR /build
# Set to "true" only for a public demo instance (shows the demo sign-in buttons).
ARG VITE_SHOW_DEMO_LOGINS=false
ENV VITE_SHOW_DEMO_LOGINS=$VITE_SHOW_DEMO_LOGINS
COPY client ./client
RUN cd client && npm ci && npm run build

# ---- Runtime stage ----
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    APP_TIMEZONE=Asia/Kolkata
WORKDIR /app

# Install server dependencies from the committed lockfile (pure JS, no node-gyp)
COPY server/package.json server/package-lock.json ./server/
RUN cd server && npm ci --omit=dev

# Application code + committed demo images (legacy cafe.db is kept only as
# the source for the one-off `npm run migrate:sqlite` import)
COPY server/src ./server/src
COPY server/data ./server/data
COPY server/uploads ./server/uploads

# Built frontend (the server serves client/dist)
COPY --from=build /build/client/dist ./client/dist

# Local-disk upload fallback directory (primary uploads go to Firebase Storage;
# Firestore itself needs no persistent volume)
RUN mkdir -p /data/uploads

WORKDIR /app/server
EXPOSE 3001
CMD ["node", "src/index.js"]
