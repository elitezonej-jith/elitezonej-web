# Elite Zone J

Bespoke tailoring and ready-to-wear e-commerce for Elite Zone J. A single
**Next.js 16** app serves:

- **Storefront**: home, collection, product pages, cart, checkout (Razorpay), customer account (email + password, email code, Google), wishlist, bespoke booking, size guide, search.
- **Console (`/studio`)**: one login, two roles.
  - **Owner** sees everything: Finance, Team, task assignment, offers, flash sales, settings, activity log. Only the owner creates, deletes, duplicates or publishes products and categories, and manages category filters.
  - **Staff** see their own tasks plus the day-to-day pages: inventory, products and categories (edit + stock only), banners, notices, homepage, media, orders (without revenue), bespoke leads, customers.
- **Order emails**: payment confirmation and shipping email to the customer, new-order alert to the shop. Sent through a database outbox with retries (`lib/email/outbox.ts`).
- **Time**: everything is in India time (`lib/time.ts`).

Data lives in **PostgreSQL** only.

> This is **not** the Next.js in your training data: 16.x has breaking
> changes. Read `node_modules/next/dist/docs/` before writing Next code, and
> read `AGENTS.md` for project rules (ring-fenced payment files, CSS tokens,
> performance budget, auth guards).

---

## Stack

| Layer | Choice |
|---|---|
| Framework | Next.js 16.5 (App Router, `proxy.ts`, server actions, ISR), React 19.2, TypeScript (strict) |
| Database | PostgreSQL via `postgres` (postgres.js). Schema in `migrations/*.sql` |
| Styling | Plain CSS + design tokens in `app/globals.css` (no Tailwind) |
| Validation | Zod 4 (server side) |
| Auth | Console and customers: bcrypt + DB-backed sessions. Customers also sign in by email code (Resend) or Google (Firebase Auth) |
| Payments | Razorpay over raw `fetch` + HMAC verification, idempotent webhook |
| Images | `next/image` with a custom loader → `/api/img` (sharp). Uploads to Vercel Blob or local disk |
| CI | GitHub Actions: typecheck + Lighthouse mobile budget, against a Postgres service |

---

## Quick start (local)

Needs Node 22+ and a PostgreSQL 16 server (`brew install postgresql@16 && brew services start postgresql@16`).

```bash
npm ci

# 1. database + role (once)
psql -d postgres -c "CREATE ROLE ezj_app LOGIN PASSWORD 'choose-one'" \
                 -c "CREATE DATABASE elitezonej OWNER ezj_app"

# 2. config
cp .env.example .env.local
#    set DATABASE_URL=postgres://ezj_app:choose-one@localhost:5432/elitezonej
#    set CHECKOUT_TOKEN_SECRET, SEED_OWNER_EMAIL, SEED_OWNER_PASSWORD

# 3. schema + data
set -a; . ./.env.local; set +a
npm run db:migrate
npm run db:seed -- --demo        # --demo adds sample customers/orders (dev only)

# 4. run
npm run dev                      # http://localhost:3000  ·  console: /studio/login
```

Without Razorpay keys, checkout runs in **offline mode**: orders are saved as `pending`. Firebase and Resend are optional locally. Without them, Google sign-in, phone verification and email codes are unavailable.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` / `build` / `start` | Next.js dev server / production build / production server |
| `npm run typecheck` | `tsc --noEmit`, the project's only static check |
| `npm run db:migrate` | Apply `migrations/*.sql` in order (forward-only, idempotent) |
| `npm run db:seed` | First owner (from env), settings, catalogue and homepage if empty. `-- --demo` adds fake orders (refused in production) |
| `npm run db:setup` | migrate + seed |
| `npm run db:verify` | Postgres behaviour checks (temp tables only; safe) |

## Layout

```
app/                 storefront routes, app/studio (console), app/api (img, webhooks, search, cron…)
  studio/actions/    console server actions (each calls requireUser / requireRole)
lib/admin/db.ts      the `sql` client every repo uses (get / all / run / tx)
lib/admin/repos/     all SQL lives here
lib/db/sql.ts        postgres.js connection (pool, UTC session, ISO timestamps)
lib/storefront/      pricing (checkout.ts), payments/, sessions, catalogue (server-side pagination)
lib/email/           Resend client, order templates, outbox worker + scheduler
lib/time.ts          India-time formatting / day helpers (client + server)
migrations/          schema, one file per change: NNNN_name.sql
db/                  migrate.mjs, seed.ts (+ seed-data.ts), verify.mjs
instrumentation.ts   production startup config check (lib/env-check.ts)
proxy.ts             cookie-presence gate + /admin → /studio redirects
```

## Making changes

- **Schema change**: add `migrations/NNNN_name.sql` (wrap in `BEGIN/COMMIT`, use `IF NOT EXISTS`, insert into `schema_migrations`), then update the repo and types. Never edit an applied migration.
- **New page or action**: server component reads through a repo. Every authenticated page and action calls its own guard (`requireUser`, `requireRole("owner")`, `requireCustomer`), because `proxy.ts` only checks that a cookie exists.
- **SQL**: positional `?` placeholders; `… RETURNING id` for new ids. Timestamps come back as ISO strings; BIGINT ids may come back as strings, so wrap them in `Number()`.
- **Before you finish**: `npm run typecheck` and `npm run build`.

## Deploying

See **[DEPLOY.md](DEPLOY.md)** for Docker (self-hosted) and Vercel, environment variables, migrations and the cut-over from the current Vercel deployment. **[HANDOFF.md](HANDOFF.md)** summarises the console and what was verified.
