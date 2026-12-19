-- Up Migration
-- Subscription discovery and confirmation: confirmed subscriptions get a status,
-- discovered evidence is reviewed as candidates before anything becomes ACTIVE.

ALTER TABLE subscriptions
  ADD COLUMN status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'paused', 'cancelled', 'expired')),
  ADD COLUMN billing_account text
    CHECK (billing_account IS NULL OR length(btrim(billing_account)) BETWEEN 1 AND 120),
  ADD COLUMN account_key text NOT NULL DEFAULT '' CHECK (length(account_key) <= 160),
  ADD COLUMN source_candidate_id uuid;

-- At most one subscription can ever be created from one candidate (retries, double clicks,
-- two devices).
CREATE UNIQUE INDEX subscriptions_source_candidate_unique
  ON subscriptions (account_id, source_candidate_id)
  WHERE source_candidate_id IS NOT NULL;

ALTER TABLE payments
  ADD COLUMN evidence_key text
    CHECK (evidence_key IS NULL OR length(btrim(evidence_key)) BETWEEN 1 AND 400),
  ADD CONSTRAINT payments_account_id_id_key UNIQUE (account_id, id);

-- One payment record per actual charge, however many sources prove it.
CREATE UNIQUE INDEX payments_evidence_unique
  ON payments (account_id, subscription_id, evidence_key)
  WHERE evidence_key IS NOT NULL;

-- Connected mailboxes. Tokens are encrypted by the API before they reach the database and
-- are removed on disconnect.
CREATE TABLE email_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('gmail')),
  address_hash text NOT NULL CHECK (address_hash ~ '^[0-9a-f]{64}$'),
  address_masked text NOT NULL CHECK (length(btrim(address_masked)) BETWEEN 3 AND 254),
  token_ciphertext text CHECK (token_ciphertext IS NULL OR length(token_ciphertext) <= 8192),
  scope text CHECK (scope IS NULL OR length(scope) <= 512),
  status text NOT NULL DEFAULT 'connected'
    CHECK (status IN ('connected', 'revoked', 'disconnected')),
  status_reason text CHECK (status_reason IS NULL OR length(status_reason) <= 300),
  history_checkpoint text CHECK (history_checkpoint IS NULL OR length(history_checkpoint) <= 64),
  synced_range_days integer NOT NULL DEFAULT 0 CHECK (synced_range_days BETWEEN 0 AND 366),
  last_synced_at timestamptz,
  connected_at timestamptz NOT NULL DEFAULT now(),
  disconnected_at timestamptz,
  CONSTRAINT email_accounts_account_id_id_key UNIQUE (account_id, id),
  CONSTRAINT email_accounts_token_when_connected CHECK (
    status <> 'connected' OR token_ciphertext IS NOT NULL
  )
);

CREATE UNIQUE INDEX email_accounts_address_unique
  ON email_accounts (account_id, provider, address_hash);

CREATE TABLE email_oauth_states (
  digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  range_days integer NOT NULL CHECK (range_days IN (90, 365)),
  expires_at timestamptz NOT NULL
);

CREATE INDEX email_oauth_states_expiry ON email_oauth_states (expires_at);

