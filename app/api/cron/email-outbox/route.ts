import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { processEmailOutbox } from "@/lib/email/outbox";

export const dynamic = "force-dynamic";

/**
 * Optional external trigger for the email outbox (uptime monitor / cron /
 * Vercel Schedules). Requires `Authorization: Bearer <CRON_SECRET>`; returns
 * 404 when CRON_SECRET is not configured so the endpoint is invisible.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const secret = process.env.CRON_SECRET ?? "";
  if (secret.length < 16) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  if (got.length !== want.length || !timingSafeEqual(got, want)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const result = await processEmailOutbox();
  return NextResponse.json(result);
}
