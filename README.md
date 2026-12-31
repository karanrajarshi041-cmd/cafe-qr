# ☕ Cafe QR — Smart Cafe Table QR Menu & Ordering System

**Live demo:** 🌐 **[https://cafe-qr-wdwv.onrender.com](https://cafe-qr-wdwv.onrender.com/)** · Health check: [`/api/health`](https://cafe-qr-wdwv.onrender.com/api/health)

Customers scan a per-table QR code to browse the menu and order from their phone;
staff run the whole operation — kitchen display (KDS), billing, inventory, staff,
reports — from one responsive dashboard, with real-time updates throughout.

> Everything in this repo is **real and wired together**: working REST API, Cloud
> Firestore database with seed data, Socket.IO real-time updates, QR generation,
> PDF invoices, Excel exports, JWT auth with role-based access control, and a
> responsive React UI — deployed live (see [Live deployment](#live-deployment)).

**Contents:** [Live deployment](#live-deployment) · [Features](#features) ·
[Tech stack](#tech-stack) · [Architecture](#architecture) · [Quick start (local)](#quick-start-local) ·
[Demo accounts](#demo-accounts) · [Environment variables](#environment-variables) ·
[Database](#database) · [API overview](#api-overview) · [Deployment](#deployment) ·
[Security](#security-highlights)

---

## 🌐 Live deployment

| | |
|---|---|
| **Live URL** | **[https://cafe-qr-wdwv.onrender.com](https://cafe-qr-wdwv.onrender.com/)** |
| **Staff login** | `admin@aromacafe.com` / `admin123` (change after first login) |
| **Customer menu** | Tables & QR → pick a table → QR Code → `https://cafe-qr-wdwv.onrender.com/#/t/<token>` |
| **App hosting** | Render free web service, **Singapore** region (`render.yaml` Blueprint) |
| **Server runtime** | Node.js **22** (pinned via `NODE_VERSION` env var + `.node-version`), Express serving API + built React UI on one origin |
| **Database** | Firebase **Firestore** — project `cafe-qr-30237`, seeded demo data (7 staff users, 7 categories, 36 dishes, 12 tables, 217 orders…) |
| **File uploads** | Firebase **Storage** (`cafe-qr-30237.firebasestorage.app`), local-disk fallback for dev |
| **Credentials** | Service-account JSON passed to Render as the secret env var `GOOGLE_APPLICATION_CREDENTIALS_JSON` — **never committed to git** |
| **Health check** | [`GET /api/health`](https://cafe-qr-wdwv.onrender.com/api/health) → `{"ok":true}` · database probe: [`GET /api/health?db=1`](https://cafe-qr-wdwv.onrender.com/api/health?db=1) (adds a real Firestore round-trip + the reason if it fails) |

> ⚠️ Render's free tier sleeps after ~15 min idle — the **first visit may take ~50 s** to wake. That's normal, not an error.

To deploy your own copy the same way, follow **[DEPLOY-FREE.md](DEPLOY-FREE.md)** (phone/Termux-friendly, step by step).

---

## Features

| # | Module | Highlights | Where it lives |
|---|--------|-----------|----------------|
| 1 | **Customer QR menu** | Unique secret token per table (table auto-identified), search, category filter, veg/non-veg marks, availability, offers, cart, qty, cooking instructions, GST/discount/total breakdown, place order, live order tracking, call waiter, request bill, session order history, EN/हिंदी toggle, happy-hour banner, WhatsApp button | `client/src/pages/customer/Menu.jsx` → `/#/t/:token` |
| 2 | **Admin dashboard** | Today's sales/orders (active/completed), table occupancy, menu count, revenue, bestsellers, recent transactions, 14-day chart, pending requests, low-stock alerts | `pages/admin/Dashboard.jsx` |
| 3 | **Menu management** | Categories CRUD + ordering; dishes CRUD with image upload, price/discount, veg flag, prep time, 4-state availability, add-ons, portion sizes, spicy level, calories, scheduled availability window, bestseller flag | `pages/admin/Dishes.jsx`, `Categories.jsx` |
| 4 | **Dish panel** | Full add/edit/delete with confirmation, one-click availability, search + 5 filters, bulk delete/availability/category, recipe editor, **live QR-menu sync (no QR regeneration needed)** | `pages/admin/Dishes.jsx` |
| 5 | **Tables & QR** | Add/edit/delete tables, unique secret tokens, PNG + branded PDF posters, printable sheet of all tables, activate/deactivate, occupancy, per-table orders, session reset, **table transfer**, token regenerate (old QR dies), reservations tab | `pages/admin/Tables.jsx` |
| 6 | **Orders / KDS** | 7 statuses with enforced transitions, live board columns, sound alerts, accept → prep → ready → served → complete, cancel with reason, assign waiter, filters, history, role rules (e.g. kitchen can't accept) | `pages/admin/Orders.jsx` |
| 7 | **Billing & payments** | Merge a table's orders into one invoice, coupons + manual discounts, split bill, partial payments (cash/UPI/card/online), GST + service charge + round-off, printable invoice, **PDF download**, authorized refunds, void, daily cash closing | `pages/admin/Billing.jsx` |
| 8 | **Staff** | 6 roles, accounts CRUD, role permissions on every mutating API, activity/audit logs, attendance check-in/out, per-staff performance reports | `pages/admin/Staff.jsx` |
| 9 | **Inventory** | Ingredients, min-stock alerts, suppliers, purchases, adjustments (with reason), movement log, **recipes → automatic stock deduction when an order completes** | `pages/admin/Inventory.jsx` |
| 10 | **Customers** | Phone-linked profiles, order history, reviews/feedback, loyalty points (auto-earned % of bill + manual adjust), coupons CRUD, repeat-customer stats | `pages/admin/Customers.jsx` |
| 11 | **Reports** | Sales/items/categories/payments/GST/discounts/cancelled/inventory/staff/feedback × daily · weekly · monthly · yearly · custom, **Excel (.xlsx) + PDF export** | `pages/admin/Reports.jsx` |
| 12 | **Notifications** | In-app centre + real-time toasts + sound for new orders, waiter/bill requests, order ready, payment, low stock, cancellations, refunds | `pages/admin/Notifications.jsx` |
| 13 | **Settings & premium** | Multi-branch CRUD, cafe name/logo/brand colours, custom QR colours, WhatsApp link, EN/HI, happy hour, loyalty %, GST/service-charge config, dine-in/takeaway/delivery, scheduled menu windows, reservations | Settings / Tables / Menu pages |
| 14 | **Demo data reset** | One-click wipe & regeneration of 30-day demo history (orders, bills, payments, feedback, customers), keeping menu/staff/settings | Settings → System · `POST /api/system/reset-demo` |
| 15 | **Backup / restore** | Download a JSON backup of every Firestore collection; Super Admin restore replaces all data | Settings → System · `GET/POST /api/system/backup|restore` |

---

## Tech stack

Versions below are the ranges pinned in `package.json` / `package-lock.json` in this repo.

| Layer | Technology |
|---|---|
| **Frontend** | React **18.3** · Vite **5.4** (`@vitejs/plugin-react`) · React Router **6.28** (HashRouter) · Tailwind CSS **3.4** · Recharts **2.15** · Lucide icons · socket.io-client **4.8** |
| **Backend** | Node.js **22** (pinned; `engines: >=20`) · Express **4.21** · Socket.IO **4.8** · `jsonwebtoken` **9** · `bcryptjs` **2.4** · `helmet` **8** · `cors` · `multer` (uploads) · `qrcode` · `pdfkit` (invoices/posters) · `exceljs` (reports) · `dotenv` |
| **Database & storage** | Firebase **Cloud Firestore** via Firebase Admin SDK **14** (server-side only) · dish/logo uploads → Firebase **Storage** with local-disk fallback · legacy SQLite schema kept under `database/` for the one-off import only |
| **Real-time** | Socket.IO rooms: `staff` broadcast + per-table `table:{token}` channels scoped to each table's secret token |
| **Auth & security** | JWT bearer tokens · bcrypt password hashing (cost 10) · role-based middleware on every mutating route · audit/activity log · upload MIME/size filters · JSON body limits |
| **Deployment** | Render (live, free tier, Singapore, Blueprint `render.yaml`) · Dockerfile `node:22-bookworm` · Google Cloud Run (alternate) · Firebase = database/storage only (Spark hosting can't run Express/Socket.IO) |

### Architecture

```
Customer phone                Staff browser
   │ scan QR                     │ login (JWT)
   ▼                             ▼
┌────────────────────────────────────────────────┐
│  Render — Express + Socket.IO server (Node 22) │
│  serves /  ·  /api/**  ·  /socket.io  ·  /uploads │
│  React SPA (client/dist, HashRouter)            │
└───────────────┬────────────────────────────────┘
                │ Firebase Admin SDK (service-account key)
                ▼
   Firestore (menu, orders, tables, users…) ── Firebase Storage (uploads)
```

One origin for everything (`/`, `/api`, `/socket.io`, `/uploads`) — the frontend uses relative URLs, so there is no CORS/API-base configuration per environment.

---

## Project structure

```
cafe-qr/
├── README.md                  # this file
├── DEPLOY-FREE.md             # step-by-step free deploy (Firebase + Render)
├── render.yaml                # Render Blueprint (build/start/env/region)
├── .node-version              # Node 22 pin for Render/tooling
├── .env.example               # copy to server/.env for local dev
├── Dockerfile                 # container build (node:22-bookworm)
├── database/                  # legacy SQLite/PostgreSQL reference schemas (import source only)
├── server/
│   ├── package.json
│   ├── .env                   # you create this (git-ignored)
│   ├── secrets/               # firebase-admin.json (git-ignored, local dev only)
│   ├── data/cafe.db           # legacy SQLite DB (one-off import source only)
│   ├── uploads/menu/*         # committed demo food photography
│   └── src/
│       ├── index.js           # Express + Socket.IO + static serving
│       ├── firebase.js        # Admin SDK init (env JSON / key file / ADC)
│       ├── store.js           # async Firestore data layer (numeric ids kept)
│       ├── importSqlite.js    # one-off SQLite → Firestore import
│       ├── seed.js            # full demo dataset
│       ├── auth.js            # JWT + RBAC + audit
│       ├── util.js            # notify / realtime / pricing helpers
│       └── routes/            # auth, menu, public, orders, billing, tables,
│                              # staff, inventory, customers, reports,
│                              # notifications, settings, dashboard
└── client/
    ├── package.json
    ├── vite.config.js         # build config (dev proxy → :3001)
    └── src/
        ├── App.jsx            # routes (HashRouter)
        ├── api.js  socket.js  store.jsx
        ├── components/        # UI kit, admin layout
        └── pages/
            ├── admin/         # Login, Dashboard, Dishes, Categories, Orders,
            │                  # Tables, Billing, Staff, Inventory, Customers,
            │                  # Reports, Notifications, Settings
            └── customer/Menu.jsx
```

---

## Quick start (local)

**Requirements:** Node.js **22** recommended (see `.node-version`; `engines: >=20`, also tested on Node 24 LTS in Termux/Android) with npm, plus a Firebase project with Firestore (free Spark plan works).

```bash
# 1) Backend deps
cd server
npm install

# 2) Create config + seed demo data (30 days of orders, tables, staff, stock…)
cp ../.env.example .env
#    …and place your Firebase service-account key at server/secrets/firebase-admin.json
#    (Firebase Console → Project settings → Service accounts → Generate new private key)
npm run test:firebase   # verify the Firestore connection first
npm run seed            # add -- --force to wipe & reseed
#    …or import an existing SQLite cafe.db instead:
# npm run migrate:sqlite -- --dry-run   # preview counts, then drop --dry-run to import

# 3) Frontend deps + build
cd ../client
npm install             # if your shell has NODE_ENV=production set, use: npm install --include=dev
npm run build           # outputs client/dist

# 4) Run (single server: API + built UI)
cd ../server
npm start               # → http://localhost:3001
```

Open **http://localhost:3001** — you'll land on the login screen.

### Development mode (hot reload)

```bash
# terminal 1
cd server && npm run dev          # API on :3001 (node --watch)
# terminal 2
cd client && npm run dev          # Vite on :5173 (proxies /api, /uploads, /socket.io)
# open http://localhost:5173
```

> Note: `npm run migrate:sqlite` (the one-off legacy import) needs Node 22's `--experimental-sqlite` flag — the npm script already adds it. The main server/seed do not use SQLite at all.

## Demo accounts

Password for all demo accounts: **`admin123`** (change before any real/public use).

| Role | Email |
|------|-------|
| Super Admin | `admin@aromacafe.com` |
| Cafe Owner | `owner@aromacafe.com` |
| Manager | `manager@aromacafe.com` |
| Waiter | `waiter@aromacafe.com` |
| Kitchen | `kitchen@aromacafe.com` |
| Cashier | `cashier@aromacafe.com` |

**Live:** log in at [https://cafe-qr-wdwv.onrender.com](https://cafe-qr-wdwv.onrender.com/) with the same credentials.

### Customer flow (no login)

After seeding, print/scan a table QR — or open in a browser:

```
http://localhost:3001/#/t/<token>                          # local
https://cafe-qr-wdwv.onrender.com/#/t/<token>              # live demo
```

Get a token from **Tables & QR → QR Code** (tokens live in the `tables` collection in Firestore).

---

## Environment variables

Copy `.env.example` → `server/.env`:

| Var | Default | Purpose |
|-----|---------|---------|
| `PORT` | `3001` | API/static server port (Render injects its own `PORT` automatically — don't set it there) |
| `NODE_ENV` | `development` | Set `production` on Render/Cloud Run |
| `JWT_SECRET` | *(required in production)* | Signing key for staff logins — **required** when `NODE_ENV=production` (the server refuses to start without it; `openssl rand -hex 32`). In development a random per-process secret is generated, so staff log in again after a restart. Render Blueprint auto-generates it |
| `JWT_EXPIRES` | `12h` | Token lifetime |
| `PUBLIC_URL` | auto (request host) | Origin baked into QR codes — set to your https domain, e.g. `https://cafe-qr-wdwv.onrender.com` |
| `CORS_ORIGIN` | *(unset = same-origin only)* | Comma-separated origins allowed to call the API from another site. The SPA is served from the same origin, so leave it empty unless you host the UI elsewhere |
| `APP_TIMEZONE` | `Asia/Kolkata` | Cafe-local time for happy hour, demo data and daily reports (sets `TZ` unless `TZ` is already set) |
| `LOGIN_RATE_LIMIT` | `20` | Failed-or-successful sign-in attempts allowed per client IP per 15 minutes |
| `VITE_SHOW_DEMO_LOGINS` | *(unset)* | Build-time flag (client). `true` shows the demo account buttons on the sign-in page. Only the live demo sets it |
| `VITE_API_TARGET` | `http://localhost:3001` | Client dev server only: where `/api` and `/socket.io` are proxied |
| `FIREBASE_PROJECT_ID` | from key file | Firestore project (live demo: `cafe-qr-30237`) |
| `GOOGLE_APPLICATION_CREDENTIALS` | `server/secrets/firebase-admin.json` | Service-account key **file path** (local dev; on Render use a Secret File, e.g. `/etc/secrets/firebase-admin.json`). A raw JSON string here is also accepted |
| `GOOGLE_APPLICATION_CREDENTIALS_JSON` | — | Service-account key as raw JSON — the way to pass it on Render (see `DEPLOY-FREE.md`); `FIREBASE_SERVICE_ACCOUNT_JSON` is also accepted |
| `FIREBASE_STORAGE_BUCKET` | `<project>.firebasestorage.app` | Uploads bucket (live demo: `cafe-qr-30237.firebasestorage.app`) |
| `UPLOAD_DIR` | `server/uploads` | Local fallback + committed demo dish images |
| `CLIENT_DIST` | `client/dist` | Built UI served by Express |
| `SEED_ADMIN_*` | demo | Credentials created by the seed. In production, set `SEED_ADMIN_PASSWORD` before seeding: the server warns when the public demo password `admin123` would be used |

Firebase credential resolution order in `server/src/firebase.js`: JSON env vars → raw-JSON/path in `GOOGLE_APPLICATION_CREDENTIALS` → local `server/secrets/firebase-admin.json` → Application Default Credentials (Cloud Run/emulator).

---

## Database

* **Cloud Firestore** is the live database (collections mirror the old tables; `orders` embed their `items`, `bills` carry an `orderIds` array, and `unique_keys` holds one claim document per unique email / phone / coupon code / category slug / table number / open table session / order→bill link so concurrent requests cannot create duplicates). Populate it with `npm run seed`, or import the legacy SQLite database once with `npm run migrate:sqlite` (preview first with `--dry-run`). Numeric ids, 1/0 flags and ISO timestamps were preserved, so the API/frontend shapes are unchanged. Legacy reference schemas: `database/schema.sqlite.sql`, `database/schema.postgresql.sql`.
* **Backup / restore** — Settings → System: download a JSON backup of every collection, or restore one (Super Admin only; replaces all current data).
* **Reset demo data** — Settings → System → *Demo Data* (Owner / Super Admin): deletes every order, bill, payment, review, notification and customer profile, frees all tables, then regenerates a fresh 30-day demo history on top of your current menu, tables and staff. Menu, staff, inventory, reservations and settings are kept. API: `POST /api/system/reset-demo`.

---

## API overview (prefix `/api`)

```
auth        POST /login  /register(first user)  GET /me  POST /change-password /logout
menu        GET|POST /categories  PUT|DELETE /categories/:id
            GET|POST /dishes  PUT|DELETE /dishes/:id  PATCH /dishes/:id/availability
            POST /dishes/bulk  PUT|GET /dishes/:id/recipe
public      GET  /menu/:token            # full customer menu payload
            POST /orders                 # place order (server-side pricing)
            GET  /orders/:token          # session orders + live status
            POST /requests               # waiter / bill requests
            POST /feedback
orders      GET  /?status=…&table=…&q=…   PATCH /:id/status  POST /:id/assign
bills       GET  /  POST  /  GET /:id  POST /:id/discount|/split|/pay|/refund|/void|/orders
            (see routes/billing.js)
            GET  /:id/invoice.pdf   GET /cash-closing
tables      CRUD + /:id/qr.png  /:id/qr.pdf  /qr-sheet.pdf  /:id/reset  /:id/transfer
            /:id/regenerate  /reservations…
staff       CRUD + /activity  /attendance  /:id/performance  /waiters/list
inventory   ingredients CRUD + /purchases /movements /low-stock /suppliers…
customers   CRUD + /stats /feedback  ·  /coupons CRUD + /validate
reports     /sales /items /categories /payments /gst /discounts /cancelled
            /inventory /staff /feedback  ·  /export?type=…&format=xlsx|pdf
notifications  GET /  GET /count  PATCH /:id/read  POST /read-all
settings    GET|PUT /  POST /logo  /branches…  /system/info|backup|restore|reset-demo
dashboard   GET /api/dashboard
health      GET /api/health              # → {"ok":true}  (liveness, no DB)
            GET /api/health?db=1         # → + {"db":{"ok":true,ms}} or 503 with code+hint
```

**Real-time (Socket.IO):** clients in room `staff` receive `notification`, `notification:count`, `order:update`, `orders:changed`, `table:update`, `table:request`. Customer pages `emit('subscribe:table', {token})` and receive `order:update` for their table only (secret-token scoped).

---

## Key workflows

**Customer:** scan QR → menu opens with table pre-selected → browse/search/filter → customise (size/add-ons/instructions) → cart → optional name/phone → place order → live status timeline (New → Accepted → Preparing → Ready → Served → Completed) → call waiter / request bill anytime → rate the order → cashier settles → table frees.

**Staff:** login → (admin) create tables & print QRs, manage menu → orders arrive live on the KDS with sound → kitchen advances statuses → waiter serves → customer requests bill → cashier generates merged invoice, applies coupon, takes split payments → paid ⇒ orders completed, **inventory auto-deducted from recipes**, loyalty points credited, session closed, table available → reports reflect everything.

---

## Testing

Automated checks (run these before every merge; CI runs the same commands on each pull request):

```bash
cd server && npm test        # 23 API end-to-end tests against an in-memory Firestore
cd server && npm run lint    # ESLint (server)
cd client && npm test        # client unit tests (API helper, formatting)
cd client && npm run lint    # ESLint (client, incl. React hooks rules)
cd client && npm run build   # production bundle
```

The server tests cover the billing, ordering, table-claim and security regressions, including refund → merge → re-pay loyalty, dashboard happy hour, CSP/CORS headers, immediate staff deactivation, sign-in rate limiting, and the cafe timezone.

Manual API checks (local server running, or against the live demo):

```bash
curl -s localhost:3001/api/health
curl -s https://cafe-qr-wdwv.onrender.com/api/health
curl -s -X POST localhost:3001/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@aromacafe.com","password":"admin123"}'
# is the app down, or the database/credentials?
curl -s https://cafe-qr-wdwv.onrender.com/api/health?db=1
cd server && PUBLIC_URL=https://cafe-qr-wdwv.onrender.com npm run doctor   # same, pretty-printed
```

**Troubleshooting a failing request.** Errors caused by Firestore are no longer
reported as a generic `Internal server error`: the API answers with the gRPC
status plus a short hint, e.g.

```json
{
  "error": "The database quota is exhausted right now. Please try again later.",
  "code": "RESOURCE_EXHAUSTED",
  "hint": "The Firestore free tier has a daily read/write allowance…"
}
```

`RESOURCE_EXHAUSTED` — the free (Spark) daily allowance is used up — is the
usual reason a demo deployment starts answering 5xx (every read fails, so the
login does too; enable Blaze in *Project settings → Usage and billing* to lift
the hard stop, the free allowance still applies, or wait for the 08:00 UTC
reset); `UNAUTHENTICATED` / `PERMISSION_DENIED` mean
the service-account key was revoked or lacks `Cloud Datastore User`; `NOT_FOUND`
means `FIREBASE_PROJECT_ID` is wrong. Staff sign-in itself is now resilient: the
`last_login` + audit write is best-effort, so an exhausted write quota can no
longer lock everyone out of the dashboard.

> An automated headless UI smoke test (playwright-core + chromium) can live in a sibling `uitest/` folder outside the repo: `node smoke.js <table-token>`.

---

## Deployment

### Option 1 — Render free tier (live demo setup, recommended)

One-click Blueprint from `render.yaml` in the repo root:

1. Push to GitHub → [dashboard.render.com](https://dashboard.render.com) → **New → Blueprint** → select this repo → **Apply**.
2. Fill the prompted Firebase env vars: `FIREBASE_PROJECT_ID`, `FIREBASE_STORAGE_BUCKET`, and `GOOGLE_APPLICATION_CREDENTIALS_JSON` (entire service-account JSON). `JWT_SECRET` is auto-generated; leave `PUBLIC_URL` blank until first deploy.
3. After deploy, set `PUBLIC_URL` to your `https://…onrender.com` URL and redeploy once, so QR codes encode the public domain.

Deployment facts: Web Service · free plan · **Singapore** region · Node **22** (`NODE_VERSION` + `.node-version`) · build `cd client && npm install --include=dev && npm run build && cd ../server && npm install` · start `cd server && npm start` · health check `/api/health`. Free instances sleep when idle (~50 s first wake). Full phone-friendly walkthrough: **[DEPLOY-FREE.md](DEPLOY-FREE.md)**.

> Build note: `--include=dev` is required because `NODE_ENV=production` is applied during Render's build step, and npm would otherwise skip the client's devDependencies (Vite) — failing with exit 127 (`vite: not found`).

### Option 2 — Docker

```bash
docker build -t cafe-qr .
docker run -p 3001:3001 \
  -e NODE_ENV=production -e JWT_SECRET="$(openssl rand -hex 32)" \
  -e FIREBASE_PROJECT_ID=your-project-id \
  -e FIREBASE_STORAGE_BUCKET=your-project-id.firebasestorage.app \
  -e GOOGLE_APPLICATION_CREDENTIALS_JSON="$(cat server/secrets/firebase-admin.json)" \
  cafe-qr
```

The image (`node:22-bookworm`) builds the React client, installs server deps from the lockfile, and runs `node src/index.js` on port 3001. Data lives in Firestore, so no persistent volume is needed (set `UPLOAD_DIR` + a volume only if you want local upload fallback to survive restarts).

### Option 3 — Google Cloud Run (Mumbai region)

```bash
PROJECT=your-project-id
REGION=asia-south1            # Mumbai — low latency for India
SA=cafe-qr@$PROJECT.iam.gserviceaccount.com

gcloud iam service-accounts create cafe-qr --project=$PROJECT
gcloud projects add-iam-policy-binding $PROJECT \
  --member="serviceAccount:$SA" --role="roles/datastore.user"
gcloud projects add-iam-policy-binding $PROJECT \
  --member="serviceAccount:$SA" --role="roles/storage.objectAdmin"

gcloud run deploy cafe-qr --source . --region $REGION --port 3001 \
  --allow-unauthenticated --max-instances=1 \   # required: Socket.IO needs one long-lived instance
  --service-account=$SA \
  --set-env-vars FIREBASE_PROJECT_ID=$PROJECT,JWT_SECRET=$(openssl rand -hex 32),PUBLIC_URL=https://<your-domain>
```

(Cloud Run needs the Blaze plan + a billing account; within the free tier it can cost $0. The attached service account replaces any key file.)

### Self-hosting notes

1. `npm run build` in `client/`, then run `server/` with `npm start` (or PM2/forever).
2. Set `PUBLIC_URL=https://your-domain` **before** printing QR codes so they encode the public origin, and set a strong `JWT_SECRET` with `NODE_ENV=production`.
3. Terminate TLS (nginx/caddy) in front; proxy `/`, `/socket.io` (WebSocket!), and `/uploads` to the app port.
4. Schedule backups: `GET /api/system/backup` downloads a JSON export (or enable Firestore scheduled backups in the Firebase Console).
5. Dish/logo uploads go to Firebase Storage when a bucket is configured (`FIREBASE_STORAGE_BUCKET`), with a local-disk fallback for development.

> The legacy `fly.toml` (SQLite-era Fly.io setup) was removed. The live app runs on Firestore via Render, Docker or Cloud Run as described above.

---

## Security highlights

* bcrypt password hashing (cost 10) · JWT bearer auth · role gate on **every** mutating endpoint · server-side pricing/validation
* Content-Security-Policy (`script-src 'self'`, no `unsafe-eval`) · cross-origin access off unless `CORS_ORIGIN` is set · sign-in rate limit (`LOGIN_RATE_LIMIT`)
* Staff deactivation and password resets take effect on the next request (user cache is invalidated on every write)
* Firestore access is server-side only via the Admin SDK (browser clients never talk to Firestore directly; keep production deny-all rules) · JSON body limits · upload MIME/size filters
* The Firebase service-account key is **never committed** (`server/secrets/` is git-ignored; on Render it lives only in a secret env var / Secret File) — rotate it in the Firebase Console if it is ever shared
* Table identification requires an unguessable ≥128-bit secret token (regenerable = instant revocation)
* Refunds require manager+ · voids & manual discounts audited · full activity log · payment references stored

---

### License

MIT — built as a complete reference implementation.
