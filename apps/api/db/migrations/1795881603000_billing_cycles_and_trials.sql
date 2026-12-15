-- Up Migration
ALTER TABLE subscriptions
  DROP CONSTRAINT subscriptions_cycle_check,
  ADD COLUMN cycle_interval integer,
  ADD COLUMN installments_total integer,
  ADD COLUMN installments_paid integer,
  ADD COLUMN variable_recent_amounts bigint[],
  ADD CONSTRAINT subscriptions_cycle_check CHECK (
    cycle IN (
      'monthly',
      'annual',
      'weekly',
      'every_n_months',
      'every_n_years',
      'installments',
      'variable',
      'custom_dates',
      'one_time'
    )
  ),
  ADD CONSTRAINT subscriptions_cycle_interval_check CHECK (
    (cycle IN ('every_n_months', 'every_n_years') AND cycle_interval BETWEEN 2 AND 120)
    OR (cycle NOT IN ('every_n_months', 'every_n_years') AND cycle_interval IS NULL)
  ),
  ADD CONSTRAINT subscriptions_installments_check CHECK (
    (
      cycle = 'installments'
      AND installments_total BETWEEN 2 AND 600
      AND installments_paid BETWEEN 0 AND installments_total
    )
    OR (
      cycle <> 'installments'
      AND installments_total IS NULL
      AND installments_paid IS NULL
    )
  ),
  ADD CONSTRAINT subscriptions_variable_amounts_check CHECK (
    (
      cycle = 'variable'
      AND (
        variable_recent_amounts IS NULL
        OR (
          array_ndims(variable_recent_amounts) = 1
          AND array_length(variable_recent_amounts, 1) BETWEEN 1 AND 3
          AND array_position(variable_recent_amounts, NULL) IS NULL
          AND 1 <= ALL (variable_recent_amounts)
          AND 9999999900 >= ALL (variable_recent_amounts)
        )
      )
    )
    OR (cycle <> 'variable' AND variable_recent_amounts IS NULL)
  );

CREATE FUNCTION subscriptions_trial_end_before_billing() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.trial_end_date > NEW.next_billing_date AND (
    TG_OP = 'INSERT'
    OR NEW.trial_end_date IS DISTINCT FROM OLD.trial_end_date
    OR NEW.next_billing_date IS DISTINCT FROM OLD.next_billing_date
  ) THEN
    RAISE EXCEPTION 'trial_end_date must not be after next_billing_date'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER subscriptions_trial_end_before_billing
  BEFORE INSERT OR UPDATE ON subscriptions
  FOR EACH ROW EXECUTE FUNCTION subscriptions_trial_end_before_billing();

CREATE TABLE subscription_custom_dates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL,
  subscription_id uuid NOT NULL,
  due_month smallint NOT NULL CHECK (due_month BETWEEN 1 AND 12),
  due_day smallint NOT NULL CHECK (
    due_day >= 1
    AND (
      (due_month IN (1, 3, 5, 7, 8, 10, 12) AND due_day <= 31)
      OR (due_month IN (4, 6, 9, 11) AND due_day <= 30)
      OR (due_month = 2 AND due_day <= 29)
    )
  ),
  amount_in_minor_units bigint NOT NULL CHECK (amount_in_minor_units BETWEEN 1 AND 9999999900),
  position smallint NOT NULL CHECK (position >= 0),
  FOREIGN KEY (account_id, subscription_id)
    REFERENCES subscriptions (account_id, id) ON DELETE CASCADE
);

CREATE INDEX subscription_custom_dates_sub_idx
  ON subscription_custom_dates (account_id, subscription_id, position);

-- Down Migration
DROP TABLE subscription_custom_dates;

DROP TRIGGER subscriptions_trial_end_before_billing ON subscriptions;
DROP FUNCTION subscriptions_trial_end_before_billing();

ALTER TABLE subscriptions
  DROP CONSTRAINT subscriptions_variable_amounts_check,
  DROP CONSTRAINT subscriptions_installments_check,
  DROP CONSTRAINT subscriptions_cycle_interval_check,
  DROP CONSTRAINT subscriptions_cycle_check,
  DROP COLUMN variable_recent_amounts,
  DROP COLUMN installments_paid,
  DROP COLUMN installments_total,
  DROP COLUMN cycle_interval,
  ADD CONSTRAINT subscriptions_cycle_check CHECK (cycle IN ('monthly', 'annual'));
