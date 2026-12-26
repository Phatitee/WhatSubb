-- Up Migration
-- C-07: labels for how a bill is paid. Only the last four digits are ever kept: the text fields
-- take at most four digits in any script the app accepts, so no full card number fits in one.
CREATE TABLE payment_methods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('card', 'bank', 'wallet', 'cash', 'other')),
  label text NOT NULL CHECK (
    label = btrim(label) AND length(label) BETWEEN 1 AND 40
    AND length(regexp_replace(label, '[^0-9๐-๙０-９]', '', 'g')) <= 4
  ),
  issuer text CHECK (
    issuer IS NULL OR (
      issuer = btrim(issuer) AND length(issuer) BETWEEN 1 AND 40
      AND length(regexp_replace(issuer, '[^0-9๐-๙０-９]', '', 'g')) <= 4
    )
  ),
  last4 text CHECK (last4 IS NULL OR last4 ~ '^[0-9]{4}$'),
  color text NOT NULL CHECK (
    color IN ('obsidian', 'forest', 'lime', 'ocean', 'violet', 'coral', 'sand', 'slate')
  ),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payment_methods_account_id_id_key UNIQUE (account_id, id)
);

-- Two cards may share a label when their last digits differ. A repeated create makes no copy.
CREATE UNIQUE INDEX payment_methods_label_unique
  ON payment_methods (account_id, lower(label), COALESCE(last4, ''));

-- Nullable and without a backfill: bills saved before, or by an older web app, have no method.
ALTER TABLE subscriptions
  ADD COLUMN payment_method_id uuid,
  ADD CONSTRAINT subscriptions_payment_method_fk
    FOREIGN KEY (account_id, payment_method_id)
    REFERENCES payment_methods (account_id, id)
    ON DELETE SET NULL (payment_method_id);

CREATE INDEX subscriptions_payment_method_idx
  ON subscriptions (account_id, payment_method_id)
  WHERE payment_method_id IS NOT NULL;

-- Down Migration
-- Removes only the labels and their links. Bills and payments stay.
DROP INDEX subscriptions_payment_method_idx;
ALTER TABLE subscriptions
  DROP CONSTRAINT subscriptions_payment_method_fk,
  DROP COLUMN payment_method_id;
DROP TABLE payment_methods;
