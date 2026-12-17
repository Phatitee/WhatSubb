-- Up Migration
ALTER TABLE subscriptions
  ADD COLUMN category text NOT NULL DEFAULT 'other'
    CHECK (
      category IN (
        'subscription',
        'vehicle',
        'home_utilities',
        'insurance_health',
        'education',
        'installment',
        'other'
      )
    ),
  ADD COLUMN logo text
    CHECK (
      logo IS NULL
      OR (
        length(logo) <= 260
        AND (
          logo ~ '^si:[a-z0-9][a-z0-9_-]{0,63}$'
          OR logo ~ '^domain:[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'
        )
      )
    );

CREATE INDEX subscriptions_account_category_idx
  ON subscriptions (account_id, category);

CREATE TABLE logo_cache (
  domain text PRIMARY KEY CHECK (length(btrim(domain)) BETWEEN 3 AND 253),
  status text NOT NULL CHECK (status IN ('ok', 'not_found')),
  content_type text,
  body bytea CHECK (body IS NULL OR octet_length(body) <= 204800),
  etag text,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CONSTRAINT logo_cache_payload_check CHECK (
    (status = 'ok' AND content_type IS NOT NULL AND body IS NOT NULL)
    OR (status = 'not_found' AND content_type IS NULL AND body IS NULL)
  )
);

CREATE INDEX logo_cache_expires_idx ON logo_cache (expires_at);

-- Down Migration
DROP TABLE logo_cache;
DROP INDEX subscriptions_account_category_idx;
ALTER TABLE subscriptions
  DROP COLUMN logo,
  DROP COLUMN category;
