-- Up Migration
-- Splitting a bill with friends. WhatSubb records shares and reminds the owner; it never moves
-- money. Nothing here changes a bill, a payment or a forecast.

-- One PromptPay number per account. The API encrypts it before it gets here; the check on the
-- ciphertext makes sure a plain number can never be stored by mistake.
CREATE TABLE promptpay_profiles (
  account_id uuid PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('phone', 'ewallet')),
  id_ciphertext text NOT NULL CHECK (id_ciphertext LIKE 'v1.%' AND length(id_ciphertext) <= 512),
  id_last4 text NOT NULL CHECK (id_last4 ~ '^[0-9]{4}$'),
  display_name text NOT NULL CHECK (
    display_name = btrim(display_name) AND length(display_name) BETWEEN 1 AND 60
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE bill_splits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL,
  subscription_id uuid NOT NULL,
  mode text NOT NULL DEFAULT 'equal' CHECK (mode IN ('equal', 'custom')),
  lead_days smallint NOT NULL DEFAULT 3 CHECK (lead_days BETWEEN 0 AND 30),
  owner_amount_in_minor_units bigint
    CHECK (owner_amount_in_minor_units BETWEEN 0 AND 9999999900),
  starts_on date NOT NULL,
  ended_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bill_splits_account_id_id_key UNIQUE (account_id, id),
  CONSTRAINT bill_splits_one_per_bill UNIQUE (account_id, subscription_id),
  CONSTRAINT bill_splits_custom_amount CHECK ((mode = 'custom') = (owner_amount_in_minor_units IS NOT NULL)),
  FOREIGN KEY (account_id, subscription_id)
    REFERENCES subscriptions (account_id, id) ON DELETE CASCADE
);

-- A friend is only a display name. Removing one clears the name and keeps the row, so the
-- amounts of past periods still add up.
CREATE TABLE bill_split_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL,
  split_id uuid NOT NULL,
  name text CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 40),
  amount_in_minor_units bigint CHECK (amount_in_minor_units BETWEEN 1 AND 9999999900),
  position smallint NOT NULL DEFAULT 0,
  removed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bill_split_members_account_id_id_key UNIQUE (account_id, id),
  CONSTRAINT bill_split_members_removed_has_no_name CHECK ((name IS NULL) = (removed_at IS NOT NULL)),
  FOREIGN KEY (account_id, split_id)
    REFERENCES bill_splits (account_id, id) ON DELETE CASCADE
);

CREATE INDEX bill_split_members_split_idx ON bill_split_members (account_id, split_id, position);

-- One collection per billing period. Amounts are copied here and do not follow later changes.
CREATE TABLE bill_collections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL,
  split_id uuid NOT NULL,
  due_date date NOT NULL,
  currency text NOT NULL CHECK (currency IN ('THB', 'USD')),
  amount_in_minor_units bigint NOT NULL CHECK (amount_in_minor_units BETWEEN 1 AND 9999999900),
  owner_amount_in_minor_units bigint NOT NULL CHECK (owner_amount_in_minor_units >= 0),
  -- For a bill in another currency: the baht total the owner typed. Never a converted amount.
  thb_amount_in_minor_units bigint CHECK (thb_amount_in_minor_units BETWEEN 1 AND 9999999900),
  thb_owner_amount_in_minor_units bigint CHECK (thb_owner_amount_in_minor_units >= 0),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bill_collections_account_id_id_key UNIQUE (account_id, id),
  -- Running the job twice cannot create a second collection for the same charge.
  CONSTRAINT bill_collections_one_per_period UNIQUE (split_id, due_date),
  CONSTRAINT bill_collections_owner_within_bill CHECK (owner_amount_in_minor_units <= amount_in_minor_units),
  CONSTRAINT bill_collections_thb_together CHECK (
    (thb_amount_in_minor_units IS NULL) = (thb_owner_amount_in_minor_units IS NULL)
    AND (thb_amount_in_minor_units IS NULL OR currency <> 'THB')
  ),
  FOREIGN KEY (account_id, split_id)
    REFERENCES bill_splits (account_id, id) ON DELETE CASCADE
);

CREATE TABLE bill_collection_shares (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL,
  collection_id uuid NOT NULL,
  member_id uuid NOT NULL,
  amount_in_minor_units bigint NOT NULL CHECK (amount_in_minor_units BETWEEN 1 AND 9999999900),
  thb_amount_in_minor_units bigint CHECK (thb_amount_in_minor_units BETWEEN 1 AND 9999999900),
  status text NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid', 'paid', 'skipped')),
  settled_at timestamptz,
  CONSTRAINT bill_collection_shares_account_id_id_key UNIQUE (account_id, id),
  CONSTRAINT bill_collection_shares_one_per_member UNIQUE (collection_id, member_id),
  CONSTRAINT bill_collection_shares_settled CHECK ((status = 'unpaid') = (settled_at IS NULL)),
  FOREIGN KEY (account_id, collection_id)
    REFERENCES bill_collections (account_id, id) ON DELETE CASCADE,
  -- A friend with shares cannot be deleted on their own, only with the whole split. The check
  -- waits for commit because deleting a bill removes friends before it removes their shares.
  FOREIGN KEY (account_id, member_id)
    REFERENCES bill_split_members (account_id, id) DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX bill_collection_shares_unpaid_idx
  ON bill_collection_shares (account_id, collection_id)
  WHERE status = 'unpaid';

-- The owner is reminded with the same email queue and notification list as bills.
ALTER TABLE reminder_jobs
  DROP CONSTRAINT reminder_jobs_target_kind_check,
  ADD CONSTRAINT reminder_jobs_target_kind_check
    CHECK (target_kind IN ('due_date', 'trial_end', 'split_unpaid'));

ALTER TABLE notifications
  DROP CONSTRAINT notifications_kind_check,
  ADD CONSTRAINT notifications_kind_check
    CHECK (kind IN (
      'upcoming_charge', 'trial_ending', 'price_change', 'monthly_summary', 'sync_summary',
      'split_ready', 'split_unpaid', 'split_amounts'
    ));

-- Down Migration
-- Removes splits, friends' names, shares and PromptPay numbers. Bills and payments stay.
DELETE FROM notifications WHERE kind IN ('split_ready', 'split_unpaid', 'split_amounts');
ALTER TABLE notifications
  DROP CONSTRAINT notifications_kind_check,
  ADD CONSTRAINT notifications_kind_check
    CHECK (kind IN ('upcoming_charge', 'trial_ending', 'price_change', 'monthly_summary', 'sync_summary'));
DELETE FROM reminder_jobs WHERE target_kind = 'split_unpaid';
ALTER TABLE reminder_jobs
  DROP CONSTRAINT reminder_jobs_target_kind_check,
  ADD CONSTRAINT reminder_jobs_target_kind_check
    CHECK (target_kind IN ('due_date', 'trial_end'));
DROP TABLE bill_collection_shares;
DROP TABLE bill_collections;
DROP TABLE bill_split_members;
DROP TABLE bill_splits;
DROP TABLE promptpay_profiles;
