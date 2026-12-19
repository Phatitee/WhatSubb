-- Up Migration
-- The receipt tables reference bills, addresses and deliveries with composite
-- (account_id, id) foreign keys. A plain ON DELETE SET NULL nulls every
-- referencing column, including the NOT NULL account_id, so deleting a bill
-- that had an attachment or a confirmed receipt failed. Null only the link
-- column, as legacy_import_items already does. Attached files stay in the
-- account until the user deletes them or the account (C-19, C-28).
ALTER TABLE documents
  DROP CONSTRAINT documents_subscription_fk,
  ADD CONSTRAINT documents_subscription_fk
    FOREIGN KEY (account_id, subscription_id)
    REFERENCES subscriptions (account_id, id)
    ON DELETE SET NULL (subscription_id),
  DROP CONSTRAINT documents_inbound_delivery_fk,
  ADD CONSTRAINT documents_inbound_delivery_fk
    FOREIGN KEY (account_id, inbound_delivery_id)
    REFERENCES inbound_deliveries (account_id, id)
    ON DELETE SET NULL (inbound_delivery_id);

ALTER TABLE receipt_candidates
  DROP CONSTRAINT receipt_candidates_subscription_fk,
  ADD CONSTRAINT receipt_candidates_subscription_fk
    FOREIGN KEY (account_id, confirmed_subscription_id)
    REFERENCES subscriptions (account_id, id)
    ON DELETE SET NULL (confirmed_subscription_id);

ALTER TABLE candidate_decisions
  DROP CONSTRAINT candidate_decisions_subscription_fk,
  ADD CONSTRAINT candidate_decisions_subscription_fk
    FOREIGN KEY (account_id, target_subscription_id)
    REFERENCES subscriptions (account_id, id)
    ON DELETE SET NULL (target_subscription_id);

ALTER TABLE inbound_deliveries
  DROP CONSTRAINT inbound_deliveries_address_fk,
  ADD CONSTRAINT inbound_deliveries_address_fk
    FOREIGN KEY (account_id, receipt_address_id)
    REFERENCES receipt_addresses (account_id, id)
    ON DELETE SET NULL (receipt_address_id);

-- Down Migration
ALTER TABLE inbound_deliveries
  DROP CONSTRAINT inbound_deliveries_address_fk,
  ADD CONSTRAINT inbound_deliveries_address_fk
    FOREIGN KEY (account_id, receipt_address_id)
    REFERENCES receipt_addresses (account_id, id)
    ON DELETE SET NULL;

ALTER TABLE candidate_decisions
  DROP CONSTRAINT candidate_decisions_subscription_fk,
  ADD CONSTRAINT candidate_decisions_subscription_fk
    FOREIGN KEY (account_id, target_subscription_id)
    REFERENCES subscriptions (account_id, id)
    ON DELETE SET NULL;

ALTER TABLE receipt_candidates
  DROP CONSTRAINT receipt_candidates_subscription_fk,
  ADD CONSTRAINT receipt_candidates_subscription_fk
    FOREIGN KEY (account_id, confirmed_subscription_id)
    REFERENCES subscriptions (account_id, id)
    ON DELETE SET NULL;

ALTER TABLE documents
  DROP CONSTRAINT documents_inbound_delivery_fk,
  ADD CONSTRAINT documents_inbound_delivery_fk
    FOREIGN KEY (account_id, inbound_delivery_id)
    REFERENCES inbound_deliveries (account_id, id)
    ON DELETE SET NULL,
  DROP CONSTRAINT documents_subscription_fk,
  ADD CONSTRAINT documents_subscription_fk
    FOREIGN KEY (account_id, subscription_id)
    REFERENCES subscriptions (account_id, id)
    ON DELETE SET NULL;
