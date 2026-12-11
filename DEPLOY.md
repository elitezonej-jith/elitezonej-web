# Deploying Elite Zone J

One Next.js 16 application serves the storefront and the `/studio` console.
The **only database is PostgreSQL** (16+ recommended; Neon works). There is no
SQLite or in-memory mode.

Two supported targets:

- **A. Docker on your own server** (sections 1–6)
- **B. Vercel** (section 7)

Everything you need to configure is listed in `.env.example`.

---

## 0. Things that apply to every deployment

| Concern | What to know |
|---|---|
| Schema | `migrations/*.sql`, applied in order by `npm run db:migrate`. Forward-only and idempotent; safe to re-run. **Run it before every deploy.** |
| Seed | `npm run db:seed` creates the first owner (from `SEED_OWNER_EMAIL` / `SEED_OWNER_PASSWORD`, ≥ 10 chars, **no default**). It also adds the store settings and the `FIRST15` promo, plus the catalogue and homepage **only if those tables are empty**. Safe to re-run on a live database. `--demo` adds fake orders and is refused in production. |
| Build needs the DB | The homepage is prerendered (ISR), so `next build` must reach a **migrated** database. Run the migrations first. |
| Startup check | In production the server **refuses to start** without `DATABASE_URL` and a stable `CHECKOUT_TOKEN_SECRET` (≥ 16 chars), or with Razorpay only half-configured. Missing optional services (Resend, Firebase) are logged as warnings. |
| Live payments | Razorpay is used only when all three Razorpay keys are set **and** the database probe succeeds. Otherwise checkout runs in offline mode (orders saved as `pending`). |
| First console login | Created by the seed. `/studio/setup` (browser setup) is disabled in production unless `ALLOW_STUDIO_SETUP=1`. |
| Razorpay webhook | `https://<your-domain>/api/webhooks/razorpay`, using the secret in `RAZORPAY_WEBHOOK_SECRET`. |
| Uploads | Set `BLOB_READ_WRITE_TOKEN` to store images in Vercel Blob. Otherwise they go to `public/uploads` on disk, which then needs a persistent volume. |
| Instances | **Exactly one app instance** (deliberate decision). Rate limits, Next's page cache, the order-email worker and local uploads are per-process — see "Single-server design" below. |
| Time zone | All dates are India time (IST): console form times are read as IST, dashboards bucket by IST day. Stored values are absolute (`timestamptz`). |
| Order emails | Payment → customer confirmation + owner alert; shipping → customer email. Queued in `email_outbox` by a DB trigger and sent by an in-process worker every 30 s with retries. Needs `RESEND_API_KEY` + a verified `EMAIL_FROM`; owner alerts go to `ORDER_ALERT_EMAILS` (or the business email in settings). Failed rows: `SELECT * FROM email_outbox WHERE status <> 'sent'`. |
| Security headers | HSTS, nosniff, frame and referrer policy, and a Content-Security-Policy allowing only Razorpay, Firebase Auth and reCAPTCHA. Build with `CSP_REPORT_ONLY=1` for a report-only trial. |

---

## A. Docker on your own server

### 1. Prerequisites
- Docker 24+ with BuildKit (the default).
- A PostgreSQL database: managed (Neon, RDS, Cloud SQL…) or the bundled `db` service in `docker-compose.yml`.
- A reverse proxy for TLS (nginx / Caddy / Traefik) in front of port 3000.
- Build for the server's architecture: `--platform linux/amd64` when building on Apple Silicon for an x86 server.

### 2. Environment file
```bash
cp .env.example .env.production   # fill it in; never commit it
```
Minimum: `DATABASE_URL`, `CHECKOUT_TOKEN_SECRET`, `SEED_OWNER_EMAIL`, `SEED_OWNER_PASSWORD`.
Add Razorpay, Firebase and Resend keys when you have them.

### 3. Migrate + seed (before the first build)
The `tools` image stage holds only the source and dependencies, with no app build, so it can run before the database exists:
```bash
docker build --target tools -t elitezonej-tools .
docker run --rm --env-file .env.production elitezonej-tools npm run db:setup   # migrate + seed
```

