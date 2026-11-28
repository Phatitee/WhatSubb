-- Up Migration
CREATE TABLE accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL CHECK (email = btrim(email) AND length(email) BETWEEN 1 AND 254),
  email_verified_at timestamptz,
  timezone text NOT NULL DEFAULT 'Asia/Bangkok' CHECK (length(btrim(timezone)) > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX accounts_email_ci ON accounts (lower(email));

CREATE TABLE subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(btrim(name)) > 0 AND length(name) <= 120),
  amount_in_minor_units bigint NOT NULL CHECK (amount_in_minor_units BETWEEN 1 AND 9999999900),
  currency text NOT NULL CHECK (currency IN ('THB', 'USD')),
  cycle text NOT NULL CHECK (cycle IN ('monthly', 'annual')),
  next_billing_date date,
  next_billing_date_source text,
  trial_end_date date,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT subscriptions_account_id_id_key UNIQUE (account_id, id),
  CONSTRAINT subscriptions_billing_date_source_check CHECK (
    (next_billing_date IS NULL AND next_billing_date_source IS NULL)
    OR (
      next_billing_date IS NOT NULL AND next_billing_date_source IS NOT NULL
      AND next_billing_date_source IN ('user-confirmed', 'estimated')
    )
  )
);

CREATE INDEX subscriptions_upcoming ON subscriptions (account_id, next_billing_date)
  WHERE next_billing_date IS NOT NULL;

-- Down Migration
DROP TABLE subscriptions;
DROP TABLE accounts;
