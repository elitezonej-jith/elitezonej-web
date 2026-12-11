import { NextResponse, type NextRequest } from "next/server";
import { reconcilePayments } from "@/lib/storefront/payments/reconcile";
import { cronAuth } from "@/lib/cron-auth";

export const dynamic = "force-dynamic";

/**
 * Optional external trigger for the payment reconciliation sweep (the
 * in-process scheduler already runs it every 5 minutes). Requires
 * `Authorization: Bearer <CRON_SECRET>`; 404 when CRON_SECRET is unset.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const auth = cronAuth(req);
  if (auth === "disabled") return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (auth === "unauthorized") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const result = await reconcilePayments();
  return NextResponse.json(result);
}
