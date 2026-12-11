# syntax=docker/dockerfile:1.10

###############################################################################
# Elite Zone J — production container
#
# One Next.js 16 app (storefront + /studio console). Database: PostgreSQL only.
#
# Stages
#   deps    – npm ci
#   tools   – source + node_modules, NO Next build. Runs migrations / seed
#             against a brand-new database before the first app build:
#               docker build --target tools -t elitezonej-tools .
#               docker run --rm --env-file .env.production elitezonej-tools npm run db:setup
#   builder – `next build`. The homepage is prerendered (ISR), so the build
#             must reach a MIGRATED database. DATABASE_URL is passed as a
#             BuildKit secret, so it never lands in an image layer:
#               docker build --secret id=database_url,env=DATABASE_URL \
#                 --build-arg NEXT_PUBLIC_RAZORPAY_KEY_ID=rzp_live_xxx \
#                 -t elitezonej:latest .
#   runner  – `next start` on port 3000, non-root.
#
# See DEPLOY.md for the full sequence.
###############################################################################

ARG NODE_VERSION=22-bookworm-slim

# ---------------------------------------------------------------------------
FROM node:${NODE_VERSION} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# ---------------------------------------------------------------------------
FROM node:${NODE_VERSION} AS tools
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
USER node
CMD ["npm", "run", "db:migrate"]

# ---------------------------------------------------------------------------
FROM node:${NODE_VERSION} AS builder
WORKDIR /app

# NEXT_PUBLIC_* values are inlined into the browser bundle at build time.
ARG NEXT_PUBLIC_RAZORPAY_KEY_ID=""
ARG NEXT_PUBLIC_SITE_URL=""
ARG NEXT_PUBLIC_FIREBASE_API_KEY=""
ARG NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=""
ARG NEXT_PUBLIC_FIREBASE_PROJECT_ID=""
ARG NEXT_PUBLIC_FIREBASE_APP_ID=""
ENV NEXT_PUBLIC_RAZORPAY_KEY_ID=${NEXT_PUBLIC_RAZORPAY_KEY_ID} \
    NEXT_PUBLIC_SITE_URL=${NEXT_PUBLIC_SITE_URL} \
    NEXT_PUBLIC_FIREBASE_API_KEY=${NEXT_PUBLIC_FIREBASE_API_KEY} \
    NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=${NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN} \
    NEXT_PUBLIC_FIREBASE_PROJECT_ID=${NEXT_PUBLIC_FIREBASE_PROJECT_ID} \
    NEXT_PUBLIC_FIREBASE_APP_ID=${NEXT_PUBLIC_FIREBASE_APP_ID} \
    NEXT_TELEMETRY_DISABLED=1

COPY --from=deps /app/node_modules ./node_modules
COPY . .

RUN --mount=type=secret,id=database_url,env=DATABASE_URL \
    test -n "$DATABASE_URL" || (echo "ERROR: build needs --secret id=database_url (a migrated Postgres database)"; exit 1) \
    && npm run build

# ---------------------------------------------------------------------------
# `next start` over the full tree (not the standalone bundle) so the same
# image can also run `npm run db:migrate` / `db:seed` as one-off commands.
FROM node:${NODE_VERSION} AS runner
WORKDIR /app

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0

COPY --from=builder /app ./

# Writable at runtime: ISR/fetch cache, and uploaded photos (UPLOAD_DIR,
# served at /media/...). Mount a persistent volume on /app/storage.
ENV UPLOAD_DIR=/app/storage
RUN mkdir -p /app/storage /app/.next/cache \
    && chown -R node:node /app/storage /app/.next/cache

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://localhost:'+(process.env.PORT||3000)+'/api/keep-warm').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["npm", "start"]
