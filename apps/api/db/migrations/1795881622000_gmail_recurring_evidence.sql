-- Up Migration
-- Track parser and recurring-rule versions so Gmail discovery can clean up legacy
-- non-recurring pending cards and re-evaluate legacy Gmail sources on the next sync
-- without disturbing user decisions or scanned receipts.

ALTER TABLE detection_sources
  ADD COLUMN parser_version integer NOT NULL DEFAULT 1 CHECK (parser_version >= 1);

ALTER TABLE email_accounts
  ADD COLUMN rules_version integer NOT NULL DEFAULT 1 CHECK (rules_version >= 1);

ALTER TABLE subscription_candidates
  ADD COLUMN rules_version integer NOT NULL DEFAULT 1 CHECK (rules_version >= 1);

-- Down Migration
ALTER TABLE subscription_candidates
  DROP COLUMN rules_version;

ALTER TABLE email_accounts
  DROP COLUMN rules_version;

ALTER TABLE detection_sources
  DROP COLUMN parser_version;
