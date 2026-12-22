-- Up Migration
-- C-10: vehicle profiles. A bill may point at one vehicle of the same account.
-- Money and dates stay on the bill; nothing is copied onto the vehicle.
CREATE TABLE vehicles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (
    name = btrim(name) AND length(name) BETWEEN 1 AND 60
  ),
  registration text CHECK (
    registration IS NULL
    OR (registration = btrim(registration) AND length(registration) BETWEEN 1 AND 20)
  ),
  make_model text CHECK (
    make_model IS NULL
    OR (make_model = btrim(make_model) AND length(make_model) BETWEEN 1 AND 80)
  ),
  archived_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vehicles_account_id_id_key UNIQUE (account_id, id)
);

-- One active vehicle per name and account, so a repeated create cannot make a copy.
CREATE UNIQUE INDEX vehicles_active_name_unique
  ON vehicles (account_id, lower(btrim(name)))
  WHERE archived_at IS NULL;

CREATE INDEX vehicles_account_idx ON vehicles (account_id, archived_at, created_at);

ALTER TABLE subscriptions
  ADD COLUMN vehicle_id uuid,
  ADD COLUMN vehicle_renewal_type text
    CHECK (
      vehicle_renewal_type IN (
        'annual_tax',
        'compulsory_insurance',
        'voluntary_insurance',
        'inspection',
        'maintenance',
        'other'
      )
    ),
  -- NO ACTION: a vehicle with bills cannot be deleted on its own,
  -- while deleting the account removes both in the same statement.
  ADD CONSTRAINT subscriptions_vehicle_fk FOREIGN KEY (account_id, vehicle_id)
    REFERENCES vehicles (account_id, id),
  ADD CONSTRAINT subscriptions_vehicle_renewal_needs_vehicle
    CHECK (vehicle_renewal_type IS NULL OR vehicle_id IS NOT NULL);

CREATE INDEX subscriptions_vehicle_idx
  ON subscriptions (account_id, vehicle_id)
  WHERE vehicle_id IS NOT NULL;

-- Down Migration
DROP INDEX subscriptions_vehicle_idx;
ALTER TABLE subscriptions
  DROP CONSTRAINT subscriptions_vehicle_renewal_needs_vehicle,
  DROP CONSTRAINT subscriptions_vehicle_fk,
  DROP COLUMN vehicle_renewal_type,
  DROP COLUMN vehicle_id;
DROP TABLE vehicles;
