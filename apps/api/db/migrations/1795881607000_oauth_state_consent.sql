-- Up Migration
ALTER TABLE oauth_states
  ADD COLUMN consent_accepted boolean NOT NULL DEFAULT false;

-- Down Migration
ALTER TABLE oauth_states
  DROP COLUMN consent_accepted;
