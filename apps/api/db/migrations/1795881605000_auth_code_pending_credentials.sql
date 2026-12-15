-- Up Migration
ALTER TABLE auth_codes
  ADD COLUMN pending_password_hash text CHECK (pending_password_hash IS NULL OR pending_password_hash LIKE 'scrypt$%'),
  ADD COLUMN pending_display_name text CHECK (pending_display_name IS NULL OR (length(btrim(pending_display_name)) BETWEEN 1 AND 120));

-- Down Migration
ALTER TABLE auth_codes
  DROP COLUMN pending_display_name,
  DROP COLUMN pending_password_hash;
