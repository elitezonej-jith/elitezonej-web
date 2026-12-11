import "server-only";
import { timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";

/**
 * Auth for /api/cron/* triggers: `Authorization: Bearer <CRON_SECRET>`.
 * "disabled" when CRON_SECRET is unset/short — callers answer 404 so the
 * endpoint is invisible.
 */
export function cronAuth(req: NextRequest): "ok" | "disabled" | "unauthorized" {
  const secret = process.env.CRON_SECRET ?? "";
  if (secret.length < 16) return "disabled";
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want) ? "ok" : "unauthorized";
}
