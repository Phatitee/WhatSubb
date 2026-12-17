-- Up Migration
CREATE TABLE deletion_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope text NOT NULL CHECK (scope IN ('subscription', 'account_data', 'account')),
  account_hash text NOT NULL CHECK (account_hash ~ '^[0-9a-f]{64}$'),
  resource_hash text CHECK (resource_hash IS NULL OR resource_hash ~ '^[0-9a-f]{64}$'),
  items_deleted integer NOT NULL DEFAULT 0 CHECK (items_deleted >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX deletion_audit_logs_created_idx
  ON deletion_audit_logs (created_at DESC);

-- Down Migration
DROP TABLE deletion_audit_logs;
