-- Up Migration
-- Groups the user names themselves (Work, Family). Home is built in, so it needs no row.
-- Existing bills are left as they are: nothing is moved into Home or a space.
CREATE TABLE bill_spaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (
    name = btrim(name) AND length(name) BETWEEN 1 AND 60
  ),
  archived_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bill_spaces_account_id_id_key UNIQUE (account_id, id)
);

-- One active space per name and account, so a repeated create cannot make a copy.
CREATE UNIQUE INDEX bill_spaces_active_name_unique
  ON bill_spaces (account_id, lower(name))
  WHERE archived_at IS NULL;

ALTER TABLE subscriptions
  ADD COLUMN space_id uuid,
  ADD COLUMN built_in_space text CHECK (built_in_space IN ('home')),
  ADD CONSTRAINT subscriptions_space_fk FOREIGN KEY (account_id, space_id)
    REFERENCES bill_spaces (account_id, id),
  -- A bill belongs to one vehicle, or Home, or one space, or none of them.
  ADD CONSTRAINT subscriptions_one_place
    CHECK (num_nonnulls(vehicle_id, space_id, built_in_space) <= 1);

CREATE INDEX subscriptions_space_idx
  ON subscriptions (account_id, space_id)
  WHERE space_id IS NOT NULL;

-- Down Migration
-- Removes only how bills are grouped. Bills and payments stay.
DROP INDEX subscriptions_space_idx;
ALTER TABLE subscriptions
  DROP CONSTRAINT subscriptions_one_place,
  DROP CONSTRAINT subscriptions_space_fk,
  DROP COLUMN built_in_space,
  DROP COLUMN space_id;
DROP TABLE bill_spaces;
