import "server-only";
import { headers } from "next/headers";

/**
 * The client's IP for rate limiting.
 *
 * X-Forwarded-For is a list the CLIENT can pre-fill: "spoofed, …, real". Each
 * proxy in front of the app APPENDS the address it saw, so only the entries
 * added by our own proxies can be trusted — counted from the right. With one
 * reverse proxy (nginx/Caddy/Vercel — the supported setup) that is the LAST
 * entry. Taking the first entry, as the code used to, let anyone reset every
 * rate limit by sending a fake header.
 *
 * TRUSTED_PROXY_HOPS = number of proxies in front of the app (default 1).
 */
export function ipFromHeaders(h: Headers): string {
  const hops = Math.max(1, Math.floor(Number(process.env.TRUSTED_PROXY_HOPS ?? 1)) || 1);
  const chain = (h.get("x-forwarded-for") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (chain.length) return chain[Math.max(0, chain.length - hops)];
  return h.get("x-real-ip")?.trim() || "local";
}

export async function clientIp(): Promise<string> {
  return ipFromHeaders(await headers());
}