-- Processing jobs are tracked apart from review decisions; running and failed jobs never
-- count as pending review.
CREATE TABLE email_sync_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  email_account_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('initial', 'extend', 'incremental')),
  range_days integer NOT NULL CHECK (range_days BETWEEN 1 AND 366),
  state text NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued', 'running', 'succeeded', 'failed')),
  page_token text CHECK (page_token IS NULL OR length(page_token) <= 512),
  messages_scanned integer NOT NULL DEFAULT 0 CHECK (messages_scanned >= 0),
  candidates_created integer NOT NULL DEFAULT 0 CHECK (candidates_created >= 0),
  payments_matched integer NOT NULL DEFAULT 0 CHECK (payments_matched >= 0),
  error_code text CHECK (error_code IS NULL OR length(error_code) <= 64),
  error_message text CHECK (error_message IS NULL OR length(error_message) <= 300),
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  CONSTRAINT email_sync_jobs_account_id_id_key UNIQUE (account_id, id),
  CONSTRAINT email_sync_jobs_email_account_fk
    FOREIGN KEY (account_id, email_account_id)
    REFERENCES email_accounts (account_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX email_sync_jobs_one_open_per_mailbox
  ON email_sync_jobs (account_id, email_account_id)
  WHERE state IN ('queued', 'running');

CREATE INDEX email_sync_jobs_state_idx ON email_sync_jobs (state, created_at);

-- Candidates the user has to review before anything becomes ACTIVE.
CREATE TABLE subscription_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'approved', 'linked', 'dismissed')),
  kind text NOT NULL DEFAULT 'new' CHECK (kind IN ('new', 'price_change')),
  group_key text NOT NULL CHECK (length(group_key) BETWEEN 1 AND 400),
  merchant_key text NOT NULL CHECK (length(merchant_key) BETWEEN 1 AND 120),
  account_key text NOT NULL DEFAULT '' CHECK (length(account_key) <= 160),
  -- Extracted values only. User-confirmed values live in confirmed_fields.
  service_name text CHECK (service_name IS NULL OR length(service_name) <= 120),
  billing_account text CHECK (billing_account IS NULL OR length(billing_account) <= 120),
  amount_in_minor_units bigint
    CHECK (amount_in_minor_units IS NULL OR amount_in_minor_units BETWEEN 1 AND 9999999900),
  currency text CHECK (currency IS NULL OR currency IN ('THB', 'USD')),
  cycle text CHECK (cycle IS NULL OR cycle IN ('monthly', 'annual', 'weekly', 'every_n_months', 'every_n_years')),
  cycle_interval integer CHECK (cycle_interval IS NULL OR cycle_interval BETWEEN 2 AND 120),
  cycle_source text CHECK (cycle_source IS NULL OR cycle_source IN ('extracted', 'inferred')),
  latest_paid_on date,
  renewal_date date,
  renewal_date_source text CHECK (renewal_date_source IS NULL OR renewal_date_source IN ('extracted', 'estimated')),
  trial_end_date date,
  previous_amount_in_minor_units bigint
    CHECK (previous_amount_in_minor_units IS NULL OR previous_amount_in_minor_units BETWEEN 1 AND 9999999900),
  match_subscription_id uuid,
  match_reason text CHECK (match_reason IS NULL OR length(match_reason) <= 300),
  decision text CHECK (decision IS NULL OR decision IN ('confirm', 'edit_confirm', 'link', 'dismiss')),
  dismiss_reason text CHECK (dismiss_reason IS NULL OR dismiss_reason IN ('evidence', 'one_time', 'stop_service')),
  target_subscription_id uuid,
  confirmed_fields jsonb,
  edited_fields text[] NOT NULL DEFAULT '{}',
  decided_at timestamptz,
  legacy_receipt_candidate_id uuid,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT subscription_candidates_account_id_id_key UNIQUE (account_id, id),
  CONSTRAINT subscription_candidates_state_decision_check CHECK (
    (state = 'pending' AND decision IS NULL AND decided_at IS NULL)
    OR (state = 'approved' AND decision IN ('confirm', 'edit_confirm') AND decided_at IS NOT NULL)
    OR (state = 'linked' AND decision = 'link' AND decided_at IS NOT NULL)
    OR (state = 'dismissed' AND decision = 'dismiss' AND dismiss_reason IS NOT NULL AND decided_at IS NOT NULL)
  ),
  CONSTRAINT subscription_candidates_match_fk
    FOREIGN KEY (account_id, match_subscription_id)
    REFERENCES subscriptions (account_id, id) ON DELETE SET NULL (match_subscription_id),
  CONSTRAINT subscription_candidates_target_fk
    FOREIGN KEY (account_id, target_subscription_id)
    REFERENCES subscriptions (account_id, id) ON DELETE SET NULL (target_subscription_id)
);

-- Billing periods of one new contract share one open card.
CREATE UNIQUE INDEX subscription_candidates_open_group
  ON subscription_candidates (account_id, group_key)
  WHERE state = 'pending';

CREATE INDEX subscription_candidates_account_state_idx
  ON subscription_candidates (account_id, state, updated_at DESC);

ALTER TABLE subscriptions
  ADD CONSTRAINT subscriptions_source_candidate_fk
    FOREIGN KEY (account_id, source_candidate_id)
    REFERENCES subscription_candidates (account_id, id) ON DELETE SET NULL (source_candidate_id);

