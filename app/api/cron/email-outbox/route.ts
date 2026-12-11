import { NextResponse, type NextRequest } from "next/server";
import { processEmailOutbox } from "@/lib/email/outbox";
import { cronAuth } from "@/lib/cron-auth";

export const dynamic = "force-dynamic";

/**
 * Optional external trigger for the email outbox (uptime monitor / cron).
 * Requires `Authorization: Bearer <CRON_SECRET>`; returns 404 when
 * CRON_SECRET is not configured so the endpoint is invisible.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const auth = cronAuth(req);
  if (auth === "disabled") return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (auth === "unauthorized") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const result = await processEmailOutbox();
  return NextResponse.json(result);
}
