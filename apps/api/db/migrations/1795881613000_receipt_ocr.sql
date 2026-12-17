-- Up Migration
ALTER TABLE accounts
  ADD COLUMN ocr_consent_accepted_at timestamptz,
  ADD COLUMN ocr_consent_version text
    CHECK (ocr_consent_version IS NULL OR length(btrim(ocr_consent_version)) BETWEEN 1 AND 64);

ALTER TABLE deletion_audit_logs
  DROP CONSTRAINT deletion_audit_logs_scope_check,
  ADD CONSTRAINT deletion_audit_logs_scope_check
    CHECK (scope IN ('subscription', 'document', 'account_data', 'account'));

-- C-29: Unique, unguessable, rotatable/disable-able per-account receiving addresses
CREATE TABLE receipt_addresses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  token text NOT NULL CHECK (token ~ '^[a-z0-9]{32,64}$'),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  rotated_at timestamptz,
  disabled_at timestamptz,
  CONSTRAINT receipt_addresses_token_key UNIQUE (token),
  CONSTRAINT receipt_addresses_account_id_id_key UNIQUE (account_id, id)
);

CREATE UNIQUE INDEX receipt_addresses_one_active_per_account
  ON receipt_addresses (account_id)
  WHERE active = true;

-- C-29: Inbound email delivery audit & idempotency log (PII-free: sender stored as SHA-256 hash)
CREATE TABLE inbound_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  receipt_address_id uuid,
  provider text NOT NULL CHECK (length(btrim(provider)) BETWEEN 1 AND 64),
  provider_event_id text NOT NULL CHECK (length(btrim(provider_event_id)) BETWEEN 1 AND 255),
  message_id text CHECK (message_id IS NULL OR length(btrim(message_id)) BETWEEN 1 AND 512),
  sender_hash text NOT NULL CHECK (sender_hash ~ '^[0-9a-f]{64}$'),
  sender_verified boolean NOT NULL DEFAULT false,
  auth_spf_pass boolean NOT NULL DEFAULT false,
  auth_dkim_pass boolean NOT NULL DEFAULT false,
  auth_dmarc_pass boolean NOT NULL DEFAULT false,
  status text NOT NULL CHECK (
    status IN (
      'accepted',
      'rejected_sender',
      'rejected_auth',
      'rejected_disabled',
      'duplicate',
      'processed',
      'failed'
    )
  ),
  rejection_reason text,
  attachment_count integer NOT NULL DEFAULT 0 CHECK (attachment_count >= 0),
  received_at timestamptz NOT NULL DEFAULT now(),
  raw_expires_at timestamptz NOT NULL,
  raw_deleted_at timestamptz,
  CONSTRAINT inbound_deliveries_provider_event_unique UNIQUE (provider, provider_event_id),
  CONSTRAINT inbound_deliveries_account_id_id_key UNIQUE (account_id, id),
  CONSTRAINT inbound_deliveries_address_fk
    FOREIGN KEY (account_id, receipt_address_id)
    REFERENCES receipt_addresses (account_id, id)
    ON DELETE SET NULL
);

CREATE INDEX inbound_deliveries_account_received_idx
  ON inbound_deliveries (account_id, received_at DESC);

CREATE UNIQUE INDEX inbound_deliveries_account_message_id_unique
  ON inbound_deliveries (account_id, message_id)
  WHERE message_id IS NOT NULL AND status IN ('accepted', 'processed');

-- C-28 & C-29: Private documents uploaded by user or extracted from forwarded emails
CREATE TABLE documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  subscription_id uuid,
  inbound_delivery_id uuid,
  source text NOT NULL CHECK (source IN ('upload', 'email')),
  original_filename text NOT NULL CHECK (length(btrim(original_filename)) BETWEEN 1 AND 255),
  mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'application/pdf')),
  size_bytes integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key text NOT NULL UNIQUE CHECK (length(btrim(storage_key)) BETWEEN 1 AND 512),
  ocr_status text NOT NULL DEFAULT 'none'
    CHECK (ocr_status IN ('none', 'queued', 'reading', 'ready', 'failed')),
  ocr_error_code text,
  ocr_error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  delete_after timestamptz,
  CONSTRAINT documents_account_id_id_key UNIQUE (account_id, id),
  CONSTRAINT documents_subscription_fk
    FOREIGN KEY (account_id, subscription_id)
    REFERENCES subscriptions (account_id, id)
    ON DELETE SET NULL,
  CONSTRAINT documents_inbound_delivery_fk
    FOREIGN KEY (account_id, inbound_delivery_id)
    REFERENCES inbound_deliveries (account_id, id)
    ON DELETE SET NULL
);

