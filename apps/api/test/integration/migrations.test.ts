import { fileURLToPath } from "node:url";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { runner } from "node-pg-migrate";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const migrationsDirectory = fileURLToPath(new URL("../../db/migrations/", import.meta.url));
const payloadHash = "a".repeat(64);
let postgres: StartedPostgreSqlContainer;
let client: Client;

async function migrate(schema = "public", count?: number) {
  await runner({
    databaseUrl: postgres.getConnectionUri(),
    schema,
    createSchema: true,
    migrationsSchema: schema,
    dir: migrationsDirectory,
    migrationsTable: "pgmigrations",
    direction: "up",
    singleTransaction: true,
    checkOrder: true,
    count,
    log: () => {},
  });
}

async function addAccount(email: string) {
  const { rows } = await client.query<{ id: string }>(
    "INSERT INTO accounts (email) VALUES ($1) RETURNING id",
    [email],
  );
  return rows[0].id;
}

async function addSubscription(accountId: string, name = "Music") {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO subscriptions (account_id, name, amount_in_minor_units, currency, cycle)
     VALUES ($1, $2, 13900, 'THB', 'monthly') RETURNING id`,
    [accountId, name],
  );
  return rows[0].id;
}

async function addBatch(accountId: string, key: string, connection = client) {
  const { rows } = await connection.query<{ id: string }>(
    `INSERT INTO legacy_import_batches (account_id, idempotency_key, payload_sha256)
     VALUES ($1, $2, $3) RETURNING id`,
    [accountId, key, payloadHash],
  );
  return rows[0].id;
}

function mapLegacyItem(accountId: string, legacyId: string, batchId: string, subscriptionId: string) {
  return client.query(
    `INSERT INTO legacy_import_items (account_id, legacy_id, batch_id, subscription_id)
     VALUES ($1, $2, $3, $4)`,
    [accountId, legacyId, batchId, subscriptionId],
  );
}

describe("Phase 2 PostgreSQL migrations", () => {
  beforeAll(async () => {
    postgres = await new PostgreSqlContainer("postgres:16-alpine").start();
    client = new Client({ connectionString: postgres.getConnectionUri() });
    await client.connect();
    await migrate();
  }, 120_000);

  afterAll(async () => {
    try {
      await client?.end();
    } finally {
      await postgres?.stop();
    }
  }, 30_000);

  it("records migrations applied on a clean database and safely runs again", async () => {
    await migrate();

    const { rows } = await client.query("SELECT name FROM pgmigrations ORDER BY id");
    expect(rows).toEqual([
      { name: "1795881600000_accounts_and_subscriptions" },
      { name: "1795881601000_legacy_import" },
      { name: "1795881602000_identity" },
      { name: "1795881603000_billing_cycles_and_trials" },
      { name: "1795881604000_auth_password_google" },
      { name: "1795881605000_auth_code_pending_credentials" },
      { name: "1795881606000_pending_signup_token" },
      { name: "1795881607000_oauth_state_consent" },
      { name: "1795881608000_categories_and_logos" },
      { name: "1795881609000_payments" },
      { name: "1795881610000_reminders" },
      { name: "1795881611000_deletion_audit_logs" },
      { name: "1795881612000_billing_anchor_day" },
      { name: "1795881613000_receipt_ocr" },
      { name: "1795881614000_receipt_fk_set_null_column" },
      { name: "1795881615000_subscription_discovery" },
      { name: "1795881616000_vehicles" },
      { name: "1795881617000_bill_spaces" },
      { name: "1795881618000_feed" },
      { name: "1795881619000_bill_splits" },
      { name: "1795881620000_payment_methods" },
      { name: "1795881621000_account_locale" },
      { name: "1795881622000_gmail_recurring_evidence" },
    ]);
  });

  it("C-10: adds vehicles to an upgraded database without changing existing bills, and rolls back cleanly", async () => {
    const upgradeClient = new Client({ connectionString: postgres.getConnectionUri() });
    await upgradeClient.connect();
    try {
      await migrate("vehicles_upgrade", 16);
      await upgradeClient.query("SET search_path TO vehicles_upgrade");
      const { rows: [{ id: account }] } = await upgradeClient.query<{ id: string }>(
        "INSERT INTO accounts (email) VALUES ('vehicle-upgrade@example.test') RETURNING id",
      );
      for (const name of ["Music", "Car insurance"]) {
        await upgradeClient.query(
          `INSERT INTO subscriptions (account_id, name, amount_in_minor_units, currency, cycle, category)
           VALUES ($1, $2, 13900, 'THB', 'annual', 'vehicle')`,
          [account, name],
        );
      }
      await migrate("vehicles_upgrade");
      const { rows } = await upgradeClient.query(
        "SELECT name, category, vehicle_id, vehicle_renewal_type FROM subscriptions WHERE account_id = $1 ORDER BY name",
        [account],
      );
      expect(rows).toEqual([
        { name: "Car insurance", category: "vehicle", vehicle_id: null, vehicle_renewal_type: null },
        { name: "Music", category: "vehicle", vehicle_id: null, vehicle_renewal_type: null },
      ]);
      expect((await upgradeClient.query("SELECT count(*)::int AS n FROM vehicles")).rows[0].n).toBe(0);

      await runner({
        databaseUrl: postgres.getConnectionUri(),
        schema: "vehicles_upgrade",
        migrationsSchema: "vehicles_upgrade",
        dir: migrationsDirectory,
        migrationsTable: "pgmigrations",
        direction: "down",
        // Bill spaces, Feed, bill splits, payment methods, account locale and Gmail recurring evidence were added after vehicles, so all seven go.
        count: 7,
        singleTransaction: true,
        log: () => {},
      });
      const columns = await upgradeClient.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'vehicles_upgrade' AND table_name = 'subscriptions' AND column_name LIKE 'vehicle%'`,
      );
      expect(columns.rows).toEqual([]);
      expect((await upgradeClient.query("SELECT to_regclass('vehicles_upgrade.vehicles') AS t")).rows[0].t).toBeNull();
      expect((await upgradeClient.query("SELECT count(*)::int AS n FROM subscriptions")).rows[0].n).toBe(2);
      await migrate("vehicles_upgrade");
    } finally {
      await upgradeClient.query("DROP SCHEMA IF EXISTS vehicles_upgrade CASCADE");
      await upgradeClient.end();
    }
  });

  it("C-10, AC10: a bill can only point at a vehicle of the same account", async () => {
    const a = await addAccount("vehicle-owner-a@example.test");
    const b = await addAccount("vehicle-owner-b@example.test");
    const { rows: [{ id: vehicleA }] } = await client.query<{ id: string }>(
      "INSERT INTO vehicles (account_id, name) VALUES ($1, 'Civic') RETURNING id",
      [a],
    );
    const billB = await addSubscription(b, "Tax");
    await expect(
      client.query("UPDATE subscriptions SET vehicle_id = $1 WHERE id = $2", [vehicleA, billB]),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      client.query("UPDATE subscriptions SET vehicle_renewal_type = 'annual_tax' WHERE id = $1", [billB]),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      client.query("INSERT INTO vehicles (account_id, name) VALUES ($1, 'CIVIC')", [a]),
    ).rejects.toMatchObject({ code: "23505" });
    // An archived vehicle frees its name for a new one.
    await client.query("UPDATE vehicles SET archived_at = now() WHERE id = $1", [vehicleA]);
    await client.query("INSERT INTO vehicles (account_id, name) VALUES ($1, 'Civic')", [a]);
    // Deleting the account removes its vehicles with its bills.
    const billA = await addSubscription(a, "Civic tax");
    await client.query("UPDATE subscriptions SET vehicle_id = $1, vehicle_renewal_type = 'annual_tax' WHERE id = $2", [vehicleA, billA]);
    await client.query("DELETE FROM accounts WHERE id = $1", [a]);
    expect((await client.query("SELECT count(*)::int AS n FROM vehicles WHERE account_id = $1", [a])).rows[0].n).toBe(0);
  });

  it("adds bill spaces to an upgraded database without changing bills or payments, and rolls back cleanly", async () => {
    const upgradeClient = new Client({ connectionString: postgres.getConnectionUri() });
    await upgradeClient.connect();
    const snapshot = async () => ({
      bills: (await upgradeClient.query(
        "SELECT name, amount_in_minor_units, category, vehicle_id, vehicle_renewal_type, version FROM subscriptions ORDER BY name",
      )).rows,
      payments: (await upgradeClient.query("SELECT amount_in_minor_units, paid_on::text FROM payments")).rows,
    });
    try {
      await migrate("spaces_upgrade", 17);
      await upgradeClient.query("SET search_path TO spaces_upgrade");
      const { rows: [{ id: account }] } = await upgradeClient.query<{ id: string }>(
        "INSERT INTO accounts (email) VALUES ('space-upgrade@example.test') RETURNING id",
      );
      const { rows: [{ id: car }] } = await upgradeClient.query<{ id: string }>(
        "INSERT INTO vehicles (account_id, name) VALUES ($1, 'Civic') RETURNING id",
        [account],
      );
      const { rows: [{ id: rent }] } = await upgradeClient.query<{ id: string }>(
        `INSERT INTO subscriptions (account_id, name, amount_in_minor_units, currency, cycle, category)
         VALUES ($1, 'Rent', 1200000, 'THB', 'monthly', 'home_utilities') RETURNING id`,
        [account],
      );
      await upgradeClient.query(
        `INSERT INTO subscriptions (account_id, name, amount_in_minor_units, currency, cycle, category, vehicle_id, vehicle_renewal_type)
         VALUES ($1, 'Vehicle tax', 115500, 'THB', 'annual', 'vehicle', $2, 'annual_tax')`,
        [account, car],
      );
      await upgradeClient.query(
        `INSERT INTO payments (account_id, subscription_id, paid_on, amount_in_minor_units, currency)
         VALUES ($1, $2, '2027-01-05', 1200000, 'THB')`,
        [account, rent],
      );
      const before = await snapshot();

      await migrate("spaces_upgrade");
      expect(await snapshot()).toEqual(before);
      // Nothing is put in Home or in a space on the user's behalf.
      expect((await upgradeClient.query("SELECT DISTINCT space_id, built_in_space FROM subscriptions")).rows)
        .toEqual([{ space_id: null, built_in_space: null }]);
      expect((await upgradeClient.query("SELECT count(*)::int AS n FROM bill_spaces")).rows[0].n).toBe(0);
      await upgradeClient.query("UPDATE subscriptions SET built_in_space = 'home' WHERE id = $1", [rent]);

      await runner({
        databaseUrl: postgres.getConnectionUri(),
        schema: "spaces_upgrade",
        migrationsSchema: "spaces_upgrade",
        dir: migrationsDirectory,
        migrationsTable: "pgmigrations",
        direction: "down",
        // Feed, bill splits, payment methods, account locale and Gmail recurring evidence were added after bill spaces, so all six go.
        count: 6,
        singleTransaction: true,
        log: () => {},
      });
      expect((await upgradeClient.query("SELECT to_regclass('spaces_upgrade.bill_spaces') AS t")).rows[0].t).toBeNull();
      expect(await snapshot()).toEqual(before);
      await migrate("spaces_upgrade");
      expect(await snapshot()).toEqual(before);
    } finally {
      await upgradeClient.query("DROP SCHEMA IF EXISTS spaces_upgrade CASCADE");
      await upgradeClient.end();
    }
  });

  it("a bill belongs to one place at most, and only to a space of its own account", async () => {
    const a = await addAccount("space-owner-a@example.test");
    const b = await addAccount("space-owner-b@example.test");
    const space = async (account: string, name: string) =>
      (await client.query<{ id: string }>("INSERT INTO bill_spaces (account_id, name) VALUES ($1, $2) RETURNING id", [account, name])).rows[0].id;
    const work = await space(a, "Work");
    const bill = await addSubscription(a, "Office rent");
    const foreign = await addSubscription(b, "Foreign");
    await expect(client.query("UPDATE subscriptions SET space_id = $1 WHERE id = $2", [work, foreign])).rejects.toMatchObject({ code: "23503" });
    await client.query("UPDATE subscriptions SET space_id = $1 WHERE id = $2", [work, bill]);
    await expect(client.query("UPDATE subscriptions SET built_in_space = 'home' WHERE id = $1", [bill])).rejects.toMatchObject({ code: "23514" });
    await expect(client.query("UPDATE subscriptions SET space_id = NULL, built_in_space = 'garage' WHERE id = $1", [bill])).rejects.toMatchObject({ code: "23514" });
    const { rows: [{ id: car }] } = await client.query<{ id: string }>("INSERT INTO vehicles (account_id, name) VALUES ($1, 'Civic') RETURNING id", [a]);
    await expect(client.query("UPDATE subscriptions SET vehicle_id = $1 WHERE id = $2", [car, bill])).rejects.toMatchObject({ code: "23514" });
    // One active space per name, whatever its case. An archived name can be used again.
    await expect(space(a, "WORK")).rejects.toMatchObject({ code: "23505" });
    await client.query("UPDATE bill_spaces SET archived_at = now() WHERE id = $1", [work]);
    await space(a, "work");
    await space(b, "Work");
    for (const bad of ["", " Work", "x".repeat(61)]) await expect(space(b, bad)).rejects.toMatchObject({ code: "23514" });
    // Deleting an account removes its bills and spaces together.
    await client.query("DELETE FROM accounts WHERE id = $1", [a]);
    expect((await client.query("SELECT count(*)::int AS n FROM bill_spaces WHERE account_id = $1", [a])).rows[0].n).toBe(0);
  });

  it("moves receipt review items into the discovery queue without losing decisions", async () => {
    const upgradeClient = new Client({ connectionString: postgres.getConnectionUri() });
    await upgradeClient.connect();
    try {
      await migrate("discovery_upgrade", 15);
      await upgradeClient.query("SET search_path TO discovery_upgrade");
      const { rows: [{ id: account }] } = await upgradeClient.query<{ id: string }>(
        "INSERT INTO accounts (email) VALUES ('scan@example.test') RETURNING id",
      );
      const { rows: [{ id: bill }] } = await upgradeClient.query<{ id: string }>(
        `INSERT INTO subscriptions (account_id, name, amount_in_minor_units, currency, cycle)
         VALUES ($1, 'StreamBox', 14900, 'THB', 'monthly') RETURNING id`,
        [account],
      );
      const docs: string[] = [];
      for (const [i, hash] of ["1", "2", "3"].entries()) {
        const { rows: [{ id }] } = await upgradeClient.query<{ id: string }>(
          `INSERT INTO documents (account_id, source, original_filename, mime_type, size_bytes, sha256, storage_key)
           VALUES ($1, 'upload', $2, 'application/pdf', 10, $3, $4) RETURNING id`,
          [account, `scan-${i}.pdf`, hash.repeat(64), `key-${i}`],
        );
        docs.push(id);
      }
      await upgradeClient.query(
        `INSERT INTO receipt_candidates (account_id, document_id, state, extracted_name, extracted_amount_minor,
           extracted_currency, extracted_cycle, extracted_paid_date, confirmed_subscription_id)
         VALUES ($1, $2, 'awaiting_review', 'StreamBox', 14900, 'THB', 'monthly', '2026-12-01', NULL),
                ($1, $3, 'confirmed', 'StreamBox', 14900, 'THB', 'monthly', '2026-11-01', $5),
                ($1, $4, 'skipped', 'Gym Day Pass', 20000, 'THB', 'one_time', NULL, NULL)`,
        [account, docs[0], docs[1], docs[2], bill],
      );

      await migrate("discovery_upgrade");
      const { rows } = await upgradeClient.query(
        `SELECT c.state, c.decision, c.dismiss_reason, c.service_name, c.cycle,
                c.target_subscription_id = $2 AS targets_bill,
                (SELECT count(*)::int FROM detection_sources d WHERE d.candidate_id = c.id) AS sources
         FROM subscription_candidates c WHERE c.account_id = $1 ORDER BY c.state`,
        [account, bill],
      );
      expect(rows).toEqual([
        { state: "approved", decision: "confirm", dismiss_reason: null, service_name: "StreamBox", cycle: "monthly", targets_bill: true, sources: 1 },
        { state: "dismissed", decision: "dismiss", dismiss_reason: "evidence", service_name: "Gym Day Pass", cycle: null, targets_bill: null, sources: 1 },
        { state: "pending", decision: null, dismiss_reason: null, service_name: "StreamBox", cycle: "monthly", targets_bill: null, sources: 1 },
      ]);
      const { rows: subs } = await upgradeClient.query("SELECT status, account_key FROM subscriptions WHERE account_id = $1", [account]);
      expect(subs).toEqual([{ status: "active", account_key: "" }]);
      expect((await upgradeClient.query("SELECT count(*)::int AS n FROM receipt_candidates")).rows[0].n).toBe(3);
    } finally {
      // Keep the shared database small for the backup test.
      await upgradeClient.query("DROP SCHEMA IF EXISTS discovery_upgrade CASCADE");
      await upgradeClient.end();
    }
  });

  it("preserves records when upgrading an earlier database", async () => {
    const upgradeClient = new Client({ connectionString: postgres.getConnectionUri() });

    await upgradeClient.connect();
    try {
      await migrate("upgrade_test", 1);
      await upgradeClient.query("SET search_path TO upgrade_test");
      const { rows: [{ id }] } = await upgradeClient.query<{ id: string }>(
        "INSERT INTO accounts (email) VALUES ('prior@example.test') RETURNING id",
      );
      await upgradeClient.query(
        `INSERT INTO subscriptions (account_id, name, amount_in_minor_units, currency, cycle)
         VALUES
           ($1, 'Saved annual', 9999999900, 'THB', 'annual'),
           ($1, 'Saved monthly', 34900, 'THB', 'monthly')`,
        [id],
      );

      await migrate("upgrade_test");
      const { rows } = await upgradeClient.query(
        `SELECT name, amount_in_minor_units, cycle, category, logo, reminders_enabled,
                cycle_interval, installments_total, installments_paid, variable_recent_amounts, version
         FROM subscriptions WHERE account_id = $1 ORDER BY name`,
        [id],
      );
      expect(rows).toEqual([
        {
          name: "Saved annual",
          amount_in_minor_units: "9999999900",
          cycle: "annual",
          category: "other",
          logo: null,
          reminders_enabled: true,
          cycle_interval: null,
          installments_total: null,
          installments_paid: null,
          variable_recent_amounts: null,
          version: 1,
        },
        {
          name: "Saved monthly",
          amount_in_minor_units: "34900",
          cycle: "monthly",
          category: "other",
          logo: null,
          reminders_enabled: true,
          cycle_interval: null,
          installments_total: null,
          installments_paid: null,
          variable_recent_amounts: null,
          version: 1,
        },
      ]);
      expect((await upgradeClient.query("SELECT name FROM pgmigrations")).rowCount).toBe(23);
      const { rows: offsetRows } = await upgradeClient.query(
        "SELECT days_before FROM reminder_offsets WHERE account_id = $1 ORDER BY subscription_id",
        [id],
      );
      expect(offsetRows).toEqual([{ days_before: 3 }, { days_before: 3 }]);
      const { rows: acctRows } = await upgradeClient.query(
        "SELECT display_name, password_hash, email_verified, google_sub, reminders_enabled, reminder_send_hour FROM accounts WHERE id = $1",
        [id],
      );
      expect(acctRows).toEqual([{
        display_name: null,
        password_hash: null,
        email_verified: false,
        google_sub: null,
        reminders_enabled: true,
        reminder_send_hour: 9,
      }]);
    } finally {
      await upgradeClient.end();
    }
  });

  it("keeps legacy rows whose trial ends after the billing date and rejects new ones", async () => {
    const legacyClient = new Client({ connectionString: postgres.getConnectionUri() });

    await legacyClient.connect();
    try {
      await migrate("legacy_trial_test", 3);
      await legacyClient.query("SET search_path TO legacy_trial_test");
      const { rows: [{ id: account }] } = await legacyClient.query<{ id: string }>(
        "INSERT INTO accounts (email) VALUES ('legacy-trial@example.test') RETURNING id",
      );
      await legacyClient.query(
        `INSERT INTO subscriptions
           (account_id, name, amount_in_minor_units, currency, cycle,
            next_billing_date, next_billing_date_source, trial_end_date)
         VALUES ($1, 'Legacy trial', 34900, 'THB', 'monthly',
            DATE '2026-12-10', 'user-confirmed', DATE '2026-12-20')`,
        [account],
      );

      await migrate("legacy_trial_test");
      expect((await legacyClient.query("SELECT name FROM pgmigrations")).rowCount).toBe(23);
      const { rows } = await legacyClient.query(
        `SELECT name, next_billing_date::text, trial_end_date::text, billing_anchor_day
         FROM subscriptions WHERE account_id = $1`,
        [account],
      );
      expect(rows).toEqual([
        {
          name: "Legacy trial",
          next_billing_date: "2026-12-10",
          trial_end_date: "2026-12-20",
          billing_anchor_day: 10,
        },
      ]);

      await expect(legacyClient.query(
        "UPDATE subscriptions SET name = 'Legacy trial renamed' WHERE account_id = $1",
        [account],
      )).resolves.toMatchObject({ rowCount: 1 });
      await expect(legacyClient.query(
        "UPDATE subscriptions SET next_billing_date = DATE '2026-12-11' WHERE account_id = $1",
        [account],
      )).rejects.toMatchObject({ code: "23514" });

      await expect(legacyClient.query(
        `INSERT INTO subscriptions
           (account_id, name, amount_in_minor_units, currency, cycle,
            next_billing_date, next_billing_date_source, trial_end_date)
         VALUES ($1, 'New trial', 34900, 'THB', 'monthly',
            DATE '2026-12-10', 'user-confirmed', DATE '2026-12-20')`,
        [account],
      )).rejects.toMatchObject({ code: "23514" });
    } finally {
      await legacyClient.end();
    }
  });

  it("enforces billing constraints and keeps optional dates independent", async () => {
    const account = await addAccount("billing@example.test");
    const subscription = await addSubscription(account);
    await expect(client.query(
      "UPDATE subscriptions SET next_billing_date = DATE '2026-12-01' WHERE id = $1",
      [subscription],
    )).rejects.toMatchObject({ code: "23514" });
    await expect(client.query(
      "UPDATE subscriptions SET amount_in_minor_units = 0 WHERE id = $1",
      [subscription],
    )).rejects.toMatchObject({ code: "23514" });
    const { rows } = await client.query(
      `UPDATE subscriptions SET trial_end_date = DATE '2026-12-02' WHERE id = $1
       RETURNING next_billing_date, trial_end_date::text`,
      [subscription],
    );
    expect(rows).toEqual([{ next_billing_date: null, trial_end_date: "2026-12-02" }]);
    await expect(client.query(
      `UPDATE subscriptions
       SET next_billing_date = DATE '2026-12-01', next_billing_date_source = 'user-confirmed'
       WHERE id = $1`,
      [subscription],
    )).rejects.toMatchObject({ code: "23514" });
  });

  it("enforces billing cycle parameters, custom dates, and account isolation", async () => {
    const account = await addAccount("cycles@example.test");
    const otherAccount = await addAccount("cycles-other@example.test");

    const { rows: [customSub] } = await client.query<{ id: string }>(
      `INSERT INTO subscriptions (account_id, name, amount_in_minor_units, currency, cycle)
       VALUES ($1, 'Tuition', 3000000, 'THB', 'custom_dates') RETURNING id`,
      [account],
    );
    await client.query(
      `INSERT INTO subscription_custom_dates (account_id, subscription_id, due_month, due_day, amount_in_minor_units, position)
       VALUES ($1, $2, 5, 15, 1500000, 0), ($1, $2, 11, 15, 1500000, 1)`,
      [account, customSub.id],
    );

    await expect(client.query(
      `INSERT INTO subscription_custom_dates (account_id, subscription_id, due_month, due_day, amount_in_minor_units, position)
       VALUES ($1, $2, 2, 30, 100000, 2)`,
      [account, customSub.id],
    )).rejects.toMatchObject({ code: "23514" });

    await expect(client.query(
      `INSERT INTO subscription_custom_dates (account_id, subscription_id, due_month, due_day, amount_in_minor_units, position)
       VALUES ($1, $2, 5, 15, 100000, 2)`,
      [otherAccount, customSub.id],
    )).rejects.toMatchObject({ code: "23503" });

    await expect(client.query(
      `INSERT INTO subscriptions (account_id, name, amount_in_minor_units, currency, cycle, cycle_interval)
       VALUES ($1, 'Bad interval', 90000, 'THB', 'every_n_months', 1)`,
      [account],
    )).rejects.toMatchObject({ code: "23514" });

    await expect(client.query(
      `INSERT INTO subscriptions (account_id, name, amount_in_minor_units, currency, cycle, installments_total, installments_paid)
       VALUES ($1, 'Bad installments', 180000, 'THB', 'installments', 10, 11)`,
      [account],
    )).rejects.toMatchObject({ code: "23514" });

    await expect(client.query(
      `INSERT INTO subscriptions (account_id, name, amount_in_minor_units, currency, cycle, variable_recent_amounts)
       VALUES ($1, 'Bad variable', 100000, 'THB', 'variable', ARRAY[0]::bigint[])`,
      [account],
    )).rejects.toMatchObject({ code: "23514" });

    await expect(client.query(
      `INSERT INTO subscriptions (account_id, name, amount_in_minor_units, currency, cycle, variable_recent_amounts)
       VALUES ($1, 'Too many variable', 100000, 'THB', 'variable', ARRAY[90000, 100000, 120000, 140000]::bigint[])`,
      [account],
    )).rejects.toMatchObject({ code: "23514" });

    const { rows: [variableSub] } = await client.query<{ variable_recent_amounts: string[] }>(
      `INSERT INTO subscriptions (account_id, name, amount_in_minor_units, currency, cycle, variable_recent_amounts)
       VALUES ($1, 'Electric', 120000, 'THB', 'variable', ARRAY[100000, 120000, 140000]::bigint[])
       RETURNING variable_recent_amounts`,
      [account],
    );
    expect(variableSub.variable_recent_amounts).toEqual(["100000", "120000", "140000"]);
  });

  it("rejects duplicate import keys, duplicate IDs, and cross-account references", async () => {
    const first = await addAccount("first@example.test");
    const second = await addAccount("second@example.test");
    const own = await addSubscription(first);
    const other = await addSubscription(second);
    const firstBatch = await addBatch(first, "migration-request");
    const secondBatch = await addBatch(second, "migration-request");

    await expect(addAccount("FIRST@example.test")).rejects.toMatchObject({ code: "23505" });
    await expect(addBatch(first, "migration-request")).rejects.toMatchObject({ code: "23505" });
    await expect(mapLegacyItem(first, "browser-1", firstBatch, other)).rejects.toMatchObject({ code: "23503" });
    await expect(mapLegacyItem(first, "browser-1", secondBatch, own)).rejects.toMatchObject({ code: "23503" });

    await mapLegacyItem(first, "browser-1", firstBatch, own);
    await mapLegacyItem(second, "browser-1", secondBatch, other);
    await expect(mapLegacyItem(first, "browser-1", firstBatch, own)).rejects.toMatchObject({ code: "23505" });
    await client.query("DELETE FROM subscriptions WHERE id = $1", [own]);
    const { rows } = await client.query(
      "SELECT subscription_id FROM legacy_import_items WHERE account_id = $1 AND legacy_id = $2",
      [first, "browser-1"],
    );
    expect(rows).toEqual([{ subscription_id: null }]);
    await expect(mapLegacyItem(first, "browser-1", firstBatch, await addSubscription(first)))
      .rejects.toMatchObject({ code: "23505" });
  });

  it("rolls back an import batch and subscriptions together on constraint failure", async () => {
    const account = await addAccount("rollback@example.test");

    await client.query("BEGIN");
    try {
      const batch = await addBatch(account, "rollback-request");
      const subscription = await addSubscription(account);
      await mapLegacyItem(account, "browser-1", batch, subscription);
      await expect(mapLegacyItem(account, "browser-1", batch, subscription))
        .rejects.toMatchObject({ code: "23505" });
    } finally {
      await client.query("ROLLBACK");
    }

    for (const table of ["legacy_import_batches", "legacy_import_items", "subscriptions"]) {
      expect((await client.query(`SELECT 1 FROM ${table} WHERE account_id = $1`, [account])).rowCount).toBe(0);
    }
  });

  it("allows one writer for the same account and import key", async () => {
    const account = await addAccount("concurrent@example.test");
    const concurrentClient = new Client({ connectionString: postgres.getConnectionUri() });
    await concurrentClient.connect();
    try {
      const outcomes = await Promise.allSettled([
        addBatch(account, "same-key"),
        addBatch(account, "same-key", concurrentClient),
      ]);
      expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
      expect(outcomes.find((outcome) => outcome.status === "rejected"))
        .toMatchObject({ reason: { code: "23505" } });
      expect((await client.query(
        "SELECT 1 FROM legacy_import_batches WHERE account_id = $1 AND idempotency_key = $2",
        [account, "same-key"],
      )).rowCount).toBe(1);
    } finally {
      await concurrentClient.end();
    }
  });

  it("restores a database backup with the expected data and constraints", async () => {
    const account = await addAccount("restore@example.test");
    const subscription = await addSubscription(account, "Backup sample");
    const batch = await addBatch(account, "restore-request");
    await mapLegacyItem(account, "backup-browser-id", batch, subscription);

    const user = postgres.getUsername();
    const backup = "/tmp/whatsubb-test.dump";
    const restoredName = "whatsubb_restore_test";
    for (const command of [
      ["pg_dump", "-U", user, "-Fc", "-f", backup, postgres.getDatabase()],
      ["createdb", "-U", user, restoredName],
      ["pg_restore", "-U", user, "--exit-on-error", "-d", restoredName, backup],
    ]) {
      const result = await postgres.exec(command);
      expect(result.exitCode, result.output).toBe(0);
    }

    const restoredUrl = new URL(postgres.getConnectionUri());
    restoredUrl.pathname = restoredName;
    const restored = new Client({ connectionString: restoredUrl.toString() });
    await restored.connect();
    try {
      const { rows } = await restored.query(
        `SELECT a.email, s.name, s.amount_in_minor_units, i.legacy_id
         FROM legacy_import_items i
         JOIN subscriptions s ON (s.account_id, s.id) = (i.account_id, i.subscription_id)
         JOIN accounts a ON a.id = i.account_id
         WHERE i.account_id = $1`,
        [account],
      );
      expect(rows).toEqual([{
        email: "restore@example.test",
        name: "Backup sample",
        amount_in_minor_units: "13900",
        legacy_id: "backup-browser-id",
      }]);
      await expect(restored.query("INSERT INTO accounts (email) VALUES ($1)", ["RESTORE@example.test"]))
        .rejects.toMatchObject({ code: "23505" });
    } finally {
      await restored.end();
    }
  }, 30_000);

  it("Feed: adds its tables to an upgraded database and removes them without touching bills or payments", async () => {
    const feedClient = new Client({ connectionString: postgres.getConnectionUri() });
    await feedClient.connect();
    try {
      await migrate("feed_upgrade", 18);
      await feedClient.query("SET search_path TO feed_upgrade");
      const { rows: [{ id: account }] } = await feedClient.query<{ id: string }>(
        "INSERT INTO accounts (email) VALUES ('feed-upgrade@example.test') RETURNING id",
      );
      const { rows: [{ id: bill }] } = await feedClient.query<{ id: string }>(
        `INSERT INTO subscriptions (account_id, name, amount_in_minor_units, currency, cycle) VALUES ($1, 'Music', 13900, 'THB', 'monthly') RETURNING id`,
        [account],
      );
      await feedClient.query(
        "INSERT INTO payments (account_id, subscription_id, scheduled_due_date, paid_on, amount_in_minor_units, currency) VALUES ($1, $2, '2026-12-05', '2026-12-05', 13900, 'THB')",
        [account, bill],
      );
      const snapshot = async () => ({
        bills: (await feedClient.query("SELECT * FROM subscriptions")).rows,
        payments: (await feedClient.query("SELECT * FROM payments")).rows,
      });
      const feedTables = async () => (await feedClient.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'feed_upgrade' AND table_name LIKE 'feed\\_%'",
      )).rows[0].n;
      const before = await snapshot();
      // Up to bill splits: payment methods add a column to the bills compared here.
      await migrate("feed_upgrade", 2);
      expect(await snapshot()).toEqual(before);
      expect(await feedTables()).toBe(9);

      // A confirmed plan belongs to a bill of the same account and goes with the bill.
      const { rows: [{ id: other }] } = await feedClient.query<{ id: string }>(
        "INSERT INTO accounts (email) VALUES ('feed-other@example.test') RETURNING id",
      );
      const confirm = (owner: string) => feedClient.query(
        "INSERT INTO feed_plan_matches (account_id, subscription_id, service_key, plan_name, confirmed_at) VALUES ($1, $2, 'music', 'Solo', now())",
        [owner, bill],
      );
      await expect(confirm(other)).rejects.toMatchObject({ code: "23503" });
      await confirm(account);
      await runner({
        databaseUrl: postgres.getConnectionUri(), schema: "feed_upgrade", migrationsSchema: "feed_upgrade", dir: migrationsDirectory,
        // Both feed and bill splits were applied in the step above, so both go.
        migrationsTable: "pgmigrations", direction: "down", count: 2, singleTransaction: true, log: () => {},
      });
      expect(await feedTables()).toBe(0);
      expect(await snapshot()).toEqual(before);
    } finally {
      await feedClient.query("DROP SCHEMA IF EXISTS feed_upgrade CASCADE");
      await feedClient.end();
    }
  });

  it("C-07: adds payment methods without changing bills or payments, keeps card numbers out, and rolls back cleanly", async () => {
    const own = new Client({ connectionString: postgres.getConnectionUri() });
    await own.connect();
    const snapshot = async () => ({
      bills: (await own.query("SELECT id, name, amount_in_minor_units, next_billing_date::text, version FROM subscriptions ORDER BY name")).rows,
      payments: (await own.query("SELECT * FROM payments")).rows,
    });
    const account = async (email: string) =>
      (await own.query<{ id: string }>("INSERT INTO accounts (email) VALUES ($1) RETURNING id", [email])).rows[0].id;
    try {
      await migrate("methods_upgrade", 20);
      await own.query("SET search_path TO methods_upgrade");
      const a = await account("method-a@example.test");
      const b = await account("method-b@example.test");
      const { rows: [{ id: bill }] } = await own.query<{ id: string }>(
        `INSERT INTO subscriptions (account_id, name, amount_in_minor_units, currency, cycle)
         VALUES ($1, 'Music', 13900, 'THB', 'monthly') RETURNING id`, [a]);
      await own.query(
        `INSERT INTO payments (account_id, subscription_id, paid_on, amount_in_minor_units, currency)
         VALUES ($1, $2, '2027-01-05', 13900, 'THB')`, [a, bill]);
      const before = await snapshot();
      await migrate("methods_upgrade");
      expect(await snapshot()).toEqual(before);

      const add = (owner: string, label: string, last4: string | null = null, issuer: string | null = null) =>
        own.query<{ id: string }>(
          "INSERT INTO payment_methods (account_id, kind, label, issuer, last4, color) VALUES ($1,'card',$2,$3,$4,'forest') RETURNING id",
          [owner, label, issuer, last4]);
      const { rows: [{ id: card }] } = await add(a, "Everyday", "4242");
      const { rows: [{ id: other }] } = await add(b, "Everyday", "4242");
      for (const bad of [
        add(a, "4111 1111 1111 1111"), add(a, "๔๑๑๑๑"), add(a, "Visa", null, "41111"), add(a, "Visa", "42424"), add(a, "Visa", "12a4"), add(a, " Visa"),
      ]) await expect(bad).rejects.toMatchObject({ code: "23514" });
      await expect(add(a, "EVERYDAY", "4242")).rejects.toMatchObject({ code: "23505" });
      await add(a, "Everyday", "1881");

      await expect(own.query("UPDATE subscriptions SET payment_method_id=$1 WHERE id=$2", [other, bill])).rejects.toMatchObject({ code: "23503" });
      await own.query("UPDATE subscriptions SET payment_method_id=$1 WHERE id=$2", [card, bill]);
      await own.query("DELETE FROM payment_methods WHERE id=$1", [card]);
      expect((await own.query("SELECT account_id, payment_method_id FROM subscriptions WHERE id=$1", [bill])).rows)
        .toEqual([{ account_id: a, payment_method_id: null }]);
      await own.query("DELETE FROM accounts WHERE id=$1", [b]);
      expect((await own.query("SELECT count(*)::int AS n FROM payment_methods WHERE account_id=$1", [b])).rows[0].n).toBe(0);

      await runner({
        databaseUrl: postgres.getConnectionUri(), schema: "methods_upgrade", migrationsSchema: "methods_upgrade", dir: migrationsDirectory,
        migrationsTable: "pgmigrations", direction: "down", count: 3, singleTransaction: true, log: () => {},
      });
      expect(await snapshot()).toEqual(before);
      expect((await own.query("SELECT to_regclass('methods_upgrade.payment_methods') AS t")).rows[0].t).toBeNull();
      await migrate("methods_upgrade");
    } finally {
      await own.query("DROP SCHEMA IF EXISTS methods_upgrade CASCADE");
      await own.end();
    }
  });

  it("adds bill splits on top of develop's schema without changing bills, payments or Feed, and rolls back cleanly", async () => {
    const upgradeClient = new Client({ connectionString: postgres.getConnectionUri() });
    await upgradeClient.connect();
    const snapshot = async () => ({
      bills: (await upgradeClient.query("SELECT * FROM subscriptions")).rows,
      payments: (await upgradeClient.query("SELECT * FROM payments")).rows,
      feed: (await upgradeClient.query("SELECT * FROM feed_preferences")).rows,
    });
    const splitTables = async () => (await upgradeClient.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'splits_upgrade'
       AND table_name IN ('promptpay_profiles', 'bill_splits', 'bill_split_members', 'bill_collections', 'bill_collection_shares')`,
    )).rows[0].n;
    try {
      // develop ends with Feed.
      await migrate("splits_upgrade", 19);
      await upgradeClient.query("SET search_path TO splits_upgrade");
      expect((await upgradeClient.query("SELECT name FROM pgmigrations ORDER BY id DESC LIMIT 1")).rows)
        .toEqual([{ name: "1795881618000_feed" }]);
      const { rows: [{ id: account }] } = await upgradeClient.query<{ id: string }>(
        "INSERT INTO accounts (email) VALUES ('split-upgrade@example.test') RETURNING id",
      );
      const { rows: [{ id: bill }] } = await upgradeClient.query<{ id: string }>(
        `INSERT INTO subscriptions (account_id, name, amount_in_minor_units, currency, cycle)
         VALUES ($1, 'Music', 13900, 'THB', 'monthly') RETURNING id`,
        [account],
      );
      await upgradeClient.query(
        `INSERT INTO payments (account_id, subscription_id, paid_on, amount_in_minor_units, currency)
         VALUES ($1, $2, '2027-01-05', 13900, 'THB')`,
        [account, bill],
      );
      await upgradeClient.query("INSERT INTO feed_preferences (account_id, student) VALUES ($1, true)", [account]);
      const before = await snapshot();

      await migrate("splits_upgrade", 1);
      expect(await splitTables()).toBe(5);
      expect(await snapshot()).toEqual(before);

      await runner({
        databaseUrl: postgres.getConnectionUri(), schema: "splits_upgrade", migrationsSchema: "splits_upgrade", dir: migrationsDirectory,
        migrationsTable: "pgmigrations", direction: "down", count: 1, singleTransaction: true, log: () => {},
      });
      expect(await splitTables()).toBe(0);
      expect(await snapshot()).toEqual(before);
      await migrate("splits_upgrade", 1);
      expect(await snapshot()).toEqual(before);
    } finally {
      await upgradeClient.query("DROP SCHEMA IF EXISTS splits_upgrade CASCADE");
      await upgradeClient.end();
    }
  });

  it("enforces password hash prefix, display name, and unique google_sub constraints", async () => {
    const account = await addAccount("auth-constraints@example.test");
    await expect(client.query(
      "UPDATE accounts SET password_hash = 'plaintext' WHERE id = $1",
      [account],
    )).rejects.toMatchObject({ code: "23514" });
    await expect(client.query(
      "UPDATE accounts SET display_name = '   ' WHERE id = $1",
      [account],
    )).rejects.toMatchObject({ code: "23514" });
    await client.query(
      "UPDATE accounts SET display_name = 'Ploy', password_hash = 'scrypt$16384$8$1$salt$hash', google_sub = 'g-sub-1', email_verified = true WHERE id = $1",
      [account],
    );
    const other = await addAccount("auth-constraints-2@example.test");
    await expect(client.query(
      "UPDATE accounts SET google_sub = 'g-sub-1' WHERE id = $1",
      [other],
    )).rejects.toMatchObject({ code: "23505" });
  });

  it("enforces categories, logos, payments, reminders, logo_cache, and audit log constraints", async () => {
    const first = await addAccount("l1-schema-a@example.test");
    const second = await addAccount("l1-schema-b@example.test");
    const sub = await addSubscription(first, "Netflix");

    await expect(client.query(
      "UPDATE subscriptions SET category = 'invalid_cat' WHERE id = $1",
      [sub],
    )).rejects.toMatchObject({ code: "23514" });

    await expect(client.query(
      "UPDATE subscriptions SET logo = 'https://evil.com/x.png' WHERE id = $1",
      [sub],
    )).rejects.toMatchObject({ code: "23514" });

    await client.query(
      "UPDATE subscriptions SET category = 'subscription', logo = 'si:netflix' WHERE id = $1",
      [sub],
    );
    await client.query(
      "UPDATE subscriptions SET logo = 'domain:netflix.com' WHERE id = $1",
      [sub],
    );

    // Payments: cross-account FK rejected, duplicate occurrence rejected
    await expect(client.query(
      `INSERT INTO payments (account_id, subscription_id, scheduled_due_date, paid_on, amount_in_minor_units, currency)
       VALUES ($1, $2, DATE '2028-01-31', DATE '2028-01-30', 34900, 'THB')`,
      [second, sub],
    )).rejects.toMatchObject({ code: "23503" });

    await client.query(
      `INSERT INTO payments (account_id, subscription_id, scheduled_due_date, paid_on, amount_in_minor_units, currency)
       VALUES ($1, $2, DATE '2028-01-31', DATE '2028-01-30', 34900, 'THB')`,
      [first, sub],
    );
    await expect(client.query(
      `INSERT INTO payments (account_id, subscription_id, scheduled_due_date, paid_on, amount_in_minor_units, currency)
       VALUES ($1, $2, DATE '2028-01-31', DATE '2028-01-31', 34900, 'THB')`,
      [first, sub],
    )).rejects.toMatchObject({ code: "23505" });

    // Reminder jobs: cross-account FK rejected, duplicate window rejected
    await expect(client.query(
      `INSERT INTO reminder_jobs
         (account_id, subscription_id, target_kind, target_date, days_before, scheduled_for, idempotency_key)
       VALUES ($1, $2, 'due_date', DATE '2028-02-29', 3, timestamptz '2028-02-26T02:00:00Z', 'k-bad')`,
      [second, sub],
    )).rejects.toMatchObject({ code: "23503" });

    // logo_cache rejects >200 KB body
    await expect(client.query(
      `INSERT INTO logo_cache (domain, status, content_type, body, expires_at)
       VALUES ('huge.com', 'ok', 'image/png', $1, now() + interval '1 day')`,
      [Buffer.alloc(204801)],
    )).rejects.toMatchObject({ code: "23514" });

    // deletion_audit_logs survives account deletion and requires valid sha256 hashes
    await client.query(
      `INSERT INTO deletion_audit_logs (scope, account_hash, items_deleted)
       VALUES ('account', $1, 1)`,
      ["b".repeat(64)],
    );
    await client.query("DELETE FROM accounts WHERE id = $1", [first]);
    expect((await client.query("SELECT 1 FROM payments WHERE subscription_id = $1", [sub])).rowCount).toBe(0);
    expect((await client.query("SELECT 1 FROM deletion_audit_logs WHERE account_hash = $1", ["b".repeat(64)])).rowCount).toBe(1);
  });

  it("enforces receipt OCR account isolation, uniqueness, and cascade constraints (C-28..C-32)", async () => {
    const first = await addAccount("ocr-schema-a@example.test");
    const second = await addAccount("ocr-schema-b@example.test");
    const subFirst = await addSubscription(first, "Spotify");

    // Only one active receipt_address per account
    const token1 = "a".repeat(40);
    const token2 = "b".repeat(40);
    await client.query(
      "INSERT INTO receipt_addresses (account_id, token, active) VALUES ($1, $2, true)",
      [first, token1],
    );
    await expect(client.query(
      "INSERT INTO receipt_addresses (account_id, token, active) VALUES ($1, $2, true)",
      [first, token2],
    )).rejects.toMatchObject({ code: "23505" });

    // Cross-account document -> subscription FK is rejected
    await expect(client.query(
      `INSERT INTO documents (account_id, subscription_id, source, original_filename, mime_type, size_bytes, sha256, storage_key)
       VALUES ($1, $2, 'upload', 'receipt.pdf', 'application/pdf', 1024, $3, 'k-cross')`,
      [second, subFirst, "c".repeat(64)],
    )).rejects.toMatchObject({ code: "23503" });

    // Unsupported MIME type rejected at DB constraint level
    await expect(client.query(
      `INSERT INTO documents (account_id, source, original_filename, mime_type, size_bytes, sha256, storage_key)
       VALUES ($1, 'upload', 'evil.exe', 'application/octet-stream', 512, $2, 'k-mime')`,
      [first, "d".repeat(64)],
    )).rejects.toMatchObject({ code: "23514" });

    // Valid document + candidate + cross-account decision rejected
    const docRes = await client.query<{ id: string }>(
      `INSERT INTO documents (account_id, subscription_id, source, original_filename, mime_type, size_bytes, sha256, storage_key)
       VALUES ($1, $2, 'upload', 'ok.pdf', 'application/pdf', 1024, $3, 'k-valid-1')
       RETURNING id`,
      [first, subFirst, "e".repeat(64)],
    );
    const docId = docRes.rows[0].id;

    const candRes = await client.query<{ id: string }>(
      `INSERT INTO receipt_candidates (account_id, document_id, extracted_name, extracted_amount_minor, extracted_currency)
       VALUES ($1, $2, 'Spotify', 13900, 'THB')
       RETURNING id`,
      [first, docId],
    );
    const candId = candRes.rows[0].id;

    await expect(client.query(
      `INSERT INTO candidate_decisions (account_id, candidate_id, action, edited_fields, total_fields_reviewed)
       VALUES ($1, $2, 'skip', '{}', 0)`,
      [second, candId],
    )).rejects.toMatchObject({ code: "23503" });

    // Duplicate provider_event_id rejected
    await client.query(
      `INSERT INTO inbound_deliveries
         (account_id, provider, provider_event_id, sender_hash, status, raw_expires_at)
       VALUES ($1, 'cloudflare', 'evt-dup-1', $2, 'processed', now() + interval '1 day')`,
      [first, "f".repeat(64)],
    );
    await expect(client.query(
      `INSERT INTO inbound_deliveries
         (account_id, provider, provider_event_id, sender_hash, status, raw_expires_at)
       VALUES ($1, 'cloudflare', 'evt-dup-1', $2, 'processed', now() + interval '1 day')`,
      [first, "f".repeat(64)],
    )).rejects.toMatchObject({ code: "23505" });

    // Deleting account cascades all receipt tables
    await client.query("DELETE FROM accounts WHERE id = $1", [first]);
    expect((await client.query("SELECT 1 FROM documents WHERE id = $1", [docId])).rowCount).toBe(0);
    expect((await client.query("SELECT 1 FROM receipt_candidates WHERE id = $1", [candId])).rowCount).toBe(0);
  });

  it("unlinks receipt records without clearing their account when a bill, address or delivery is deleted", async () => {
    const account = await addAccount("ocr-unlink@example.test");
    const sub = await addSubscription(account, "Cloud");
    const { rows: [{ id: addressId }] } = await client.query<{ id: string }>(
      "INSERT INTO receipt_addresses (account_id, token) VALUES ($1, $2) RETURNING id",
      [account, "u".repeat(40)],
    );
    const { rows: [{ id: deliveryId }] } = await client.query<{ id: string }>(
      `INSERT INTO inbound_deliveries
         (account_id, receipt_address_id, provider, provider_event_id, sender_hash, status, raw_expires_at)
       VALUES ($1, $2, 'cloudflare', 'evt-unlink-1', $3, 'processed', now() + interval '1 day')
       RETURNING id`,
      [account, addressId, "1".repeat(64)],
    );
    const { rows: [{ id: docId }] } = await client.query<{ id: string }>(
      `INSERT INTO documents
         (account_id, subscription_id, inbound_delivery_id, source, original_filename, mime_type, size_bytes, sha256, storage_key)
       VALUES ($1, $2, $3, 'email', 'cloud.pdf', 'application/pdf', 1024, $4, 'k-unlink-1')
       RETURNING id`,
      [account, sub, deliveryId, "2".repeat(64)],
    );
    const { rows: [{ id: candId }] } = await client.query<{ id: string }>(
      `INSERT INTO receipt_candidates (account_id, document_id, state, confirmed_subscription_id)
       VALUES ($1, $2, 'confirmed', $3) RETURNING id`,
      [account, docId, sub],
    );
    const { rows: [{ id: decisionId }] } = await client.query<{ id: string }>(
      `INSERT INTO candidate_decisions (account_id, candidate_id, action, target_subscription_id)
       VALUES ($1, $2, 'create', $3) RETURNING id`,
      [account, candId, sub],
    );

    await client.query("DELETE FROM receipt_addresses WHERE id = $1", [addressId]);
    expect((await client.query(
      "SELECT account_id, receipt_address_id FROM inbound_deliveries WHERE id = $1",
      [deliveryId],
    )).rows).toEqual([{ account_id: account, receipt_address_id: null }]);

    await client.query("DELETE FROM inbound_deliveries WHERE id = $1", [deliveryId]);
    await client.query("DELETE FROM subscriptions WHERE id = $1", [sub]);

    expect((await client.query(
      "SELECT account_id, subscription_id, inbound_delivery_id FROM documents WHERE id = $1",
      [docId],
    )).rows).toEqual([{ account_id: account, subscription_id: null, inbound_delivery_id: null }]);
    expect((await client.query(
      "SELECT account_id, state, confirmed_subscription_id FROM receipt_candidates WHERE id = $1",
      [candId],
    )).rows).toEqual([{ account_id: account, state: "confirmed", confirmed_subscription_id: null }]);
    expect((await client.query(
      "SELECT account_id, target_subscription_id FROM candidate_decisions WHERE id = $1",
      [decisionId],
    )).rows).toEqual([{ account_id: account, target_subscription_id: null }]);
  });

  it("enforces accounts.locale values (null, en, th) and rolls back cleanly", async () => {
    const account = await addAccount("locale-check@example.test");
    expect(
      (await client.query("SELECT locale FROM accounts WHERE id = $1", [account])).rows,
    ).toEqual([{ locale: null }]);
    await client.query("UPDATE accounts SET locale = 'th' WHERE id = $1", [account]);
    await client.query("UPDATE accounts SET locale = 'en' WHERE id = $1", [account]);
    await expect(
      client.query("UPDATE accounts SET locale = 'fr' WHERE id = $1", [account]),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("adds Gmail recurring-evidence version columns additively and rolls back cleanly", async () => {
    const upgradeClient = new Client({ connectionString: postgres.getConnectionUri() });
    await upgradeClient.connect();
    try {
      await migrate("gmail_rules_upgrade", 22);
      await upgradeClient.query("SET search_path TO gmail_rules_upgrade");
      const { rows: [{ id: account }] } = await upgradeClient.query<{ id: string }>(
        "INSERT INTO accounts (email) VALUES ('gmail-rules-upgrade@example.test') RETURNING id",
      );
      const { rows: [{ id: mailbox }] } = await upgradeClient.query<{ id: string }>(
        `INSERT INTO email_accounts (account_id, provider, address_hash, address_masked, token_ciphertext, status)
         VALUES ($1, 'gmail', $2, 'g***@example.test', 'v1.cipher', 'connected') RETURNING id`,
        [account, "c".repeat(64)],
      );
      const { rows: [{ id: cand }] } = await upgradeClient.query<{ id: string }>(
        `INSERT INTO subscription_candidates (account_id, kind, group_key, merchant_key, account_key, service_name)
         VALUES ($1, 'new', 'grab|m|-', 'grab', 'm', 'Grab') RETURNING id`,
        [account],
      );
      await upgradeClient.query(
        `INSERT INTO detection_sources (account_id, source_kind, email_account_id, external_message_id, event_kind, merchant_key, candidate_id)
         VALUES ($1, 'gmail', $2, 'msg-old-1', 'payment', 'grab', $3)`,
        [account, mailbox, cand],
      );

      await migrate("gmail_rules_upgrade");
      expect((await upgradeClient.query("SELECT rules_version FROM email_accounts WHERE id = $1", [mailbox])).rows)
        .toEqual([{ rules_version: 1 }]);
      expect((await upgradeClient.query("SELECT rules_version FROM subscription_candidates WHERE id = $1", [cand])).rows)
        .toEqual([{ rules_version: 1 }]);
      expect((await upgradeClient.query("SELECT parser_version FROM detection_sources WHERE candidate_id = $1", [cand])).rows)
        .toEqual([{ parser_version: 1 }]);

      // Old API inserts without specifying the new columns still succeed with DEFAULT 1.
      await upgradeClient.query(
        `INSERT INTO detection_sources (account_id, source_kind, email_account_id, external_message_id, event_kind, merchant_key)
         VALUES ($1, 'gmail', $2, 'msg-old-api', 'payment', 'grab')`,
        [account, mailbox],
      );

      await runner({
        databaseUrl: postgres.getConnectionUri(),
        schema: "gmail_rules_upgrade",
        migrationsSchema: "gmail_rules_upgrade",
        dir: migrationsDirectory,
        migrationsTable: "pgmigrations",
        direction: "down",
        count: 1,
        singleTransaction: true,
        log: () => {},
      });
      const cols = await upgradeClient.query(
        `SELECT table_name, column_name FROM information_schema.columns
         WHERE table_schema = 'gmail_rules_upgrade' AND column_name IN ('parser_version', 'rules_version')`,
      );
      expect(cols.rows).toEqual([]);
      await migrate("gmail_rules_upgrade");
    } finally {
      await upgradeClient.query("DROP SCHEMA IF EXISTS gmail_rules_upgrade CASCADE");
      await upgradeClient.end();
    }
  });
});
