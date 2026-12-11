-- 0016_email_outbox — transactional outbox for order emails.
--
-- Triggers on `orders` enqueue a row IN THE SAME TRANSACTION that changes the
-- order, so an email can never be lost (and is never queued for a change that
-- rolled back). lib/email/outbox.ts sends queued rows with retries/backoff.
-- The ring-fenced payment/order code is untouched: whichever path marks an
-- order paid (Razorpay callback, webhook, sandbox) fires the same trigger.
--
--   order_confirmation → customer, when payment_status becomes 'paid'
--   order_alert        → shop owner, same moment
--   order_shipped      → customer, when shipped_at is first set
--
-- UNIQUE (kind, order_id) makes each email at-most-once per order even if the
-- callback and the webhook both settle the payment.

BEGIN;

CREATE TABLE IF NOT EXISTS email_outbox (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind            TEXT NOT NULL CHECK (kind IN ('order_confirmation', 'order_alert', 'order_shipped')),
  order_id        TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed')),
  attempts        INTEGER NOT NULL DEFAULT 0,
  last_error      TEXT,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_at       TIMESTAMPTZ,
  sent_at         TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (kind, order_id)
);
CREATE INDEX IF NOT EXISTS idx_email_outbox_due ON email_outbox (status, next_attempt_at);

CREATE OR REPLACE FUNCTION enqueue_order_emails() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.payment_status = 'paid' AND OLD.payment_status IS DISTINCT FROM 'paid' THEN
    IF coalesce(NEW.email, '') <> '' THEN
      INSERT INTO email_outbox (kind, order_id) VALUES ('order_confirmation', NEW.id)
      ON CONFLICT (kind, order_id) DO NOTHING;
    END IF;
    INSERT INTO email_outbox (kind, order_id) VALUES ('order_alert', NEW.id)
    ON CONFLICT (kind, order_id) DO NOTHING;
  END IF;

  IF NEW.shipped_at IS NOT NULL AND OLD.shipped_at IS NULL AND coalesce(NEW.email, '') <> '' THEN
    INSERT INTO email_outbox (kind, order_id) VALUES ('order_shipped', NEW.id)
    ON CONFLICT (kind, order_id) DO NOTHING;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_orders_enqueue_emails ON orders;
CREATE TRIGGER trg_orders_enqueue_emails
  AFTER UPDATE OF payment_status, shipped_at ON orders
  FOR EACH ROW EXECUTE FUNCTION enqueue_order_emails();

INSERT INTO schema_migrations (version) VALUES ('0016_email_outbox')
ON CONFLICT (version) DO NOTHING;

COMMIT;
