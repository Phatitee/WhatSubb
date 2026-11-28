-- Up Migration
CREATE TABLE legacy_import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) BETWEEN 1 AND 128),
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, id),
  UNIQUE (account_id, idempotency_key)
);

CREATE TABLE legacy_import_items (
  account_id uuid NOT NULL,
  legacy_id text NOT NULL CHECK (length(btrim(legacy_id)) BETWEEN 1 AND 128),
  batch_id uuid NOT NULL,
  subscription_id uuid,
  PRIMARY KEY (account_id, legacy_id),
  FOREIGN KEY (account_id, batch_id)
    REFERENCES legacy_import_batches (account_id, id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, subscription_id)
    REFERENCES subscriptions (account_id, id) ON DELETE SET NULL (subscription_id)
);

CREATE INDEX legacy_import_items_batch ON legacy_import_items (account_id, batch_id);
CREATE INDEX legacy_import_items_subscription ON legacy_import_items (account_id, subscription_id)
  WHERE subscription_id IS NOT NULL;

-- Down Migration
DROP TABLE legacy_import_items;
DROP TABLE legacy_import_batches;
