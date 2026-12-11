import Link from "next/link";
import { requireRole } from "../../../lib/admin/session";
import {
  getDailyFinance, getFinanceSummary, getOrdersByStatus, getPromoUsage, getTopProducts,
} from "../../../lib/admin/repos/finance";
import { getReconciliationIssues } from "../../../lib/admin/repos/reconciliation";
import PageHead from "../components/PageHead";
import StatusTag from "../components/StatusTag";
import EmptyState from "../components/EmptyState";
import { rupees, deltaPct, dateShort } from "../../../lib/admin/format";

export const dynamic = "force-dynamic";
export const metadata = { title: "Finance · Console" };

const RANGES = [7, 30, 90, 365];

function Bars({ data }: { data: Array<{ day: string; gross: number; collected: number }> }) {
  const max = Math.max(1, ...data.map((d) => d.gross));
  const W = 720, H = 140, gap = 2;
  const bw = Math.max(2, (W - gap * (data.length - 1)) / data.length);
  return (
    <svg viewBox={`0 0 ${W} ${H + 18}`} width="100%" role="img"
         aria-label="Daily order value, with the paid portion highlighted">
      {data.map((d, i) => {
        const x = i * (bw + gap);
        const h = (d.gross / max) * H;
        const hc = (d.collected / max) * H;
        return (
          <g key={d.day}>
            <title>{`${d.day}: ${rupees(d.gross)} ordered, ${rupees(d.collected)} paid`}</title>
            <rect x={x} y={H - h} width={bw} height={Math.max(h, d.gross ? 1 : 0)} fill="var(--stu-border-strong)" rx={1} />
            <rect x={x} y={H - hc} width={bw} height={Math.max(hc, d.collected ? 1 : 0)} fill="var(--stu-brand)" rx={1} />
          </g>
        );
      })}
      <text x={0} y={H + 14} fontSize="11" fill="var(--stu-text-3)">{data[0]?.day}</text>
      <text x={W} y={H + 14} fontSize="11" fill="var(--stu-text-3)" textAnchor="end">{data[data.length - 1]?.day}</text>
    </svg>
  );
}

function Tile({ label, value, sub, testId }: { label: string; value: string; sub?: string; testId?: string }) {
  return (
    <div className="stu-stat" data-testid={testId}>
      <span className="stu-stat__label">{label}</span>
      <span className="stu-stat__value">{value}</span>
      {sub && <span className="stu-stat__delta">{sub}</span>}
    </div>
  );
}

