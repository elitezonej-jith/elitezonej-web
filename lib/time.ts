/**
 * Business time zone. Elite Zone J trades in India, so every date the console
 * or storefront shows — and every time an operator types into a console form —
 * is India Standard Time, independent of the server's or browser's zone.
 *
 * Storage stays absolute (timestamptz). The database session runs in this zone
 * (lib/db/sql.ts), so naive "YYYY-MM-DDTHH:mm" values from forms are read as
 * IST and day bucketing in SQL (CAST(ts AS TEXT)) groups by IST calendar day.
 *
 * Safe for client and server components (no server-only imports).
 */
export const BUSINESS_TZ = "Asia/Kolkata";

type DateInput = string | Date | number | null | undefined;

export function toDate(value: DateInput): Date | null {
  if (value == null || value === "") return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === "number") {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const s = String(value);
  // Legacy "YYYY-MM-DD HH:MM:SS" (no zone) is treated as UTC.
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) || !s.includes(" ") ? s : s.replace(" ", "T") + "Z");
  return Number.isNaN(d.getTime()) ? null : d;
}

function parts(d: Date): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat("en-GB", {
    timeZone: BUSINESS_TZ,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(d)) out[p.type] = p.value;
  return out;
}

/** "YYYY-MM-DD" calendar day in IST (for day buckets, due dates, invoices). */
export function istDay(value: DateInput = new Date()): string {
  const d = toDate(value);
  if (!d) return "";
  const p = parts(d);
  return `${p.year}-${p.month}-${p.day}`;
}

/** IST calendar day `n` days before today (n = 0 → today). */
export function istDaysAgo(n: number): string {
  return istDay(Date.now() - n * 86_400_000);
}

/** Value for <input type="datetime-local">: "YYYY-MM-DDTHH:mm" in IST. */
export function toDateTimeLocal(value: DateInput): string {
  const d = toDate(value);
  if (!d) return "";
  const p = parts(d);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** "11 Dec 2026" in IST. */
export function fmtDate(value: DateInput): string {
  const d = toDate(value);
  if (!d) return "—";
  return new Intl.DateTimeFormat("en-IN", { timeZone: BUSINESS_TZ, day: "numeric", month: "short", year: "numeric" }).format(d);
}

/** "11 Dec 2026, 6:30 pm" in IST. */
export function fmtDateTime(value: DateInput): string {
  const d = toDate(value);
  if (!d) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: BUSINESS_TZ, day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit",
  }).format(d);
}
