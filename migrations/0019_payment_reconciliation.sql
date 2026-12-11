-- 0019_payment_reconciliation — what the reconciliation work needs from the
-- schema, plus one-time repairs of data found by the payment audit.
--
--   payments.refunded_paise   running total of refunds (partial refunds add up)
--   payments.method           cash / upi / card for walk-in (offline) payments
--   payments.last_checked_at  when the reconciliation sweep last asked Razorpay
--   payments.status           now also 'refunded'
--   payment_refunds           one row per gateway refund id (idempotent)
--
-- Repairs (idempotent):
--   1. Walk-in orders never got a payments row → add one, so every order has
--      a payment record to reconcile against.
--   2. Unpaid offline payments whose amount drifted from the order total after
--      an order edit → resync (Razorpay rows are never touched: their amount
--      is what the gateway order was created for).
--   3. customers.total_orders / total_spent → recomputed from paid orders.

BEGIN;

ALTER TABLE payments ADD COLUMN IF NOT EXISTS refunded_paise INTEGER NOT NULL DEFAULT 0;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS method TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS last_checked_at TIMESTAMPTZ;

ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_refunded_paise_check;
ALTER TABLE payments ADD CONSTRAINT payments_refunded_paise_check CHECK (refunded_paise >= 0);
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_status_check;
ALTER TABLE payments ADD CONSTRAINT payments_status_check
  CHECK (status IN ('created', 'paid', 'failed', 'refunded'));

CREATE TABLE IF NOT EXISTS payment_refunds (
  refund_id    TEXT PRIMARY KEY,
  payment_id   TEXT NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  source       TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_payment_refunds_payment ON payment_refunds (payment_id);

-- The sweep looks for unsettled Razorpay payments.
CREATE INDEX IF NOT EXISTS idx_payments_unsettled
  ON payments (last_checked_at NULLS FIRST)
  WHERE provider = 'razorpay' AND status IN ('created', 'failed');

-- 1. Payment rows for walk-in orders that have none.
INSERT INTO payments (id, order_id, provider, provider_order_id, provider_payment_id,
                      amount, currency, status, method, created_at, updated_at)
SELECT 'pay_w' || substr(md5(o.id), 1, 19),
       o.id, 'offline', NULL,
       CASE WHEN o.payment_status = 'paid' THEN 'walkin:' || lower(split_part(o.notes, ' · ', 2)) END,
       o.total, 'INR',
       CASE o.payment_status WHEN 'paid' THEN 'paid' WHEN 'refunded' THEN 'refunded' ELSE 'created' END,
       NULLIF(lower(split_part(o.notes, ' · ', 2)), 'pending'),
       o.created_at, o.updated_at
  FROM orders o
 WHERE o.notes LIKE 'Walk-in · %'
   AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id)
ON CONFLICT (id) DO NOTHING;

-- 2. Unpaid offline payment amounts that no longer match the order.
UPDATE payments p
   SET amount = o.total, updated_at = now()
  FROM orders o
 WHERE p.order_id = o.id
   AND p.provider = 'offline'
   AND p.status = 'created'
   AND p.amount <> o.total;

-- 3. Customer lifetime totals = paid orders only.
UPDATE customers c
   SET total_orders = x.n, total_spent = x.s
  FROM (
    SELECT c2.id,
           COUNT(o.id) FILTER (WHERE o.payment_status = 'paid')::int AS n,
           COALESCE(SUM(o.total) FILTER (WHERE o.payment_status = 'paid'), 0)::int AS s
      FROM customers c2
      LEFT JOIN orders o ON o.customer_id = c2.id
     GROUP BY c2.id
  ) x
 WHERE x.id = c.id
   AND (c.total_orders IS DISTINCT FROM x.n OR c.total_spent IS DISTINCT FROM x.s);

INSERT INTO schema_migrations (version) VALUES ('0019_payment_reconciliation')
ON CONFLICT (version) DO NOTHING;

COMMIT;