### 4. Build the app image
`DATABASE_URL` is passed as a BuildKit **secret**, so it is never stored in an image layer. `NEXT_PUBLIC_*` values are compiled into the browser bundle, so pass them as build args.
```bash
set -a; . ./.env.production; set +a
docker build \
  --secret id=database_url,env=DATABASE_URL \
  --build-arg NEXT_PUBLIC_SITE_URL \
  --build-arg NEXT_PUBLIC_RAZORPAY_KEY_ID \
  --build-arg NEXT_PUBLIC_FIREBASE_API_KEY \
  --build-arg NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN \
  --build-arg NEXT_PUBLIC_FIREBASE_PROJECT_ID \
  --build-arg NEXT_PUBLIC_FIREBASE_APP_ID \
  -t elitezonej:latest .
```
If the database only accepts connections from the server, build on the server or add `--network host`.

### 5. Run
```bash
docker run -d --name elitezonej \
  -p 127.0.0.1:3000:3000 \
  --env-file .env.production \
  -e DATABASE_POOL_MAX=10 \
  -v ezj_uploads:/app/public/uploads \
  --restart unless-stopped \
  elitezonej:latest
```
- Health check: `GET /api/keep-warm` (also pings the database). See `docker ps` and `docker logs -f elitezonej`.
- Every later deploy: run `db:migrate` (step 3, or `docker exec elitezonej npm run db:migrate`), then rebuild and replace the container.

### 6. All-in-one with docker-compose (staging / small installs)
```bash
cp .env.example .env    # set POSTGRES_PASSWORD, BUILD_DATABASE_URL, SEED_OWNER_*, CHECKOUT_TOKEN_SECRET
docker compose up -d db
docker compose run --rm setup     # migrate + seed
docker compose build web          # reaches the db through 127.0.0.1:5432
docker compose up -d web          # http://localhost:3000
```
Data lives in the `ezj_pg` and `ezj_uploads` volumes. **Back up `ezj_pg`** with `pg_dump` on a schedule.

---

## B. Vercel

1. Add a Postgres database (Neon via the Vercel Marketplace). Set `DATABASE_URL` to the **pooled** URL for Production and Preview. Use a separate Neon branch for Preview.
2. Set the other variables from `.env.example` in Project → Settings → Environment Variables (`CHECKOUT_TOKEN_SECRET`, Razorpay, Firebase, Resend, `BLOB_READ_WRITE_TOKEN`, `NEXT_PUBLIC_*`).
3. Before deploying, migrate and seed from your machine using the **direct** (unpooled) URL:
   ```bash
   DATABASE_URL='<direct url>' npm run db:migrate
   DATABASE_URL='<direct url>' SEED_OWNER_EMAIL=… SEED_OWNER_PASSWORD=… npm run db:seed
   ```
4. Deploy. Uploads must use Blob on Vercel, because the filesystem is read-only.

---

## Moving the live site from Vercel to your own server

The data stays in Neon, so only the code moves.

1. Copy the env vars out of Vercel (`vercel env pull .env.production`). Keep the **same** `CHECKOUT_TOKEN_SECRET`, or existing order links stop working.
2. Run `npm run db:migrate` against Neon. It adds the new migrations (0014–0018) and skips the rest.
3. Build and run the container (steps 4–5) pointed at the same `DATABASE_URL`, then check it on its own URL.
4. Switch DNS. Never let both deployments take **real payments** at the same time. Move the Razorpay webhook URL with the DNS switch.

---

## Single-server design

The app is designed and supported to run as **one** container. Things that are per-process by design:

- Rate limits (login, signup, checkout, OTP, password) live in memory.
- Next.js's page and data cache. Console edits invalidate it immediately on that instance.
- The order-email worker. It is safe with several instances (rows are claimed with `SKIP LOCKED`), but it isn't needed.
- Local uploads (`public/uploads`), unless Blob is configured.

Scaling out later would need a shared rate-limit store (Redis), a shared Next cache handler, and Blob/S3 uploads. Vertical scaling (more CPU/RAM, `DATABASE_POOL_MAX`) is the intended path.

---

## Quick reference

| | |
|---|---|
| Port | 3000 |
| Node | 22 (Next.js 16 needs ≥ 20.9) |
| Migrate / seed | `npm run db:migrate` · `npm run db:seed` · `npm run db:setup` (both) |
| Health check | `GET /api/keep-warm` |
| Webhook | `POST /api/webhooks/razorpay` |
| Build-time vars | `NEXT_PUBLIC_*` and a DB reachable at build |
| Persist | the PostgreSQL database; `public/uploads` only when Blob is not used |
