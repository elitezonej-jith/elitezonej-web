# Elite Zone J — Handoff for the Deployment Engineer

One Next.js 16 app serves the **storefront** and a **single operations console**
(`/studio`). The old separate Admin panel is gone; `/admin/*` permanently
redirects (308) to the matching `/studio/*` page.

## 1. Run it locally

```bash
npm ci
npm run dev                  # http://localhost:3000   (SQLite file: data/admin.db, auto-created + seeded)
# or containerised:
docker compose up --build    # http://localhost:3000   (data in named volumes)
```

Console login: `http://localhost:3000/studio/login`

| Role  | Email                  | Example password | Sees |
|-------|------------------------|------------------|------|
| Owner | `admin@elitezonej.com`  | `Admin@123`      | Everything: **Finance**, **Team**, task assignment, offers & flash sales, brand settings, activity log |
| Staff | `studio@elitezonej.com` | `Studio@123`     | Day-to-day floor: **My tasks**, inventory/stock, products, categories, banners, notices, homepage, media, orders (no revenue), bespoke leads, customers |

These are **example passwords created on first boot only**. Override with
`ADMIN_BOOTSTRAP_PASSWORD` / `STAFF_BOOTSTRAP_PASSWORD` before the first start,
or reset them in the console (Owner → **Team** → Reset). Change them before
anything is public.

## 2. What changed (this branch: `feat/unified-console`)

- **One console, two views.** One login page, one session cookie. Role decides the
  nav *and* is enforced server-side on every owner-only page/action
  (`requireRole("owner")` → staff are redirected to `/studio?denied=1`).
- **Owner-only (new):** `/studio/finance` (order value, collected vs awaiting
  payment, AOV, GST, discounts, cancellations, stock value, daily chart, top
  products, coupon usage), `/studio/team` (add/remove people, promote/demote,
  reset passwords), task creation/assignment.
- **Tasks (new):** owner creates and assigns jobs ("restock X sizes 40/42") →
  staff see only their own under **My tasks**, jump to Inventory, add a note and
  mark done. Staff cannot cancel, reassign or see others' tasks. Every stock
  change is written to the activity log (who, which size, new quantity).
- **Storefront sync:** every console write already busts the storefront caches
  (`bustProducts / bustInventory / bustCategories / bustSettings`) and revalidates
  affected paths. Verified end to end (see §5).
- Removed: `app/admin/**` (pages, styles, login). Its shared server actions moved to
  `app/studio/actions/{bookings,settings,team}.ts`. Stale doc references to
  `/admin` in `docs/` and `AGENTS.md` should be updated.

## 3. Architecture in one minute

- Data access: `lib/admin/repos/*` → `sql` client in `lib/admin/db.ts`
  (driver-agnostic: SQLite now, Postgres via `DB_DRIVER=postgres`).
- Auth: bcrypt + DB-backed sessions (`ezj_admin_session`, 30 days, httpOnly).
  No middleware auth; each page calls its own guard.
- New table `tasks`: SQLite creates it lazily in `lib/admin/repos/tasks.ts`
  (so ring-fenced `db.ts` was not touched). **Postgres: `migrations/0013_tasks.sql`.**
- Ring-fenced files (payments, checkout, orders repo, `db.ts`) were **not modified**.

## 4. Moving to production (your part)

1. **Database.** Provision pooled Postgres. Set `DB_DRIVER=postgres`, `DATABASE_URL`.
   `node db/migrate.mjs` (applies `migrations/0001…0013`). Seed owner via
   `SEED_OWNER_EMAIL/PASSWORD` + `node db/seed.mjs`; use `db/import-from-sqlite.mjs`
   to carry the local data over. Follow `docs/postgres-migration-plan.md`.
   Note `lib/db/sql.ts` is the dormant Postgres adapter — activating it is the
   approved migration task; run `node db/verify.mjs` afterwards.
