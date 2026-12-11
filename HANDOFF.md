# Elite Zone J — Handoff for the Deployment Engineer

One Next.js 16 app serves the **storefront** and a **single operations console**
(`/studio`). The old separate Admin panel is gone; `/admin/*` permanently
redirects (308) to the matching `/studio/*` page.

## 1. Run it locally

PostgreSQL only — see README.md "Quick start" (create DB → `.env.local` →
`npm run db:migrate` → `npm run db:seed -- --demo` → `npm run dev`).
Console login: `http://localhost:3000/studio/login` with the
`SEED_OWNER_EMAIL` / `SEED_OWNER_PASSWORD` you seeded (optional staff account
via `SEED_STAFF_*`). There are **no built-in default accounts or passwords**.

## 2. Console overview (merged from `feat/unified-console`)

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

- Data access: `lib/admin/repos/*` → `sql` client in `lib/admin/db.ts` →
  postgres.js (`lib/db/sql.ts`). Schema: `migrations/0001…0015`.
- Auth: bcrypt + DB-backed sessions (`ezj_admin_session`, 30 days, httpOnly).
  `proxy.ts` only checks cookie presence; each page/action calls its own guard.

## 4. Moving to production

Follow **DEPLOY.md**. In short: `npm run db:migrate` against the target DB,
seed the owner (`SEED_OWNER_*`), set `CHECKOUT_TOKEN_SECRET` + Razorpay +
Firebase + Resend, build with the DB reachable, run one instance. The server
refuses to start in production with missing required settings
(`instrumentation.ts`). Razorpay webhook: `/api/webhooks/razorpay`.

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

## 8. December 2026 — production hardening (branch `feat/postgres-only`)

- PostgreSQL only (SQLite removed). Migrations 0014–0018 (0018 = query indexes: foreign keys, LOWER(email), trigram indexes for console search). Seed requires `SEED_OWNER_*`; no default passwords.
- India time everywhere (DB session `Asia/Kolkata`, `lib/time.ts`).
- One app instance by design (see DEPLOY.md "Single-server design").
- Order emails via a transactional outbox (`email_outbox` + trigger, worker in `lib/email/`).
- `/collection` paginated in SQL (24 per page, URL params). Search runs on a Postgres full-text and trigram index.
- Staff: edit + stock only. Create, delete, duplicate and publish of products and categories, and the category-filter editor, are owner-only.
- Customers: Google sign-in; set or change a password from the account page (signs out other devices).
- Security: CSP and security headers, production startup config check, setup page off in production, guest-account takeover and OTP brute-force closed.

## 9. December 2026 — payment reconciliation and local photos (branch `fix/payments-and-photos`)

Found by auditing the live data (copy of Neon, 38 orders):
- **The Razorpay webhook never delivered a payment event** on the live site (only the setup ping). Orders paid by shoppers who closed the tab stayed "pending". Now: a reconciliation sweep (`lib/storefront/payments/reconcile.ts`, every 5 min) asks Razorpay about unconfirmed orders and settles them; Finance → Payment reconciliation lists anything that needs a human (including "webhook silent").
- **Simulated payment was live in production when keys were missing** (4 orders "paid" for free in June–July). Now refused in production; the server won't start without Razorpay keys unless `ALLOW_SANDBOX_PAYMENTS=1` (CI/local only).
- **A late "captured" event could re-mark a refunded order as paid.** `fulfilOrderPaid` now only settles pending/failed, not-cancelled orders; money for an order cancelled before payment is refunded automatically.
- **Walk-in sales never reduced stock** (SQLite-only `MAX(0, …)` failed on Postgres and was swallowed). Walk-ins now run in one transaction, get a payment record, and edits move stock/totals/payment.
- **Refunds:** partial refunds add up (`payments.refunded_paise`, `payment_refunds`); owner can refund from the order page; cancelling a paid order refunds it first.
- **Confirming an order with a sold-out line** used to commit the earlier lines' stock deduction; it now rolls back.
- Finance: "Collected" counts all money held, "Awaiting payment" only pending, new "Refunded" tile.
- Migration 0019 backfills payment rows for walk-ins and recomputes customer totals.

Photos: uploads now go to local disk (`UPLOAD_DIR`, served at `/media/...`) — files written to `public/` after a build are not served by `next start`. All 2,726 existing photos are still only in the Vercel Blob store, which is **suspended**; `npm run photos:mirror` copies them once it is reactivated (see DEPLOY.md).
