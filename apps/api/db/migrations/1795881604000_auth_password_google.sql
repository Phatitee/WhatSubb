-- Up Migration
ALTER TABLE accounts
  ADD COLUMN display_name text CHECK (display_name IS NULL OR (length(btrim(display_name)) BETWEEN 1 AND 120)),
  ADD COLUMN password_hash text CHECK (password_hash IS NULL OR password_hash LIKE 'scrypt$%'),
  ADD COLUMN email_verified boolean NOT NULL DEFAULT false,
  ADD COLUMN google_sub text CHECK (google_sub IS NULL OR length(btrim(google_sub)) > 0),
  ADD COLUMN consent_accepted_at timestamptz;

UPDATE accounts SET email_verified = true WHERE email_verified_at IS NOT NULL;

CREATE UNIQUE INDEX accounts_google_sub_unique ON accounts (google_sub)
  WHERE google_sub IS NOT NULL;

CREATE TABLE auth_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('verify_email', 'reset_password')),
  code_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX auth_codes_lookup ON auth_codes (lower(email), purpose, expires_at);

CREATE TABLE oauth_states (
  digest text PRIMARY KEY,
  expires_at timestamptz NOT NULL
);

CREATE INDEX oauth_states_expiry ON oauth_states (expires_at);

-- Down Migration
DROP TABLE oauth_states;
DROP TABLE auth_codes;
DROP INDEX accounts_google_sub_unique;
ALTER TABLE accounts
  DROP COLUMN consent_accepted_at,
  DROP COLUMN google_sub,
  DROP COLUMN email_verified,
  DROP COLUMN password_hash,
  DROP COLUMN display_name;
