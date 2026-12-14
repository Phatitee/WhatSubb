-- Up Migration
CREATE TABLE login_tokens (
  digest text PRIMARY KEY,
  email text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX login_tokens_expiry ON login_tokens(expires_at);
CREATE TABLE sessions (
  digest text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE INDEX sessions_account ON sessions(account_id);
CREATE TABLE login_rate_limits (
  bucket text PRIMARY KEY,
  starts_at timestamptz NOT NULL,
  requests integer NOT NULL
);
CREATE INDEX login_rate_expiry ON login_rate_limits(starts_at);

-- Down Migration
DROP TABLE login_rate_limits, sessions, login_tokens;
