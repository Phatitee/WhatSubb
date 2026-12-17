-- Up Migration
ALTER TABLE subscriptions
  ADD COLUMN billing_anchor_day smallint
    CHECK (billing_anchor_day IS NULL OR billing_anchor_day BETWEEN 1 AND 31);

UPDATE subscriptions
SET billing_anchor_day = EXTRACT(DAY FROM next_billing_date)::smallint
WHERE next_billing_date IS NOT NULL;

-- Down Migration
ALTER TABLE subscriptions DROP COLUMN billing_anchor_day;
