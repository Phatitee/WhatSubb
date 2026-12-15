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
      { name: "1795881603000_auth_password_google" },
      { name: "1795881604000_auth_code_pending_credentials" },
      { name: "1795881605000_pending_signup_token" },
    ]);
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
         VALUES ($1, 'Saved subscription', 9999999900, 'THB', 'annual')`,
        [id],
      );

      await migrate("upgrade_test");
      const { rows } = await upgradeClient.query(
        "SELECT name, amount_in_minor_units, version FROM subscriptions WHERE account_id = $1",
        [id],
      );
      expect(rows).toEqual([{ name: "Saved subscription", amount_in_minor_units: "9999999900", version: 1 }]);
      expect((await upgradeClient.query("SELECT name FROM pgmigrations")).rowCount).toBe(6);
      const { rows: acctRows } = await upgradeClient.query(
        "SELECT display_name, password_hash, email_verified, google_sub FROM accounts WHERE id = $1",
        [id],
      );
      expect(acctRows).toEqual([{
        display_name: null,
        password_hash: null,
        email_verified: false,
        google_sub: null,
      }]);
    } finally {
      await upgradeClient.end();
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
});