2. **Secrets.** `CHECKOUT_TOKEN_SECRET` (≥16 chars, stable), Razorpay keys +
   `RAZORPAY_WEBHOOK_SECRET`, Firebase (phone OTP), Resend. Template: `.env.example`.
   `NEXT_PUBLIC_RAZORPAY_KEY_ID` is a **build arg**.
3. **Image.** `docker build -t elitezonej .` (multi-stage, node 22, non-root,
   healthcheck). Needs persistent volumes for `/app/data` (only while on SQLite)
   and `/app/public/uploads` — or move uploads to Vercel Blob / object storage.
4. **Proxy/TLS** in front (port 3000). Rate limiting is in-memory per instance:
   move to Redis/edge if you run more than one replica (also the login limiter).
5. **Serverless caution.** On Vercel without Postgres the DB is in-memory and live
   payments are disabled by design (`isEphemeralPersistence()`). Do not go live there
   without `DB_DRIVER=postgres`.
6. **Rotate** both example passwords; delete the `studio@` / `admin@` defaults if
   real accounts are created (`ensureDefaultAdmin` recreates them only if absent
   when *both* are missing — remove the seed logic or env-gate it for prod).
7. Webhook URL for Razorpay: `/api/webhooks/razorpay`.

## 5. Verification performed (local, `next dev`, real browser)

| Check | Result |
|---|---|
| `npx tsc --noEmit` | 0 errors before, 0 after |
| `npm run build` | passes; new routes `/studio/{tasks,tasks/[id],finance,team}` compiled |
| `/admin/orders` → `/studio/orders` | 308 redirect |
| Owner login → sees Finance, Team, Offers, Flash sales | ✅ |
| Staff login → nav has none of those; `/studio/finance`, `/team`, `/tasks/1`, `/offers`, `/flash-sales` all redirect to `/studio?denied=1` | ✅ |
| Owner creates task assigned to staff → appears in staff **My tasks** (badge count) | ✅ |
| Staff edits stock (Heritage suit, size 40: 6→25) → persisted, audit entry shown to owner | ✅ |
| Staff marks task done with note → owner sees note + finished date | ✅ |
| Owner adds product → live on storefront (PDP 200, in `/collection`) | ✅ |
| Owner edits price → storefront shows new price | ✅ |
| Owner deletes product → PDP 404, gone from collection | ✅ |
| Owner adds category → appears in storefront nav; deletes → gone | ✅ |
| Finance page renders with seeded orders (all `pending`, so Collected = ₹0 — expected) | ✅ |

**Not verified:** `docker compose up --build` (Docker Desktop engine was not running
on this machine — `docker-compose.yml` is untested), live Razorpay payments,
image upload via the console, Postgres mode, mobile layout of the new pages.
Screenshots: `docs/console-owner-dashboard.png`, `docs/console-owner-finance.png`.

## 6. Known gaps / suggestions

- Staff can still delete products/categories (existing behaviour, not restricted).
  Say if staff should be limited to stock + edit only.
- Tasks do not *grant* permissions; staff capability is role-wide, tasks are workflow.
- `docs/auth-and-roles.md`, `AGENTS.md`, `agent.md` still describe Admin as a
  separate surface.
- Finance "Collected" only counts `payment_status='paid'`; walk-in orders follow the
  flag set at creation.

## 7. Sync audit fixes (second commit on this branch)

Found by an end-to-end owner-console → storefront test against a production build:
- **Notices now render** (scroll ticker + popup) from the shared `<Header/>`; notice edits revalidate the whole site layout.
- **Product page respects stock:** a size set to 0 is disabled and JSON-LD reports `OutOfStock`.
- **Banners** can't be published/scheduled without an image (drafts still allowed).
- **Settings:** fields the storefront does not read yet are labelled "not shown on the storefront yet".
- **Catalogue cap** raised 500 → 5000 with a console warning when hit. **Still open:** `/collection` ships the whole catalogue to the browser; add server-side pagination before the catalogue grows large.
- `bustProducts()` / `bustSettings()` now also bust the homepage cache tag, so new admin actions cannot leave the homepage stale.
