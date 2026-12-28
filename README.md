# ☕ Smart Cafe Table QR Menu & Ordering Management System

A complete, production-ready **QR menu + ordering + management** suite for cafes.
Customers scan a per-table QR code to browse the menu and order; staff run the whole
operation — kitchen display, billing, inventory, staff, reports — from one dashboard.

> Everything in this repo is **real and wired together**: working REST API, Cloud
> Firestore database with seed data, Socket.IO real-time updates, QR generation, PDF invoices,
> Excel exports, JWT auth with role-based access control, and a responsive React UI.

---

## Feature checklist (mapped to the spec)

| # | Module | Where it lives |
|---|--------|----------------|
| 1 | **Customer QR menu** — unique token per table, table auto-identified, search, category filter, veg/non-veg marks, availability, offers, cart, qty, cooking instructions, subtotal/GST/discount/total, place order, live order tracking, call waiter, request bill, session order history, EN/हिंदी toggle, happy-hour banner, WhatsApp button | `client/src/pages/customer/Menu.jsx` → `/#/t/:token` |
| 2 | **Admin dashboard** — today's sales/orders/active/completed, table occupancy, menu count, revenue, bestsellers, recent transactions, 14-day chart, pending requests, low-stock alerts | `pages/admin/Dashboard.jsx` |
| 3 | **Menu management** — categories CRUD + ordering, dishes CRUD with image upload, price/discount, veg flag, prep time, availability (4 states), add-ons, portion sizes, spicy level, calories, scheduled availability window, bestseller flag | `pages/admin/Dishes.jsx`, `Categories.jsx` |
| 4 | **Tables & QR** — add/edit/delete, unique secret tokens, PNG + branded PDF posters, printable sheet of all tables, activate/deactivate, occupancy, per-table orders, session reset, **table transfer**, regenerate (old QR dies), reservations tab | `pages/admin/Tables.jsx` |
| 5 | **Order management / KDS** — 7 statuses with enforced transitions, live board columns, sound alerts, accept/prep/ready/served/complete, cancel with reason, assign waiter, filters, history, role rules (e.g. kitchen can't accept) | `pages/admin/Orders.jsx` |
| 6 | **Billing & payments** — merge a table's orders into one invoice, coupons + manual discounts, split bill, partial payments (cash/UPI/card/online), GST + service charge + round-off, printable invoice, **PDF download**, refunds with authorization, void, daily cash closing | `pages/admin/Billing.jsx` |
| 7 | **Staff** — 6 roles, accounts CRUD, role permissions on every API, activity/audit logs, attendance check-in/out, per-staff performance reports | `pages/admin/Staff.jsx` |
| 8 | **Inventory** — ingredients, min-stock alerts, suppliers, purchases, adjustments (with reason), movement log, **recipes → auto stock deduction when an order completes** | `pages/admin/Inventory.jsx` |
| 9 | **Customers** — profiles (phone-linked), order history, reviews, loyalty points (auto-earned % of bill + manual adjust), coupons CRUD, repeat-customer stats | `pages/admin/Customers.jsx` |
| 10 | **Reports** — sales/items/categories/payments/GST/discounts/cancelled/inventory/staff/feedback × daily-weekly-monthly-yearly-custom, **Excel (.xlsx) + PDF export** | `pages/admin/Reports.jsx` |
| 11 | **Notifications** — in-app centre + realtime toasts + sound for new orders, waiter/bill requests, order ready, payment, low stock, cancellations, refunds | `pages/admin/Notifications.jsx` |
| 12 | **UI/UX** — cafe-inspired palette, sidebar admin, dark/light mode, animations, toasts, confirm dialogs, empty states, skeletons, mobile-first customer menu | `client/src/index.css`, `components/ui.jsx` |
| 14 | **Security** — bcrypt password hashing, JWT, RBAC middleware, server-side validation, parameterised SQL (no injection), upload filters, audit log, session handling, backup/restore | `server/src/auth.js` + route guards |
| 15 | **Premium** — multi-branch CRUD, EN/HI languages, logo & brand colours, custom QR colours, WhatsApp link, loyalty, happy hour, scheduled menu windows, reservations, table transfer, dine-in/takeaway/delivery | Settings / Tables / Menu pages |
| 18 | **Dish Management Panel** — full add/edit/delete with confirmation, one-click availability, search + 5 filters, bulk delete/availability/category, recipe editor, **live QR-menu sync (no QR regeneration)** | `pages/admin/Dishes.jsx` |
| 19 | **Reset demo data** — one-click wipe & regeneration of demo orders, bills, payments, feedback and customer profiles (30-day history + live tables), keeping menu/staff/settings | Settings → System · `POST /api/system/reset-demo` |

---

## Tech stack

**Frontend:** React 18 · Vite · Tailwind CSS · Lucide icons · Recharts · react-router · socket.io-client
**Backend:** Node.js · Express · Socket.IO · JWT · bcryptjs · multer · qrcode · pdfkit · exceljs
**Database:** Cloud Firestore (Firebase Admin SDK) · dish/logo uploads → Firebase Storage · legacy SQLite schema kept under `database/` for the one-off import
**Real-time:** Socket.IO rooms (`staff` broadcasts + per-table `table:{token}` channels)

```
cafe-qr/
├── README.md
├── .env.example
├── database/
│   ├── schema.sqlite.sql        # exact schema of the running DB
│   └── schema.postgresql.sql    # production PostgreSQL translation
├── server/
│   ├── package.json
│   ├── .env                     # you create this
│   ├── data/cafe.db             # legacy SQLite DB (one-off import source only)
│   ├── secrets/                 # firebase-admin.json (git-ignored, local dev)
│   ├── uploads/menu/*           # demo food photography
│   └── src/
│       ├── index.js             # express + socket.io + static serving
│       ├── firebase.js          # Admin SDK init (ADC + local key auto-detect)
│       ├── store.js             # async Firestore data layer (numeric ids kept)
│       ├── importSqlite.js      # one-off SQLite → Firestore import
│       ├── seed.js              # full demo dataset
│       ├── auth.js              # JWT + RBAC + audit
│       ├── util.js              # notify / realtime / pricing helpers
│       └── routes/              # auth, menu, public, orders, billing,
│                                # tables, staff, inventory, customers,
│                                # reports, notifications, settings, dashboard
└── client/
    ├── package.json
    ├── vite.config.js           # dev proxy → :3001
    └── src/
        ├── App.jsx              # routes (HashRouter)
        ├── api.js  socket.js  store.jsx
        ├── components/          # UI kit, admin layout
        └── pages/
            ├── admin/           # Login, Dashboard, Dishes, Categories,
            │                    # Orders, Tables, Billing, Staff, Inventory,
            │                    # Customers, Reports, Notifications, Settings
            └── customer/Menu.jsx
```

---

## Quick start (local)

**Requirements:** Node.js ≥ 18 (tested on 20), npm.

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
npm install
npm run build           # outputs client/dist

# 4) Run (single server: API + built UI)
cd ../server
npm start               # → http://localhost:3001
```

Open **http://localhost:3001** — you'll land on the login screen.

### Development mode (hot reload)

```bash
# terminal 1
cd server && npm run dev          # API on :3001
# terminal 2
cd client && npm run dev          # Vite on :5173 (proxies /api, /uploads, /socket.io)
# open http://localhost:5173
```

### Demo accounts (password `admin123`)

| Role | Email |
|------|-------|
| Super Admin | `admin@aromacafe.com` |
| Cafe Owner | `owner@aromacafe.com` |
| Manager | `manager@aromacafe.com` |
| Waiter | `waiter@aromacafe.com` |
| Kitchen | `kitchen@aromacafe.com` |
| Cashier | `cashier@aromacafe.com` |

### Customer flow (no login)

After seeding, print/scan a table QR. In a browser open:

```
http://localhost:3001/#/t/<token>
```

Get a token from **Tables & QR → QR Code** (tokens live in the `tables` collection in Firestore).

---

## Environment variables

Copy `.env.example` → `server/.env`:

| Var | Default | Purpose |
|-----|---------|---------|
| `PORT` | `3001` | API/static server port |
| `JWT_SECRET` | dev secret | **Change in production** (`openssl rand -hex 32`) |
| `JWT_EXPIRES` | `12h` | Token lifetime |
| `PUBLIC_URL` | auto | Origin baked into QR codes (set to your https domain) |
| `CORS_ORIGIN` | reflect | Comma-separated allowed origins |
| `FIREBASE_PROJECT_ID` | from key file | Firestore project (`cafe-qr-73ee8`) |
| `GOOGLE_APPLICATION_CREDENTIALS` | `server/secrets/firebase-admin.json` | Service-account key (local dev only; Cloud Run uses its attached service account) |
| `FIREBASE_STORAGE_BUCKET` | auto | Uploads bucket, e.g. `cafe-qr-73ee8.firebasestorage.app` |
| `UPLOAD_DIR` | `server/uploads` | Local fallback + committed demo dish images |
| `CLIENT_DIST` | `client/dist` | Built UI served by Express |
| `SEED_ADMIN_*` | demo | Credentials created by the seed |

---

## Database

* **Cloud Firestore** is the live database (collections mirror the old tables;
  `orders` embed their `items`, `bills` carry an `orderIds` array). Populate it with
  `npm run seed`, or import the legacy SQLite database once with
  `npm run migrate:sqlite` (preview first with `--dry-run`). Numeric ids, 1/0 flags
  and ISO timestamps were preserved, so the API/frontend shapes are unchanged.
  Legacy reference schemas: `database/schema.sqlite.sql`, `database/schema.postgresql.sql`.
* **Backup / restore** — Settings → System: download a JSON backup of every
  collection, or restore one (Super Admin only; replaces all current data).
* **Reset demo data** — Settings → System → *Demo Data* (Owner / Super Admin):
  deletes every order, bill, payment, review, notification and customer profile, frees
  all tables, then regenerates a fresh 30-day demo history on top of your current menu,
  tables and staff. Menu, staff, inventory, reservations and settings are kept.
  API: `POST /api/system/reset-demo`.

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
bills       GET  /  POST /  GET /:id  POST /:id/discount|/split|/pay|/refund|/void|/orders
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
```

**Real-time (Socket.IO):** clients in room `staff` receive `notification`,
`notification:count`, `order:update`, `orders:changed`, `table:update`,
`table:request`. Customer pages `emit('subscribe:table', {token})` and receive
`order:update` for their table only (secret-token scoped).

---

## Key workflows

**Customer:** scan QR → menu opens with table pre-selected → browse/search/filter →
customise (size/add-ons/instructions) → cart → optional name/phone → place order →
live status timeline (New → Accepted → Preparing → Ready → Served → Completed) →
call waiter / request bill anytime → rate the order → cashier settles → table frees.

**Staff:** login → (admin) create tables & print QRs, manage menu → orders arrive
live on the KDS with sound → kitchen advances statuses → waiter serves → customer
requests bill → cashier generates merged invoice, applies coupon, takes split
payments → paid ⇒ orders completed, **inventory auto-deducted from recipes**,
loyalty points credited, session closed, table available → reports reflect everything.

---

## Testing

Automated headless UI smoke test (walks every page, places an order, fails on any
JS console error):

```bash
cd uitest            # sibling folder with playwright-core + chromium
node smoke.js <table-token>
```

Manual API checks (server must be running):

```bash
curl -s localhost:3001/api/health
curl -s -X POST localhost:3001/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@aromacafe.com","password":"admin123"}'
```

---

## Deployment — free hosting with Firebase

The whole app runs on **free tiers**: Cloud Firestore + Firebase Storage (Firebase
**Spark** plan — free, no billing, no credit card) for the database, and a free app
host for the Express + Socket.IO server. The server uses the **Admin SDK** and talks
to Firestore directly, so **no client ever holds Firebase credentials** and the
Firestore/Storage security rules stay in production/deny-all mode.

👉 **Full step-by-step walkthrough: [`DEPLOY-FREE.md`](./DEPLOY-FREE.md).** It covers
both free hosts:

| Free host | Plan | Notes |
|---|---|---|
| **Render** (easiest, no card) | `free` | One-click blueprint via `render.yaml`. Service sleeps after ~15 min idle (~50 s cold start). |
| **Google Cloud Run** (best free tier, Mumbai `asia-south1`) | 2M req/mo, scales to zero | Deploy with an attached service account — **no key file needed**. |

> **Correction to older docs:** Firebase **Spark** (free) is enough for Firestore +
> Storage — you do **not** need the Blaze plan for this app. Cloud Run's free tier
> needs a billing account *enabled* but costs **$0** within the free quota.

**Two security files ship with the repo** (`firestore.rules` / `storage.rules`, wired
through `firebase.json`). After creating your Firebase project, lock the database down:

```bash
# from the repo root, after `firebase login` and `firebase use --add <your-project>`
firebase deploy --only firestore:rules,storage
```

### Docker / any host

The `Dockerfile` builds the React frontend and runs the pure-JS Node server (no native
modules, no volumes). It needs the Firebase env vars at runtime:

```bash
docker build -t cafe-qr .
docker run -p 3001:3001 \
  -e FIREBASE_PROJECT_ID=... -e FIREBASE_STORAGE_BUCKET=... \
  -e GOOGLE_APPLICATION_CREDENTIALS='<paste service-account JSON>' \
  cafe-qr
```

> **Fly.io** (`fly.toml`) is included for completeness but is **paid only** now —
> its free tier was retired. Prefer Render or Cloud Run for free hosting.

### Production checklist

1. `npm run build` in `client/`, then run `server/` with `npm start` (or PM2/forever).
2. Set `PUBLIC_URL=https://your-domain` **before** printing QR codes so they encode
   the public origin.
3. Set a strong `JWT_SECRET`, `NODE_ENV=production`.
4. Terminate TLS (nginx/caddy) in front; proxy `/`, `/socket.io` (WebSocket!), and
   `/uploads` to the app port.
5. Schedule backups: `GET /api/system/backup` downloads a JSON export (or enable
   Firestore scheduled backups in the Firebase Console).
6. Dish/logo uploads go to Firebase Storage when a bucket is configured
   (`FIREBASE_STORAGE_BUCKET`), with a local-disk fallback for development.

## Security highlights

* bcrypt password hashing (cost 10) · JWT bearer auth · role gate on **every** mutating endpoint
* Firestore access is server-side only (Admin SDK; production-mode deny-all rules, IAM-secured) · JSON body limits · upload MIME/size filters
* Table identification requires an unguessable ≥128-bit secret token (regenerable = instant revocation)
* Refunds require manager+ · voids & manual discounts audited · full activity log · payment references stored

---

### License
MIT — built as a complete reference implementation.
