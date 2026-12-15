-- Up Migration
ALTER TABLE auth_codes
  ADD COLUMN pending_token_digest text UNIQUE;

-- Down Migration
ALTER TABLE auth_codes
  DROP COLUMN pending_token_digest;
