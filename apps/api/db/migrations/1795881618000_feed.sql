-- Up Migration
-- Feed (O-07, O-08): public stories and offers found once a day and shared by every account,
-- plus each account's own answers, confirmed plans and saved items. Bills, payments and
-- reminders are not changed.

-- Shared, public data. No account identifiers belong in these six tables.
CREATE TABLE feed_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  market text NOT NULL CHECK (market ~ '^[A-Z]{2}$'),
  service_key text NOT NULL CHECK (service_key ~ '^[a-z0-9]{1,60}$'),
  kind text NOT NULL CHECK (kind IN ('official', 'partner', 'news')),
  url text NOT NULL CHECK (url ~ '^https://' AND length(url) <= 600),
  publisher text NOT NULL CHECK (length(btrim(publisher)) BETWEEN 1 AND 120),
  origin text NOT NULL DEFAULT 'registry' CHECK (origin IN ('registry', 'search')),
  active boolean NOT NULL DEFAULT true,
  is_fixture boolean NOT NULL DEFAULT false,
  last_checked_at timestamptz,
  last_ok_at timestamptz,
  last_error text CHECK (last_error IS NULL OR length(last_error) <= 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT feed_sources_url_unique UNIQUE (market, service_key, url)
);

CREATE TABLE feed_source_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id uuid NOT NULL REFERENCES feed_sources (id) ON DELETE CASCADE,
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  final_url text NOT NULL CHECK (final_url ~ '^https://' AND length(final_url) <= 600),
  content text NOT NULL CHECK (length(content) <= 40000),
  -- Reviewed public text that may be reused later as an extraction example.
  retain_example boolean NOT NULL DEFAULT false,
  extracted_at timestamptz,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT feed_source_versions_content_unique UNIQUE (source_id, content_sha256)
);

CREATE INDEX feed_source_versions_latest_idx ON feed_source_versions (source_id, last_seen_at DESC);

-- One row per local date, market and service, so a repeated or overlapping run does no work twice.
CREATE TABLE feed_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_date date NOT NULL,
  market text NOT NULL CHECK (market ~ '^[A-Z]{2}$'),
  service_key text NOT NULL CHECK (service_key ~ '^[a-z0-9]{1,60}$'),
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'partial', 'failed')),
  attempts integer NOT NULL DEFAULT 1 CHECK (attempts > 0),
  searches integer NOT NULL DEFAULT 0 CHECK (searches >= 0),
  fetches integer NOT NULL DEFAULT 0 CHECK (fetches >= 0),
  model_calls integer NOT NULL DEFAULT 0 CHECK (model_calls >= 0),
  input_tokens integer NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens integer NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  published integer NOT NULL DEFAULT 0 CHECK (published >= 0),
  queued integer NOT NULL DEFAULT 0 CHECK (queued >= 0),
  error_code text CHECK (error_code IS NULL OR length(error_code) <= 64),
  lease_until timestamptz,
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  CONSTRAINT feed_runs_key_unique UNIQUE (run_date, market, service_key)
);

-- What the model read, with the quotes it gave, and what validation decided.
CREATE TABLE feed_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_version_id uuid NOT NULL REFERENCES feed_source_versions (id) ON DELETE CASCADE,
  event_key text NOT NULL CHECK (length(event_key) BETWEEN 1 AND 300),
  item jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('published', 'needs_review', 'rejected', 'superseded')),
  problems text[] NOT NULL DEFAULT '{}',
  model_id text CHECK (model_id IS NULL OR length(model_id) <= 120),
  prompt_version text CHECK (prompt_version IS NULL OR length(prompt_version) <= 60),
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  CONSTRAINT feed_claims_event_unique UNIQUE (source_version_id, event_key)
);

CREATE INDEX feed_claims_status_idx ON feed_claims (status, created_at DESC);

CREATE TABLE feed_stories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  market text NOT NULL CHECK (market ~ '^[A-Z]{2}$'),
  service_key text NOT NULL CHECK (service_key ~ '^[a-z0-9]{1,60}$'),
  service_name text NOT NULL CHECK (length(btrim(service_name)) BETWEEN 1 AND 120),
  kind text NOT NULL CHECK (kind IN ('news', 'plan_change', 'price_change')),
  event_key text NOT NULL CHECK (length(event_key) BETWEEN 1 AND 300),
  headline text NOT NULL CHECK (length(btrim(headline)) BETWEEN 1 AND 160),
  summary text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 600),
  what_changed text CHECK (what_changed IS NULL OR length(what_changed) <= 600),
  affected_plans text[] NOT NULL DEFAULT '{}',
  benefits_before jsonb,
  benefits_after jsonb,
  published_on date,
  effective_on date,
  source_id uuid NOT NULL REFERENCES feed_sources (id),
  source_url text NOT NULL CHECK (source_url ~ '^https://' AND length(source_url) <= 600),
  coverage integer NOT NULL DEFAULT 1 CHECK (coverage > 0),
  is_fixture boolean NOT NULL DEFAULT false,
  withdrawn_at timestamptz,
  first_published_at timestamptz NOT NULL DEFAULT now(),
  last_verified_at timestamptz NOT NULL,
  CONSTRAINT feed_stories_event_unique UNIQUE (market, event_key)
);

CREATE INDEX feed_stories_market_idx ON feed_stories (market, last_verified_at DESC);

