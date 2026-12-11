import type { NextConfig } from "next";
import path from "node:path";
import { IMAGE_DEVICE_SIZES, IMAGE_SIZES } from "./lib/image-widths";

// Content-Security-Policy (static, no nonces — nonces would force every page
// to render dynamically and lose ISR; see
// node_modules/next/dist/docs/app/guides/content-security-policy.md).
// Allows exactly the third parties the storefront uses: Razorpay checkout,
// Firebase Auth (Google sign-in, phone verification) and its reCAPTCHA.
// CSP_REPORT_ONLY=1 at build time ships it as Report-Only for a trial run.
const isDev = process.env.NODE_ENV === "development";
const firebaseAuthOrigin = (() => {
  const d = process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN?.trim();
  return d && /^[a-z0-9.-]+$/i.test(d) ? `https://${d}` : "";
})();
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""} https://checkout.razorpay.com https://apis.google.com https://www.gstatic.com https://www.google.com https://www.recaptcha.net`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self'${isDev ? " ws: wss:" : ""} https://*.razorpay.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.googleapis.com https://www.google.com https://www.recaptcha.net`,
  `frame-src 'self' https://*.razorpay.com https://*.firebaseapp.com ${firebaseAuthOrigin} https://www.google.com https://recaptcha.google.com https://www.recaptcha.net`.replace(/\s+/g, " "),
  "worker-src 'self' blob:",
  "media-src 'self' https:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://*.razorpay.com",
  "frame-ancestors 'self'",
  ...(isDev ? [] : ["upgrade-insecure-requests"]),
].join("; ");
const cspHeader = process.env.CSP_REPORT_ONLY === "1" ? "Content-Security-Policy-Report-Only" : "Content-Security-Policy";

const nextConfig: NextConfig = {
  // Pin Turbopack's workspace root explicitly so a stray package-lock.json in
  // a parent directory is never picked up as the workspace root.
  turbopack: {
    root: path.resolve(__dirname),
  },
  // Images: Vercel's Image Optimization is NOT used (Hobby quota was
  // exceeded). Instead the custom loader sends product photos to our own
  // resizer, /api/img, whose output the CDN caches for a year. The size
  // lists drive the <Image> srcset and are the only widths /api/img accepts.
  images: {
    loader: "custom",
    loaderFile: "./lib/image-loader.ts",
    deviceSizes: [...IMAGE_DEVICE_SIZES],
    imageSizes: [...IMAGE_SIZES],
  },
  // One host for search engines: www.elitezonej.com served a full duplicate
  // of the site. Permanent redirect to the bare domain (matches metadataBase).
  poweredByHeader: false,
  // Baseline security headers on every response (see
  // node_modules/next/dist/docs/app/api-reference/config/next-config-js/headers.md).
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Strict-Transport-Security", value: "max-age=63072000" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          { key: cspHeader, value: csp },
        ],
      },
    ];
  },
  async redirects() {
    return [
      {
        source: "/:path*",
        has: [{ type: "host", value: "www.elitezonej.com" }],
        destination: "https://elitezonej.com/:path*",
        permanent: true,
      },
    ];
  },
  // Client router cache (in-browser, per-session, keyed by route segment —
  // NOT a shared server cache). Re-warms back/forward & repeat navigations.
  // `dynamic: 30`: dynamic/cookie-reading pages (login/signup/account) may
  //   reuse their RSC payload for 30s within the SAME browser only; the server
  //   still renders per request, so no cross-user/auth leakage (staleTimes.md
  //   :7,27-30; prefetching.md:191-193 — client cache is per-browser memory).
  // `static: 180`: statically rendered pages (e.g. home) keep their prefetched
  //   shell for 3 min (default is 5 min — we shorten it, conservative).
  experimental: {
    staleTimes: {
      dynamic: 0,
      static: 180,
    },
  },
};

export default nextConfig;
