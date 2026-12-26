-- Up Migration
ALTER TABLE accounts
  ADD COLUMN locale text CHECK (locale IN ('en', 'th'));

-- Down Migration
ALTER TABLE accounts
  DROP COLUMN locale;
