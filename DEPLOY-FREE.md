# 🚀 Deploy Cafe QR as a FREE online demo

The app has two parts that both have genuinely free tiers:

| Part | Free service | Free allowance |
|---|---|---|
| **Database + file storage** | Firebase **Spark** plan (Firestore + Storage) | 50K reads/day, 20K writes/day, 1 GB storage — plenty for a demo |
| **App server** (Express + Socket.IO + built React UI) | **Render free tier** *or* **Google Cloud Run free tier** | Render: 750 hrs/month (sleeps when idle) · Cloud Run: 2M requests/month, scales to zero |

> **Recommended for the easiest demo: Render** (one-click blueprint, no credit card).
> **Recommended for the best free tier + India latency: Cloud Run** in `asia-south1` (Mumbai).
> Both paths are below. Pick one.

---

## Step 0 — Create the free Firebase project (needed for both paths)

1. Go to [console.firebase.google.com](https://console.firebase.google.com) → **Add project** → name it e.g. `cafe-qr-demo`. (Spark plan = free, no billing needed.)
2. Left menu → **Build → Firestore Database → Create database** → Production mode → region `asia-south1 (Mumbai)` → Create.
3. Left menu → **Build → Storage → Get started** → Production mode → Create. (Note the bucket name, e.g. `cafe-qr-demo.firebasestorage.app`.)
4. **Project settings (gear icon) → Service accounts → Generate new private key** → download the JSON. ⚠️ **Never commit this file to git.**
5. Put the key at `server/secrets/firebase-admin.json` **on your local machine only** (that folder is git-ignored).

## Step 1 — Seed the demo data (once, from your machine)

```bash
cd server
npm install
npm run seed          # creates menu, tables, staff, 30 days of demo orders
npm run test:firebase # sanity-check the Firestore connection
```

This writes directly into your cloud Firestore. Demo logins (password `admin123`):
`admin@aromacafe.com`, `owner@aromacafe.com`, `manager@aromacafe.com`,
`waiter@aromacafe.com`, `kitchen@aromacafe.com`, `cashier@aromacafe.com`.

---

## Option A — Render free tier (easiest, one click)

The repo's `render.yaml` is already set up for this.

1. Push this repo to GitHub (if not already).
2. [dashboard.render.com](https://dashboard.render.com) → **New → Blueprint** → select this repo → Render reads `render.yaml` and creates the service.
3. Wait for the first build (~3–5 min). The app will fail to connect to Firestore until you add the Firebase env vars — that's expected.
4. In the Render dashboard → your service → **Environment** → add:
   - `FIREBASE_PROJECT_ID` = your project id (e.g. `cafe-qr-demo`)
   - `FIREBASE_STORAGE_BUCKET` = your bucket (e.g. `cafe-qr-demo.firebasestorage.app`)
   - `GOOGLE_APPLICATION_CREDENTIALS` = paste the **entire service-account JSON** (the firebase-admin SDK accepts the JSON string directly — no key file needed)
5. **Manual Deploy → Deploy latest commit.**
6. Open your URL (e.g. `https://cafe-qr.onrender.com`) → log in as `admin@aromacafe.com` / `admin123`.
7. Set `PUBLIC_URL` to that same URL in Environment (so QR codes encode the public domain), redeploy once more, then print QRs from **Tables & QR**.

**Free-tier caveats:** the service sleeps after ~15 min idle → first visit takes ~50 s to wake. No persistent disk — new uploads go to Firebase Storage (configured above); the demo dish photos are committed in the repo so they always work.

---

## Option B — Google Cloud Run free tier (best free tier, Mumbai region)

Cloud Run's free tier (2M requests/month) covers a demo at **$0**, and the server uses the attached service account — **no key file needed at all**.

```bash
# 0) One-time: create a project + enable billing (free tier = $0 within limits)
#    console.cloud.google.com → New Project → Billing → enable billing

PROJECT=cafe-qr-demo
REGION=asia-south1            # Mumbai — low latency for India
SA=cafe-qr@$PROJECT.iam.gserviceaccount.com

# 1) Dedicated service account with just the access it needs
gcloud iam service-accounts create cafe-qr --project=$PROJECT
gcloud projects add-iam-policy-binding $PROJECT \
  --member="serviceAccount:$SA" --role="roles/datastore.user"
gcloud projects add-iam-policy-binding $PROJECT \
  --member="serviceAccount:$SA" --role="roles/storage.objectAdmin"

# 2) Deploy (builds the Dockerfile, serves API + UI + Socket.IO on port 3001)
gcloud run deploy cafe-qr --source . --region $REGION --port 3001 \
  --allow-unauthenticated --max-instances=1 \
  --service-account=$SA \
  --set-env-vars FIREBASE_PROJECT_ID=$PROJECT,JWT_SECRET=$(openssl rand -hex 32),PUBLIC_URL=https://cafe-qr-xxxxx-uc.a.run.app
```

> ⚠️ `--max-instances=1` is **required** — Socket.IO needs one long-lived instance.
> Replace `PUBLIC_URL` with the URL printed after deploy, then redeploy once so QR codes encode the right domain.

---

## After deploy — share the demo

- **Staff login:** `https://<your-domain>` → `admin@aromacafe.com` / `admin123`
- **Customer view:** Tables & QR → pick a table → **QR Code** → open `https://<your-domain>/#/t/<token>` (or scan the printed QR)
- **Refresh the demo anytime:** Settings → System → **Reset demo data** regenerates 30 days of fresh demo history (menu/staff/settings are kept).

## Deploy your own copy (fork owners & collaborators)

If you received this repo through a pull request, a fork, or as a collaborator and
want your **own** live link (instead of reusing the original deployer's URL):

1. Complete **Step 0** above to create your own free Firebase **Spark** project
   (Firestore + Storage). The database is per-project, so you start with an empty
   cafe — run `npm run seed` (Step 1) to populate 30 days of demo data.
2. Pick **Option A (Render)** or **Option B (Cloud Run)** and follow it verbatim.
   Every file the deploy needs (`render.yaml`, `firebase.json`, `firestore.rules`,
   `storage.rules`) is already in this repo, so no extra setup is required.
3. Paste your three Firebase env vars (`FIREBASE_PROJECT_ID`,
   `FIREBASE_STORAGE_BUCKET`, `GOOGLE_APPLICATION_CREDENTIALS`) into the host,
   deploy once, then set `PUBLIC_URL` and redeploy so QR codes encode your domain.

You do **not** need the original deployer's credentials — the Firebase connection is
defined by config in the repo; only the secrets live in your own hosting dashboard.

## Security checklist before sharing publicly

- [ ] `JWT_SECRET` is a strong random value (Render auto-generates it; Cloud Run command above does too)
- [ ] Service-account key is **not** in git (`server/secrets/` is git-ignored — verify with `git status`)
- [ ] Firestore rules stay in production/deny-all mode (the server uses the Admin SDK, so clients never touch Firestore directly)
- [ ] Change the demo passwords if you share the link beyond friends