-- Evidence: one row per receipt scan or email line item.
CREATE TABLE detection_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  source_kind text NOT NULL CHECK (source_kind IN ('ocr', 'gmail')),
  document_id uuid,
  email_account_id uuid,
  external_message_id text CHECK (external_message_id IS NULL OR length(external_message_id) BETWEEN 1 AND 255),
  line_item_key text NOT NULL DEFAULT '' CHECK (length(line_item_key) <= 120),
  file_sha256 text CHECK (file_sha256 IS NULL OR file_sha256 ~ '^[0-9a-f]{64}$'),
  event_kind text NOT NULL
    CHECK (event_kind IN ('payment', 'promotion', 'failed_charge', 'refund', 'cancellation', 'unknown')),
  merchant_key text NOT NULL CHECK (length(merchant_key) BETWEEN 1 AND 120),
  account_key text NOT NULL DEFAULT '' CHECK (length(account_key) <= 160),
  invoice_ref text CHECK (invoice_ref IS NULL OR length(invoice_ref) <= 120),
  payment_key text CHECK (payment_key IS NULL OR length(payment_key) <= 400),
  extracted jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ignored', 'one_time', 'suppressed')),
  candidate_id uuid,
  subscription_id uuid,
  payment_id uuid,
  occurred_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT detection_sources_account_id_id_key UNIQUE (account_id, id),
  CONSTRAINT detection_sources_shape_check CHECK (
    (source_kind = 'ocr' AND document_id IS NOT NULL AND file_sha256 IS NOT NULL)
    OR (source_kind = 'gmail' AND email_account_id IS NOT NULL AND external_message_id IS NOT NULL)
  ),
  CONSTRAINT detection_sources_document_fk
    FOREIGN KEY (account_id, document_id)
    REFERENCES documents (account_id, id) ON DELETE CASCADE,
  CONSTRAINT detection_sources_email_account_fk
    FOREIGN KEY (account_id, email_account_id)
    REFERENCES email_accounts (account_id, id) ON DELETE CASCADE,
  CONSTRAINT detection_sources_candidate_fk
    FOREIGN KEY (account_id, candidate_id)
    REFERENCES subscription_candidates (account_id, id) ON DELETE SET NULL (candidate_id),
  CONSTRAINT detection_sources_subscription_fk
    FOREIGN KEY (account_id, subscription_id)
    REFERENCES subscriptions (account_id, id) ON DELETE SET NULL (subscription_id),
  CONSTRAINT detection_sources_payment_fk
    FOREIGN KEY (account_id, payment_id)
    REFERENCES payments (account_id, id) ON DELETE SET NULL (payment_id)
);

-- Duplicate evidence: the same email line item, or the same scanned file, is stored once.
CREATE UNIQUE INDEX detection_sources_email_unique
  ON detection_sources (account_id, email_account_id, external_message_id, line_item_key)
  WHERE source_kind = 'gmail';

CREATE UNIQUE INDEX detection_sources_file_unique
  ON detection_sources (account_id, file_sha256)
  WHERE source_kind = 'ocr';

CREATE INDEX detection_sources_candidate_idx
  ON detection_sources (account_id, candidate_id) WHERE candidate_id IS NOT NULL;
CREATE INDEX detection_sources_subscription_idx
  ON detection_sources (account_id, subscription_id) WHERE subscription_id IS NOT NULL;
CREATE INDEX detection_sources_payment_key_idx
  ON detection_sources (account_id, merchant_key, payment_key) WHERE payment_key IS NOT NULL;
CREATE INDEX detection_sources_invoice_idx
  ON detection_sources (account_id, merchant_key, invoice_ref) WHERE invoice_ref IS NOT NULL;

-- "Stop suggesting this service for this account" rules, which users can inspect and revoke.
CREATE TABLE ignore_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  merchant_key text NOT NULL CHECK (length(merchant_key) BETWEEN 1 AND 120),
  account_key text NOT NULL DEFAULT '' CHECK (length(account_key) <= 160),
  service_label text NOT NULL CHECK (length(btrim(service_label)) BETWEEN 1 AND 120),
  account_label text CHECK (account_label IS NULL OR length(account_label) <= 120),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  CONSTRAINT ignore_rules_account_id_id_key UNIQUE (account_id, id)
);

CREATE UNIQUE INDEX ignore_rules_active_unique
  ON ignore_rules (account_id, merchant_key, account_key)
  WHERE status = 'active';

-- Notification events. Read state is independent of candidate status.
CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  kind text NOT NULL
    CHECK (kind IN ('upcoming_charge', 'trial_ending', 'price_change', 'monthly_summary', 'sync_summary')),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  body text CHECK (body IS NULL OR length(body) <= 600),
  subscription_id uuid,
  candidate_id uuid,
  dedupe_key text NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  CONSTRAINT notifications_dedupe_unique UNIQUE (account_id, dedupe_key),
  CONSTRAINT notifications_subscription_fk
    FOREIGN KEY (account_id, subscription_id)
    REFERENCES subscriptions (account_id, id) ON DELETE CASCADE,
  CONSTRAINT notifications_candidate_fk
    FOREIGN KEY (account_id, candidate_id)
    REFERENCES subscription_candidates (account_id, id) ON DELETE SET NULL (candidate_id)
);

CREATE INDEX notifications_account_created_idx
  ON notifications (account_id, created_at DESC);

-- OCR jobs that were interrupted can be resumed.
ALTER TABLE extraction_jobs
  ADD COLUMN lease_until timestamptz;

