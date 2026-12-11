import "server-only";
import { fmtDateTime } from "../time";

/**
 * Order email templates. Plain, table-free HTML with inline styles (email
 * clients ignore stylesheets and CSS variables), plus a text alternative.
 * EVERY interpolated value goes through `esc()`.
 */

export type EmailOrder = {
  id: string;
  created_at: string;
  email: string;
  phone: string | null;
  ship_name: string | null;
  ship_line1: string | null;
  ship_line2: string | null;
  ship_city: string | null;
  ship_state: string | null;
  ship_pincode: string | null;
  subtotal: number;
  discount: number;
  shipping: number;
  tax: number;
  total: number;
  promo_code: string | null;
  courier_name: string | null;
  tracking_number: string | null;
  tracking_url: string | null;
  items: Array<{ name: string; size: string | null; colour: string | null; qty: number; unit_price: number }>;
};

export type Rendered = { subject: string; html: string; text: string };

const BRAND = "Elite Zone J";
const INK = "#1A1613";
const MUTED = "#6B625B";
const LINE = "#E8E2DA";

export function esc(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const inr = (n: number) => `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;

function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL || "https://elitezonej.com").replace(/\/+$/, "");
}

/** Only http(s) links may appear in an email. */
function safeUrl(u: string | null): string | null {
  if (!u) return null;
  try {
    const url = new URL(u);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function layout(title: string, body: string): string {
  return `<!doctype html><html><body style="margin:0;background:#FAF7F2">
<div style="max-width:560px;margin:0 auto;padding:32px 20px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:${INK}">
  <p style="margin:0 0 24px;font-size:13px;letter-spacing:.12em;text-transform:uppercase;color:${MUTED}">${BRAND}</p>
  <h1 style="margin:0 0 16px;font-size:22px;font-weight:600">${esc(title)}</h1>
  ${body}
  <p style="margin:32px 0 0;font-size:12px;color:${MUTED}">${BRAND} · Bespoke & ready-to-wear tailoring · <a href="${esc(siteUrl())}" style="color:${MUTED}">${esc(siteUrl().replace(/^https?:\/\//, ""))}</a></p>
</div></body></html>`;
}

function itemsHtml(o: EmailOrder): string {
  const td = `padding:10px 0;border-bottom:1px solid ${LINE};font-size:14px;vertical-align:top`;
  const rows = o.items
    .map((it) => {
      const variant = [it.size && `Size ${it.size}`, it.colour].filter(Boolean).join(" · ");
      return `<tr><td style="${td}">${esc(it.name)}${variant ? `<br><span style="color:${MUTED};font-size:12px">${esc(variant)}</span>` : ""}</td>
<td style="${td};text-align:right;white-space:nowrap">${esc(it.qty)} × ${esc(inr(it.unit_price))}</td></tr>`;
    })
    .join("");
  const line = (label: string, v: string, strong = false) =>
    `<tr><td style="padding:4px 0;font-size:14px${strong ? ";font-weight:600" : ""}">${esc(label)}</td><td style="padding:4px 0;font-size:14px;text-align:right${strong ? ";font-weight:600" : ""}">${esc(v)}</td></tr>`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
${rows}
<tr><td colspan="2" style="height:8px"></td></tr>
${line("Subtotal", inr(o.subtotal))}
${o.discount ? line(`Discount${o.promo_code ? ` (${o.promo_code})` : ""}`, `−${inr(o.discount)}`) : ""}
${line("Shipping", o.shipping ? inr(o.shipping) : "Free")}
${o.tax ? line("Tax", inr(o.tax)) : ""}
${line("Total", inr(o.total), true)}
</table>`;
}

function itemsText(o: EmailOrder): string {
  const rows = o.items.map((it) => {
    const variant = [it.size && `Size ${it.size}`, it.colour].filter(Boolean).join(", ");
    return `- ${it.name}${variant ? ` (${variant})` : ""}: ${it.qty} x ${inr(it.unit_price)}`;
  });
  return [
    ...rows,
    "",
    `Subtotal: ${inr(o.subtotal)}`,
    ...(o.discount ? [`Discount: -${inr(o.discount)}`] : []),
    `Shipping: ${o.shipping ? inr(o.shipping) : "Free"}`,
    ...(o.tax ? [`Tax: ${inr(o.tax)}`] : []),
    `Total: ${inr(o.total)}`,
  ].join("\n");
}

function address(o: EmailOrder): string[] {
  return [
    o.ship_name,
    o.ship_line1,
    o.ship_line2,
    [o.ship_city, o.ship_state, o.ship_pincode].filter(Boolean).join(", "),
  ].filter((x): x is string => Boolean(x && x.trim()));
}

function button(href: string, label: string): string {
  return `<p style="margin:24px 0"><a href="${esc(href)}" style="display:inline-block;background:${INK};color:#FAF7F2;text-decoration:none;padding:12px 20px;font-size:14px">${esc(label)}</a></p>`;
}

export function orderConfirmation(o: EmailOrder): Rendered {
  const orderUrl = `${siteUrl()}/account/orders/${encodeURIComponent(o.id)}`;
  const addr = address(o);
  const html = layout(
    "Thank you — your order is confirmed",
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.5">We've received your payment for order <strong>${esc(o.id)}</strong>, placed ${esc(fmtDateTime(o.created_at))}. Our atelier will begin work and we'll email you again when it ships.</p>
${itemsHtml(o)}
${addr.length ? `<p style="margin:20px 0 0;font-size:13px;color:${MUTED}">Delivering to</p><p style="margin:4px 0 0;font-size:14px;line-height:1.5">${addr.map(esc).join("<br>")}</p>` : ""}
${button(orderUrl, "View your order")}
<p style="margin:0;font-size:13px;color:${MUTED}">Sign in with this email address (an email code works) to see your order. Reply to this email if anything needs changing.</p>`,
  );
  const text = [
    `Thank you — your ${BRAND} order ${o.id} is confirmed.`,
    `Placed ${fmtDateTime(o.created_at)}.`,
    "",
    itemsText(o),
    "",
    ...(addr.length ? ["Delivering to:", ...addr, ""] : []),
    `View your order: ${orderUrl}`,
  ].join("\n");
  return { subject: `Order confirmed — ${o.id}`, html, text };
}

export function orderShipped(o: EmailOrder): Rendered {
  const trackUrl = safeUrl(o.tracking_url);
  const orderUrl = `${siteUrl()}/account/orders/${encodeURIComponent(o.id)}`;
  const html = layout(
    "Your order is on its way",
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.5">Order <strong>${esc(o.id)}</strong> has shipped${o.courier_name ? ` with <strong>${esc(o.courier_name)}</strong>` : ""}.</p>
${o.tracking_number ? `<p style="margin:0 0 8px;font-size:14px">Tracking number: <strong>${esc(o.tracking_number)}</strong></p>` : ""}
${trackUrl ? button(trackUrl, "Track your parcel") : button(orderUrl, "View your order")}
${itemsHtml(o)}`,
  );
  const text = [
    `Your ${BRAND} order ${o.id} has shipped${o.courier_name ? ` with ${o.courier_name}` : ""}.`,
    ...(o.tracking_number ? [`Tracking number: ${o.tracking_number}`] : []),
    ...(trackUrl ? [`Track: ${trackUrl}`] : [`View your order: ${orderUrl}`]),
    "",
    itemsText(o),
  ].join("\n");
  return { subject: `Shipped — order ${o.id}`, html, text };
}

export function orderAlert(o: EmailOrder): Rendered {
  const adminUrl = `${siteUrl()}/studio/orders/${encodeURIComponent(o.id)}`;
  const addr = address(o);
  const html = layout(
    `New paid order — ${inr(o.total)}`,
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.5">Order <strong>${esc(o.id)}</strong> from ${esc(o.ship_name || o.email)} (${esc(o.email)}${o.phone ? `, ${esc(o.phone)}` : ""}) was paid ${esc(fmtDateTime(o.created_at))}.</p>
${itemsHtml(o)}
${addr.length ? `<p style="margin:20px 0 0;font-size:14px;line-height:1.5">${addr.map(esc).join("<br>")}</p>` : ""}
${button(adminUrl, "Open in console")}`,
  );
  const text = [
    `New paid order ${o.id}: ${inr(o.total)}`,
    `Customer: ${o.ship_name || ""} <${o.email}>${o.phone ? ` ${o.phone}` : ""}`,
    "",
    itemsText(o),
    "",
    ...addr,
    "",
    `Console: ${adminUrl}`,
  ].join("\n");
  return { subject: `New order ${o.id} — ${inr(o.total)}`, html, text };
}
