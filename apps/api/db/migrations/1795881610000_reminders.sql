-- Up Migration
ALTER TABLE accounts
  ADD COLUMN reminders_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN reminder_send_hour smallint NOT NULL DEFAULT 9
    CHECK (reminder_send_hour BETWEEN 0 AND 23);

ALTER TABLE subscriptions
  ADD COLUMN reminders_enabled boolean NOT NULL DEFAULT true;

CREATE TABLE reminder_offsets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL,
  subscription_id uuid NOT NULL,
  days_before smallint NOT NULL CHECK (days_before BETWEEN 0 AND 365),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, subscription_id, days_before),
  FOREIGN KEY (account_id, subscription_id)
    REFERENCES subscriptions (account_id, id) ON DELETE CASCADE
);

INSERT INTO reminder_offsets (account_id, subscription_id, days_before)
SELECT account_id, id, 3
FROM subscriptions
ON CONFLICT DO NOTHING;

CREATE TABLE reminder_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  subscription_id uuid NOT NULL,
  target_kind text NOT NULL CHECK (target_kind IN ('due_date', 'trial_end')),
  target_date date NOT NULL,
  days_before smallint NOT NULL CHECK (days_before BETWEEN 0 AND 365),
  scheduled_for timestamptz NOT NULL,
  idempotency_key text NOT NULL UNIQUE CHECK (length(btrim(idempotency_key)) BETWEEN 1 AND 255),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'dispatching', 'sent', 'cancelled', 'failed', 'unknown')),
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  provider_message_id text,
  last_error text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, subscription_id, target_kind, target_date, days_before),
  FOREIGN KEY (account_id, subscription_id)
    REFERENCES subscriptions (account_id, id) ON DELETE CASCADE
);

CREATE INDEX reminder_jobs_due_idx
  ON reminder_jobs (status, scheduled_for)
  WHERE status IN ('pending', 'dispatching');

CREATE INDEX reminder_jobs_sub_idx
  ON reminder_jobs (account_id, subscription_id);

-- Down Migration
DROP TABLE reminder_jobs;
DROP TABLE reminder_offsets;
ALTER TABLE subscriptions DROP COLUMN reminders_enabled;
ALTER TABLE accounts
  DROP COLUMN reminder_send_hour,
  DROP COLUMN reminders_enabled;