-- Carry existing receipt review items into the new queue without losing decisions.
INSERT INTO subscription_candidates (
  account_id, state, kind, group_key, merchant_key, account_key,
  service_name, amount_in_minor_units, currency, cycle, cycle_interval, cycle_source,
  latest_paid_on, renewal_date, renewal_date_source, trial_end_date,
  decision, dismiss_reason, target_subscription_id, decided_at,
  legacy_receipt_candidate_id, created_at, updated_at
)
SELECT
  rc.account_id,
  CASE rc.state WHEN 'awaiting_review' THEN 'pending' WHEN 'confirmed' THEN 'approved' ELSE 'dismissed' END,
  'new',
  'legacy:' || rc.id::text,
  COALESCE(NULLIF(left(regexp_replace(lower(COALESCE(rc.extracted_name, '')), '[^[:alnum:]]+', '', 'g'), 120), ''), 'unknown'),
  '',
  left(rc.extracted_name, 120),
  rc.extracted_amount_minor,
  rc.extracted_currency,
  CASE WHEN rc.extracted_cycle IN ('monthly', 'annual', 'weekly', 'every_n_months', 'every_n_years')
       THEN rc.extracted_cycle END,
  CASE WHEN rc.extracted_cycle IN ('every_n_months', 'every_n_years') THEN rc.extracted_cycle_interval END,
  CASE WHEN rc.extracted_cycle IN ('monthly', 'annual', 'weekly', 'every_n_months', 'every_n_years')
       THEN 'extracted' END,
  rc.extracted_paid_date,
  rc.extracted_due_date,
  CASE WHEN rc.extracted_due_date IS NOT NULL THEN 'extracted' END,
  rc.extracted_trial_end_date,
  CASE rc.state WHEN 'awaiting_review' THEN NULL WHEN 'confirmed' THEN 'confirm' ELSE 'dismiss' END,
  CASE WHEN rc.state = 'skipped' THEN 'evidence' END,
  rc.confirmed_subscription_id,
  CASE WHEN rc.state = 'awaiting_review' THEN NULL ELSE rc.updated_at END,
  rc.id,
  rc.created_at,
  rc.updated_at
FROM receipt_candidates rc;

INSERT INTO detection_sources (
  account_id, source_kind, document_id, file_sha256, event_kind, merchant_key, account_key,
  invoice_ref, extracted, status, candidate_id, subscription_id, occurred_on, created_at
)
SELECT DISTINCT ON (rc.account_id, d.sha256)
  rc.account_id, 'ocr', d.id, d.sha256, 'payment', sc.merchant_key, '',
  left(rc.extracted_reference, 120),
  jsonb_strip_nulls(jsonb_build_object(
    'name', rc.extracted_name,
    'amountInMinorUnits', rc.extracted_amount_minor,
    'currency', rc.extracted_currency,
    'cycle', rc.extracted_cycle,
    'cycleInterval', rc.extracted_cycle_interval,
    'paidOn', rc.extracted_paid_date,
    'renewalDate', rc.extracted_due_date,
    'trialEndDate', rc.extracted_trial_end_date,
    'invoiceRef', rc.extracted_reference,
    'documentType', rc.document_type,
    'fieldsMeta', rc.fields_meta
  )),
  CASE WHEN rc.state = 'skipped' THEN 'ignored' ELSE 'active' END,
  sc.id,
  rc.confirmed_subscription_id,
  rc.extracted_paid_date,
  rc.created_at
FROM receipt_candidates rc
JOIN documents d ON d.account_id = rc.account_id AND d.id = rc.document_id
JOIN subscription_candidates sc
  ON sc.account_id = rc.account_id AND sc.legacy_receipt_candidate_id = rc.id
ORDER BY rc.account_id, d.sha256, rc.created_at DESC;

-- Down Migration
DROP TABLE notifications;
DROP TABLE ignore_rules;
DROP TABLE detection_sources;
ALTER TABLE subscriptions DROP CONSTRAINT subscriptions_source_candidate_fk;
DROP TABLE subscription_candidates;
DROP TABLE email_sync_jobs;
DROP TABLE email_oauth_states;
DROP TABLE email_accounts;
ALTER TABLE extraction_jobs DROP COLUMN lease_until;
DROP INDEX payments_evidence_unique;
ALTER TABLE payments
  DROP CONSTRAINT payments_account_id_id_key,
  DROP COLUMN evidence_key;
DROP INDEX subscriptions_source_candidate_unique;
ALTER TABLE subscriptions
  DROP COLUMN source_candidate_id,
  DROP COLUMN account_key,
  DROP COLUMN billing_account,
  DROP COLUMN status;
