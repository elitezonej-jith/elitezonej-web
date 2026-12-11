<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version (Next.js 16.5.x) has breaking changes — APIs, conventions, and
file structure may all differ from your training data. Read the relevant guide
in `node_modules/next/dist/docs/` before writing any Next.js code. Heed
deprecation notices.
<!-- END:nextjs-agent-rules -->

# Working in this codebase

## Styling — there is NO Tailwind
Styling is plain global CSS + CSS custom properties (design tokens). No Tailwind,
no CSS Modules, no utility classes.
- Design tokens live in `app/globals.css` (`:root` block: `--accent`, `--ink`,
  `--paper`, `--s-*` spacing scale, `--t-*` type scale). This is the single
  source of truth — reference tokens (`var(--accent)`), never hardcode values.
- Per-surface stylesheets: `app/styles/*.css` (storefront),
  `app/studio/styles/studio.css` (console, namespaced `.stu-*`). Keep the namespaces.

## Three surfaces, one app (code lives in `app/`, not `src/`)
- **Public storefront** — `app/` root + `/cart`, `/collection`, `/products`,
  `/checkout`, `/account`, `/login`, `/signup`, `/wishlist`, `/bespoke`.
  Customer session or public.
- **Console** — `app/studio/`. One role-based operations console (the old
  separate Admin panel was merged in; `app/admin/` no longer exists).
  One login (`/studio/login`), one session cookie (`ezj_admin_session`).
  Roles `owner`/`staff`: owner sees everything (Finance, Team, task
  assignment, offers, flash sales, settings); staff see their own tasks and
  day-to-day pages. `proxy.ts` 308-redirects every `/admin/*` URL to `/studio/*`.
- API routes: `app/api/studio/` (upload, category-filters), `app/api/webhooks/razorpay/`,
  plus storefront helpers (`img`, `search`, `reviews/eligibility`, `keep-warm`, `cron/email-outbox`).
- Server actions: `app/**/actions/` and `app/**/actions.ts` (marked
  `"use server"`). Data access goes through `lib/admin/repos/*` (`server-only`; go through the
  `sql` client in `lib/admin/db.ts`; PostgreSQL is the only database).
- Auth is two-layer. `proxy.ts` only checks that a session cookie exists
  (redirects to `/studio/login` or `/login`); it does NOT validate the session
  or role. Each page Server Component and server action must still call
  `requireUser()` / `requireRole("owner")` / `requireCustomer()` — that is the real
  enforcement. Add the guard to every new authenticated page and action.

## Ring-fenced: payments, orders, persistence (do NOT refactor without approval)
These files encode money-safety and security invariants. Do not restructure,
"clean up", or change their control flow without explicit user approval:
- `lib/admin/db.ts`, `lib/db/sql.ts` (Postgres client + durable-persistence gate)
- `lib/storefront/payments/` (Razorpay + durability gate)
- `lib/storefront/checkout.ts` (server-side pricing — never trust client prices)
- `lib/storefront/checkout-token.ts` (HMAC token closing the order-receipt IDOR)
- `app/checkout/actions.ts`
- `app/api/webhooks/razorpay/route.ts` (idempotent; reconciles amount)
- `lib/admin/repos/orders.ts`, `repos/payments.ts`, `repos/webhook-events.ts`

Database: **PostgreSQL only** (no SQLite / in-memory fallback). Schema changes
go in a new `migrations/NNNN_name.sql` (idempotent, `BEGIN/COMMIT`, records
itself in `schema_migrations`); never edit an applied migration. `npm run
db:migrate` / `db:seed` — see DEPLOY.md. Live payments are only taken when
`isDurablePersistence()` confirms the migrated database is reachable
(fail-closed) — that gate is by design, do not remove it. Timestamps come back
from `sql` as ISO strings; BIGINT ids may be strings — wrap in `Number()`.

## Performance rules (the storefront must stay fast on phones)
CI runs Lighthouse (mobile) on every pull request and fails below the budget
in `lighthouserc.json`. Background: docs/performance-strategy.md. Do not:
- Pass large data from a server component into every page. Anything only
  some visitors need (e.g. the search index) is fetched on demand from an
  API route (e.g. `/api/search`, `/api/reviews/eligibility`).
- Call React state setters on every animation frame. Write per-frame values
  to a CSS variable on a ref instead.
- Run `requestAnimationFrame`/`setInterval` loops while the element is off
  screen or the tab is hidden. Start/stop them from an IntersectionObserver.
- Add full-screen loaders, curtains or `loading.tsx` at the root. Navigation
  feedback is the thin `NavProgress` bar.
- Mark below-the-fold images `priority`; only the hero/LCP image is.
- Add `force-dynamic` or read `cookies()`/`headers()` in storefront pages
  (`/`, `/products/[slug]`). They are ISR-cached; per-visitor data is fetched
  client-side from an API route (see `/api/reviews/eligibility`).
- Serve photos at full size. Product images go through `next/image`, whose
  custom loader resizes them via `/api/img` (allowed widths in
  `lib/image-widths.ts`). Don't add `unoptimized` to `next.config.ts`.

## Verification gate (no "done" without evidence)
There is no test/lint/typecheck script. The real typecheck is:

    npx tsc --noEmit

Run it before and after your change. Report the error count before and after.
Never claim work is complete, fixed, or passing without showing this output.
TypeScript strict mode is on; `@/*` aliases the project root.

## Git workflow
When merging changes: always create a feature branch, commit there, switch back
to `master`, merge the branch, and push to origin. Never commit directly on
`master`.