export default async function FinancePage({ searchParams }: { searchParams: Promise<{ range?: string }> }) {
  await requireRole("owner");
  const sp = await searchParams;
  const days = RANGES.includes(Number(sp.range)) ? Number(sp.range) : 30;
  const [s, daily, byStatus, top, promos, issues] = await Promise.all([
    getFinanceSummary(days), getDailyFinance(days), getOrdersByStatus(days),
    getTopProducts(days), getPromoUsage(days), getReconciliationIssues(),
  ]);
  const delta = deltaPct(s.gross, s.grossPrior);
  const none = s.orders === 0 && s.grossPrior === 0;

  return (
    <div className="stu-page">
      <PageHead title="Finance" sub="Income, collections and stock value across the whole business. Owner view only.">
        <span style={{ display: "flex", gap: 6 }}>
          {RANGES.map((r) => (
            <Link key={r} href={`/studio/finance?range=${r}`}
                  className={`stu-filters__chip${days === r ? " active" : ""}`}>
              {r === 365 ? "1 year" : `${r} days`}
            </Link>
          ))}
        </span>
      </PageHead>

      <div className="stu-stat-grid">
        <Tile testId="fin-gross" label={`Order value · ${days}d`} value={none ? "—" : rupees(s.gross)}
              sub={none ? "No sales yet" : `${delta.label} vs. previous ${days}d`} />
        <Tile testId="fin-collected" label="Collected (paid)" value={rupees(s.collected)}
              sub={`${s.paidOrders} of ${s.orders} orders paid`} />
        <Tile testId="fin-pending" label="Awaiting payment" value={rupees(s.pending)} sub="Orders placed, not yet paid" />
        <Tile testId="fin-aov" label="Average order" value={rupees(s.aov)} sub={`${s.orders} orders`} />
      </div>
      <div className="stu-stat-grid" style={{ marginTop: 16 }}>
        <Tile label="GST in orders" value={rupees(s.gst)} sub="Included in order value" />
        <Tile label="Discounts given" value={rupees(s.discounts)} sub="Offers, coupons, flash sales" />
        <Tile label="Cancelled value" value={rupees(s.cancelled)} sub="Lost to cancellations" />
        <Tile testId="fin-refunded" label="Refunded" value={rupees(s.refunded)} sub="Money given back" />
        <Tile testId="fin-stock" label="Stock on hand (retail)" value={rupees(s.stockValue)} sub={`${s.stockUnits} units`} />
      </div>

      <section className="stu-card" style={{ marginTop: 24 }} data-testid="fin-reconciliation">
        <header className="stu-card__head">
          <h3>Payment reconciliation</h3>
          <span style={{ fontSize: 12, color: "var(--stu-text-3)" }}>
            {issues.length === 0 ? "Orders, payments and Razorpay agree" : `${issues.length} need attention`}
          </span>
        </header>
        <div className="stu-card__body--flush">
          {issues.length === 0 ? (
            <EmptyState title="Everything reconciles" />
          ) : (
            <div className="stu-tbl-wrap"><table className="stu-tbl">
              <thead><tr><th>Order</th><th>Problem</th><th>Amount</th><th>When</th></tr></thead>
              <tbody>{issues.map((i, k) => (
                <tr key={`${i.kind}-${i.orderId ?? k}-${k}`}>
                  <td>{i.orderId ? <Link href={`/studio/orders/${i.orderId}`}>{i.orderId}</Link> : "—"}</td>
                  <td style={{ color: i.severity === "high" ? "var(--stu-error)" : undefined }}>{i.detail}</td>
                  <td>{i.amount != null ? rupees(i.amount) : "—"}</td>
                  <td>{i.at ? dateShort(i.at) : "—"}</td>
                </tr>))}</tbody>
            </table></div>
          )}
        </div>
      </section>

      <section className="stu-card" style={{ marginTop: 24 }}>
        <header className="stu-card__head"><h3>Daily orders</h3>
          <span style={{ fontSize: 12, color: "var(--stu-text-3)" }}>Grey = ordered · Red = paid</span></header>
        <div className="stu-card__body"><Bars data={daily} /></div>
      </section>

      <div className="stu-cols" style={{ marginTop: 24 }}>
        <section className="stu-card">
          <header className="stu-card__head"><h3>Top products</h3></header>
          <div className="stu-card__body--flush">
            {top.length === 0 ? <EmptyState title="No sales in this period" /> : (
              <div className="stu-tbl-wrap"><table className="stu-tbl">
                <thead><tr><th>Product</th><th>Units</th><th>Revenue</th></tr></thead>
                <tbody>{top.map((t) => (
                  <tr key={t.slug}>
                    <td><Link href={`/studio/products/${t.slug}`}>{t.name}</Link></td>
                    <td>{t.units}</td><td>{rupees(t.revenue)}</td>
                  </tr>))}</tbody>
              </table></div>
            )}
          </div>
        </section>
        <div className="stu-stack">
          <section className="stu-card">
            <header className="stu-card__head"><h3>Orders by status</h3></header>
            <div className="stu-card__body--flush">
              {byStatus.length === 0 ? <EmptyState title="No orders" /> : (
                <div className="stu-tbl-wrap"><table className="stu-tbl">
                  <thead><tr><th>Status</th><th>Orders</th><th>Value</th></tr></thead>
                  <tbody>{byStatus.map((r) => (
                    <tr key={r.status}><td><StatusTag status={r.status} /></td><td>{r.orders}</td><td>{rupees(r.value)}</td></tr>
                  ))}</tbody>
                </table></div>
              )}
            </div>
          </section>
          <section className="stu-card">
            <header className="stu-card__head"><h3>Coupon usage</h3></header>
            <div className="stu-card__body--flush">
              {promos.length === 0 ? <EmptyState title="No coupons used" /> : (
                <div className="stu-tbl-wrap"><table className="stu-tbl">
                  <thead><tr><th>Code</th><th>Orders</th><th>Discount</th></tr></thead>
                  <tbody>{promos.map((p) => (
                    <tr key={p.code}><td>{p.code}</td><td>{p.orders}</td><td>{rupees(p.discount)}</td></tr>
                  ))}</tbody>
                </table></div>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
