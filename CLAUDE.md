@AGENTS.md

# Elite Zone J — project context

Bespoke-tailoring e-commerce site: public storefront + one role-based
operations console (`/studio`, owner/staff), in a single Next.js app.

## Stack (exact versions in use)
- Next.js **16.5.1** (non-standard build — see AGENTS.md), React **19.2.4**
- TypeScript ^5, **strict mode on**; `@/*` → project root
- PostgreSQL only, via `postgres` (postgres.js) ^3 — schema in `migrations/`
- Zod ^4 (server-side validation only), bcryptjs ^3, @dnd-kit ^6 (drag-and-drop ordering)
- Razorpay payments via raw `fetch` — there is **no `razorpay` npm package**
- No Tailwind (CSS tokens — see AGENTS.md). No test/lint runner configured.

## Commands
    npm run dev          # next dev
    npm run build        # next build
    npm start            # next start
    npx tsc --noEmit     # the ONLY typecheck — run before/after every change (npm run typecheck)
    npm run db:migrate   # apply migrations/*.sql (needs DATABASE_URL)
    npm run db:seed      # owner from SEED_OWNER_* + baseline data (-- --demo for fake orders, dev only)

## Hard constraints (details + file list in AGENTS.md)
1. Payments/orders/persistence are **ring-fenced** — do not refactor without
   explicit approval.
2. PostgreSQL is the only database. Live payments stay disabled unless the
   migrated DB is reachable (`isDurablePersistence()`, fail-closed) — by design.
3. Every authenticated page and action must call its own `requireUser()` /
   `requireRole()` / `requireCustomer()` guard — `proxy.ts` only checks that a
   session cookie exists.

## Top "don't do this"
- Don't add Tailwind or hardcode colours/spacing — use `var(--token)`.
- Don't write Next.js code from memory — read `node_modules/next/dist/docs/`.
- Don't trust client-supplied prices — pricing is recomputed in
  `lib/storefront/checkout.ts`.
- Don't claim success without `npx tsc --noEmit` output (before/after counts).