CREATE INDEX documents_account_created_idx
  ON documents (account_id, created_at DESC);

CREATE INDEX documents_account_subscription_idx
  ON documents (account_id, subscription_id)
  WHERE subscription_id IS NOT NULL;

CREATE INDEX documents_account_sha256_idx
  ON documents (account_id, sha256);

-- C-30: LLM OCR extraction job queue & model/token tracking
CREATE TABLE extraction_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  document_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued', 'reading', 'ready', 'failed')),
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  model_id text,
  prompt_version text,
  input_tokens integer CHECK (input_tokens IS NULL OR input_tokens >= 0),
  output_tokens integer CHECK (output_tokens IS NULL OR output_tokens >= 0),
  error_code text,
  error_message text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT extraction_jobs_document_fk
    FOREIGN KEY (account_id, document_id)
    REFERENCES documents (account_id, id)
    ON DELETE CASCADE
);

CREATE INDEX extraction_jobs_state_created_idx
  ON extraction_jobs (state, created_at);

-- C-30 & C-31: Extracted candidates awaiting explicit user confirmation
CREATE TABLE receipt_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  document_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'awaiting_review'
    CHECK (state IN ('awaiting_review', 'confirmed', 'skipped')),
  document_type text
    CHECK (document_type IS NULL OR document_type IN ('receipt', 'insurance_policy', 'vehicle_tax', 'other')),
  extracted_name text,
  extracted_amount_minor bigint
    CHECK (extracted_amount_minor IS NULL OR extracted_amount_minor BETWEEN 1 AND 9999999900),
  extracted_currency text
    CHECK (extracted_currency IS NULL OR extracted_currency IN ('THB', 'USD')),
  extracted_cycle text
    CHECK (
      extracted_cycle IS NULL OR extracted_cycle IN (
        'monthly',
        'annual',
        'weekly',
        'every_n_months',
        'every_n_years',
        'installments',
        'variable',
        'custom_dates',
        'one_time'
      )
    ),
  extracted_cycle_interval integer
    CHECK (extracted_cycle_interval IS NULL OR extracted_cycle_interval BETWEEN 2 AND 120),
  extracted_due_date date,
  extracted_paid_date date,
  extracted_trial_end_date date,
  extracted_reference text,
  fields_meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  model_id text,
  prompt_version text,
  confirmed_subscription_id uuid,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT receipt_candidates_account_id_id_key UNIQUE (account_id, id),
  CONSTRAINT receipt_candidates_document_fk
    FOREIGN KEY (account_id, document_id)
    REFERENCES documents (account_id, id)
    ON DELETE CASCADE,
  CONSTRAINT receipt_candidates_subscription_fk
    FOREIGN KEY (account_id, confirmed_subscription_id)
    REFERENCES subscriptions (account_id, id)
    ON DELETE SET NULL
);

CREATE INDEX receipt_candidates_account_state_idx
  ON receipt_candidates (account_id, state, created_at DESC);

-- C-31 & C-32: User review decisions & edited-field tracking (for live fix-rate measurement)
CREATE TABLE candidate_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  candidate_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('create', 'update', 'skip')),
  target_subscription_id uuid,
  edited_fields text[] NOT NULL DEFAULT '{}',
  total_fields_reviewed integer NOT NULL DEFAULT 0 CHECK (total_fields_reviewed >= 0),
  decided_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT candidate_decisions_candidate_fk
    FOREIGN KEY (account_id, candidate_id)
    REFERENCES receipt_candidates (account_id, id)
    ON DELETE CASCADE,
  CONSTRAINT candidate_decisions_subscription_fk
    FOREIGN KEY (account_id, target_subscription_id)
    REFERENCES subscriptions (account_id, id)
    ON DELETE SET NULL
);

CREATE INDEX candidate_decisions_account_decided_idx
  ON candidate_decisions (account_id, decided_at DESC);

-- Down Migration
DROP TABLE candidate_decisions;
DROP TABLE receipt_candidates;
DROP TABLE extraction_jobs;
DROP TABLE documents;
DROP TABLE inbound_deliveries;
DROP TABLE receipt_addresses;

ALTER TABLE deletion_audit_logs
  DROP CONSTRAINT deletion_audit_logs_scope_check,
  ADD CONSTRAINT deletion_audit_logs_scope_check
    CHECK (scope IN ('subscription', 'account_data', 'account'));

ALTER TABLE accounts
  DROP COLUMN ocr_consent_version,
  DROP COLUMN ocr_consent_accepted_at;