CREATE TABLE feed_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  market text NOT NULL CHECK (market ~ '^[A-Z]{2}$'),
  service_key text NOT NULL CHECK (service_key ~ '^[a-z0-9]{1,60}$'),
  service_name text NOT NULL CHECK (length(btrim(service_name)) BETWEEN 1 AND 120),
  offer_type text NOT NULL CHECK (offer_type IN ('direct', 'intro', 'bundle', 'student', 'annual')),
  event_key text NOT NULL CHECK (length(event_key) BETWEEN 1 AND 300),
  headline text NOT NULL CHECK (length(btrim(headline)) BETWEEN 1 AND 160),
  summary text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 600),
  plan_name text CHECK (plan_name IS NULL OR length(plan_name) <= 120),
  seller text NOT NULL CHECK (length(btrim(seller)) BETWEEN 1 AND 120),
  currency text NOT NULL CHECK (currency IN ('THB', 'USD')),
  -- Integer minor units. Null means the source does not state it; 0 means it states there is none.
  ongoing_minor bigint CHECK (ongoing_minor IS NULL OR ongoing_minor BETWEEN 0 AND 9999999900),
  period text CHECK (period IS NULL OR period IN ('monthly', 'annual')),
  promo_minor bigint CHECK (promo_minor IS NULL OR promo_minor BETWEEN 0 AND 9999999900),
  promo_basis text CHECK (promo_basis IS NULL OR promo_basis IN ('total', 'per_month')),
  promo_months integer CHECK (promo_months IS NULL OR promo_months BETWEEN 1 AND 60),
  upfront_minor bigint CHECK (upfront_minor IS NULL OR upfront_minor BETWEEN 0 AND 9999999900),
  contract_months integer CHECK (contract_months IS NULL OR contract_months BETWEEN 1 AND 120),
  tax_included boolean,
  country text CHECK (country IS NULL OR country ~ '^[A-Z]{2}$'),
  new_subscribers_only boolean,
  student_only boolean NOT NULL DEFAULT false,
  provider_kind text CHECK (provider_kind IS NULL OR provider_kind IN ('mobile', 'internet', 'membership')),
  provider_key text CHECK (provider_key IS NULL OR provider_key ~ '^[a-z0-9]{1,60}$'),
  provider_plans text[] NOT NULL DEFAULT '{}',
  terms_note text CHECK (terms_note IS NULL OR length(terms_note) <= 600),
  benefits jsonb NOT NULL DEFAULT '{}'::jsonb,
  valid_from date,
  valid_until date,
  source_id uuid NOT NULL REFERENCES feed_sources (id),
  source_url text NOT NULL CHECK (source_url ~ '^https://' AND length(source_url) <= 600),
  is_fixture boolean NOT NULL DEFAULT false,
  withdrawn_at timestamptz,
  first_published_at timestamptz NOT NULL DEFAULT now(),
  last_verified_at timestamptz NOT NULL,
  CONSTRAINT feed_offers_event_unique UNIQUE (market, event_key),
  CONSTRAINT feed_offers_promo_complete CHECK (num_nonnulls(promo_minor, promo_basis, promo_months) IN (0, 3)),
  CONSTRAINT feed_offers_provider_complete CHECK (num_nonnulls(provider_kind, provider_key) IN (0, 2)),
  CONSTRAINT feed_offers_window_order CHECK (valid_from IS NULL OR valid_until IS NULL OR valid_from <= valid_until)
);

CREATE INDEX feed_offers_market_idx ON feed_offers (market, last_verified_at DESC);

-- Account data. Every answer is optional and can be cleared.
CREATE TABLE feed_preferences (
  account_id uuid PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
  country text NOT NULL DEFAULT 'TH' CHECK (country ~ '^[A-Z]{2}$'),
  mobile_provider text CHECK (mobile_provider IS NULL OR mobile_provider ~ '^[a-z0-9]{1,60}$'),
  internet_provider text CHECK (internet_provider IS NULL OR internet_provider ~ '^[a-z0-9]{1,60}$'),
  internet_plan text CHECK (internet_plan IS NULL OR length(btrim(internet_plan)) BETWEEN 1 AND 120),
  internet_monthly_minor bigint
    CHECK (internet_monthly_minor IS NULL OR internet_monthly_minor BETWEEN 1 AND 9999999900),
  memberships text[] NOT NULL DEFAULT '{}' CHECK (cardinality(memberships) <= 20),
  student boolean,
  -- Past membership per service for first-time offers, for example {"streambox": false}.
  prior_services jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(prior_services) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE feed_plan_matches (
  account_id uuid NOT NULL,
  subscription_id uuid NOT NULL,
  service_key text NOT NULL CHECK (service_key ~ '^[a-z0-9]{1,60}$'),
  plan_name text NOT NULL CHECK (length(btrim(plan_name)) BETWEEN 1 AND 120),
  confirmed_at timestamptz NOT NULL,
  -- Set when the user replaces one confirmed plan with another, never on the first answer.
  plan_changed_at timestamptz,
  PRIMARY KEY (account_id, subscription_id),
  FOREIGN KEY (account_id, subscription_id)
    REFERENCES subscriptions (account_id, id) ON DELETE CASCADE
);

CREATE TABLE feed_item_states (
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  item_id text NOT NULL CHECK (length(item_id) BETWEEN 1 AND 120),
  saved_at timestamptz,
  hidden_at timestamptz,
  PRIMARY KEY (account_id, item_id),
  CONSTRAINT feed_item_states_not_empty CHECK (num_nonnulls(saved_at, hidden_at) > 0)
);

CREATE INDEX feed_item_states_saved_idx
  ON feed_item_states (account_id, saved_at DESC)
  WHERE saved_at IS NOT NULL;

-- Down Migration
-- Removes only Feed. Bills, payments and reminders stay.
DROP TABLE feed_item_states;
DROP TABLE feed_plan_matches;
DROP TABLE feed_preferences;
DROP TABLE feed_offers;
DROP TABLE feed_stories;
DROP TABLE feed_claims;
DROP TABLE feed_runs;
DROP TABLE feed_source_versions;
DROP TABLE feed_sources;
