-- Up Migration
CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL,
  subscription_id uuid NOT NULL,
  scheduled_due_date date,
  paid_on date NOT NULL,
  amount_in_minor_units bigint NOT NULL CHECK (amount_in_minor_units BETWEEN 1 AND 9999999900),
  currency text NOT NULL CHECK (currency IN ('THB', 'USD')),
  idempotency_key text CHECK (idempotency_key IS NULL OR length(btrim(idempotency_key)) BETWEEN 1 AND 128),
  previous_next_billing_date date,
  previous_next_billing_date_source text,
  previous_installments_paid integer CHECK (previous_installments_paid IS NULL OR previous_installments_paid >= 0),
  previous_variable_recent_amounts bigint[],
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payments_previous_billing_date_source_check CHECK (
    (previous_next_billing_date IS NULL AND previous_next_billing_date_source IS NULL)
    OR (
      previous_next_billing_date IS NOT NULL
      AND previous_next_billing_date_source IN ('user-confirmed', 'estimated')
    )
  ),
  FOREIGN KEY (account_id, subscription_id)
    REFERENCES subscriptions (account_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX payments_occurrence_unique
  ON payments (account_id, subscription_id, scheduled_due_date)
  WHERE scheduled_due_date IS NOT NULL;

CREATE UNIQUE INDEX payments_idempotency_unique
  ON payments (account_id, subscription_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX payments_subscription_history_idx
  ON payments (account_id, subscription_id, created_at DESC, id DESC);

-- Down Migration
DROP TABLE payments;
