import assert from "node:assert/strict";
import { After, Before, Given, Then, When, type DataTable, type IWorld } from "@cucumber/cucumber";
import { DiscoveryService } from "../../apps/api/src/discovery/discovery-service";
import { FixtureGmailClient } from "../../apps/api/src/discovery/gmail";
import { DeterministicFakeOcrExtractor } from "../../apps/api/src/receipts/ocr-adapter";
import { ReceiptOcrService } from "../../apps/api/src/receipts/receipt-service";
import { MemoryDocumentStorage } from "../../apps/api/src/receipts/storage";
import { buildSyntheticDocumentBytes } from "../../eval/receipts/fixtures";
import { monthlyTotalMinorUnitsByCurrency, type Bill } from "../../lib/bills";
import { call, json, signUp, startApi, stopApi } from "./support/api";

// The real discovery pipeline and review API. Every email and receipt is synthetic:
// Gmail is the product's fixture client and OCR is the deterministic fake.
interface DiscoveryWorld extends IWorld {
  api: Awaited<ReturnType<typeof startApi>>;
  gmail: FixtureGmailClient;
  cookie: string;
  mailbox: string;
  historyId: number;
}

interface Card {
  id: string;
  serviceName: string;
  billingAccount: string | null;
  amountInMinorUnits: number | null;
  currency: string;
  cycle: string | null;
  renewalDate: string | null;
}

type Tracked = Bill & { status: string };

Before({ tags: "@discovery", timeout: 120_000 }, async function (this: DiscoveryWorld) {
  this.gmail = new FixtureGmailClient();
  this.historyId = 10;
  this.api = await startApi("2026-12-19T03:00:00Z", {
    receiptOcr: {
      storage: new MemoryDocumentStorage(),
      ocrExtractor: new DeterministicFakeOcrExtractor(),
      logger: () => {},
    },
    discovery: {
      gmailClient: this.gmail,
      tokenEncryptionKey: Buffer.alloc(32, 9).toString("base64"),
      logger: () => {},
    },
  });
});

After({ tags: "@discovery", timeout: 30_000 }, async function (this: DiscoveryWorld) {
  await stopApi(this.api);
});

async function drain(world: DiscoveryWorld) {
  await world.api.app.get(ReceiptOcrService).drain();
  await world.api.app.get(DiscoveryService).drain();
}

async function get<T>(world: DiscoveryWorld, path: string): Promise<T> {
  return json<T>(await call(world.api, path, "GET", undefined, world.cookie));
}

const waiting = (world: DiscoveryWorld) => get<Card[]>(world, "/review/candidates");

async function card(world: DiscoveryWorld, name: string): Promise<Card> {
  const found = (await waiting(world)).find((item) => item.serviceName === name);
  assert(found, `No item waiting for ${name}`);
  return found;
}

async function tracked(world: DiscoveryWorld, name: string): Promise<Tracked> {
  const matches = (await get<Tracked[]>(world, "/subscriptions")).filter((s) => s.name === name);
  assert.equal(matches.length, 1, `expected one subscription called ${name}`);
  assert.equal(matches[0].status, "active");
  return matches[0];
}

function confirm(world: DiscoveryWorld, item: Card, cookie = world.cookie, extra: object = {}) {
  return call(world.api, `/review/candidates/${item.id}/confirm`, "POST", {
    fields: {
      name: item.serviceName,
      amountInMinorUnits: item.amountInMinorUnits,
      currency: item.currency,
      cycle: item.cycle,
      renewalDate: item.renewalDate,
      billingAccount: item.billingAccount,
      ...extra,
    },
  }, cookie);
}

async function sync(world: DiscoveryWorld) {
  await json(await call(world.api, `/email-accounts/${world.mailbox}/sync`, "POST", {}, world.cookie), 202);
  await drain(world);
}

function deliver(world: DiscoveryWorld, subject: string, from: string, receivedAt: string, text: string, label = "INBOX") {
  world.historyId += 1;
  world.gmail.messages.push({
    id: `mail-${world.historyId}`,
    historyId: world.historyId,
    from,
    subject,
    receivedAt,
    text,
    labelIds: [label],
  });
}

function deliverReceipts(world: DiscoveryWorld, table: DataTable) {
  for (const row of table.hashes()) {
    deliver(
      world,
      `Your ${row.merchant} receipt`,
      `${row.merchant} <billing@${row.merchant.toLowerCase()}.example>`,
      `${row.paidOn}T02:00:00Z`,
      [
        "Payment received",
        `Service: ${row.merchant}`,
        `Account: ${row.account}`,
        ...(row.invoice ? [`Invoice No: ${row.invoice}`] : []),
        `Payment date: ${row.paidOn}`,
        ...(row.cycle ? [`Billing cycle: ${row.cycle}`] : []),
        `Total: THB ${row.amount}`,
      ].join("\n"),
      row.folder?.toUpperCase(),
    );
  }
}

Given("a user with Gmail connected", async function (this: DiscoveryWorld) {
  this.cookie = await signUp(this.api, "finder@example.test");
  const start = await json<{ authorizationUrl: string }>(
    await call(this.api, "/email-accounts/gmail/connect", "POST", { rangeDays: 90 }, this.cookie),
  );
  const state = new URL(start.authorizationUrl).searchParams.get("state")!;
  const callback = await call(
    this.api, `/email-accounts/gmail/callback?state=${encodeURIComponent(state)}&code=ok`,
    "GET", undefined, this.cookie,
  );
  assert.match(callback.headers.get("location") ?? "", /gmail=connected/);
  await drain(this);
  this.mailbox = (await get<{ accounts: { id: string }[] }>(this, "/email-accounts")).accounts[0].id;
});

Given("Gmail holds these receipts:", function (this: DiscoveryWorld, table: DataTable) {
  deliverReceipts(this, table);
});

Given("Gmail holds these other emails:", function (this: DiscoveryWorld, table: DataTable) {
  for (const row of table.hashes()) {
    deliver(this, row.subject, "StreamBox <billing@streambox.example>", "2026-12-06T02:00:00Z", row.body);
  }
});

Given("the user scans a receipt from {string} numbered {string} for {float} paid {string}", async function (
  this: DiscoveryWorld, merchant: string, invoice: string, amount: number, paidOn: string,
) {
  await call(this.api, "/receipt-ocr/consent", "POST", { accepted: true }, this.cookie);
  const file = buildSyntheticDocumentBytes("png", [
    "Payment Receipt",
    `Service: ${merchant}`,
    `Invoice No: ${invoice}`,
    "Billing Cycle: Monthly",
    `Total: THB ${amount.toFixed(2)}`,
    `Paid Date: ${paidOn}`,
  ].join("\n"));
  await json(await call(this.api, "/documents", "POST", {
    filename: "receipt.png",
    contentBase64: file.bytes.toString("base64"),
    runOcr: true,
  }, this.cookie), 201);
  await drain(this);
});

Given("the user's Gmail access is revoked", function (this: DiscoveryWorld) {
  this.gmail.revokedTokens.add("fixture-refresh-ok");
});

Then("no Gmail search has started", async function (this: DiscoveryWorld) {
  assert.deepEqual(await get(this, `/email-accounts/${this.mailbox}/jobs`), []);
});

When("the user searches Gmail for the last {int} days", async function (this: DiscoveryWorld, rangeDays: number) {
  await json(await call(this.api, `/email-accounts/${this.mailbox}/sync`, "POST", { rangeDays }, this.cookie), 202);
  await drain(this);
});

Then("the only Gmail search covers {int} days", async function (this: DiscoveryWorld, days: number) {
  const jobs = await get<{ rangeDays: number }[]>(this, `/email-accounts/${this.mailbox}/jobs`);
  assert.deepEqual(jobs.map((job) => job.rangeDays), [days]);
});

When("the mailbox is synced", async function (this: DiscoveryWorld) {
  await sync(this);
});

When("Gmail receives these receipts on {string}:", async function (
  this: DiscoveryWorld, today: string, table: DataTable,
) {
  this.api.now = new Date(today + "T03:00:00Z");
  deliverReceipts(this, table);
  await sync(this);
});

When("the user confirms {string}", async function (this: DiscoveryWorld, name: string) {
  await json(await confirm(this, await card(this, name)));
});

When("the user confirms {string} as monthly", async function (this: DiscoveryWorld, name: string) {
  await json(await confirm(this, await card(this, name), this.cookie, {
    cycle: "monthly",
    renewalDate: "2027-01-01",
  }));
});

When("the user accepts the new price of {string}", async function (this: DiscoveryWorld, name: string) {
  const item = await card(this, name);
  await json(await call(this.api, `/review/candidates/${item.id}/confirm`, "POST", {}, this.cookie));
});

When("the user dismisses {string} as {string}", async function (
  this: DiscoveryWorld, name: string, reason: string,
) {
  const item = await card(this, name);
  await json(await call(this.api, `/review/candidates/${item.id}/dismiss`, "POST", { reason }, this.cookie));
});

Then("{int} item(s) is/are waiting for review", async function (this: DiscoveryWorld, count: number) {
  assert.equal((await waiting(this)).length, count);
  assert.equal((await get<{ pendingCount: number }>(this, "/review/summary")).pendingCount, count);
});

Then("the items waiting for review are {string}", async function (this: DiscoveryWorld, names: string) {
  assert.deepEqual((await waiting(this)).map((item) => item.serviceName).sort(), names.split(", "));
});

Then("the confirmed monthly total is {int} satang {word}", async function (
  this: DiscoveryWorld, expected: number, currency: string,
) {
  assert(currency === "THB" || currency === "USD");
  const bills = await get<Tracked[]>(this, "/subscriptions");
  assert.equal(monthlyTotalMinorUnitsByCurrency(bills).get(currency) ?? 0, expected);
});

Then("no reminder is scheduled", async function (this: DiscoveryWorld) {
  const { rows } = await this.api.pool.query("SELECT count(*)::int AS n FROM reminder_jobs");
  assert.equal(rows[0].n, 0);
});

Then("{string} is tracked monthly at {int} satang", async function (
  this: DiscoveryWorld, name: string, amount: number,
) {
  const bill = await tracked(this, name);
  assert.equal(bill.cycle, "monthly");
  assert.equal(bill.amountInMinorUnits, amount);
});

Then("{string} is next billed on {string}", async function (this: DiscoveryWorld, name: string, date: string) {
  assert.equal((await tracked(this, name)).nextBillingDate, date);
});

Then("{string} has {int} payments totalling {int} satang", async function (
  this: DiscoveryWorld, name: string, count: number, total: number,
) {
  const bill = await tracked(this, name);
  const history = await get<{ amountInMinorUnits: number }[]>(this, `/subscriptions/${bill.id}/payments`);
  assert.equal(history.length, count);
  assert.equal(history.reduce((sum, p) => sum + p.amountInMinorUnits, 0), total);
});

Then("confirming {string} is refused for its missing billing cycle", async function (
  this: DiscoveryWorld, name: string,
) {
  const res = await confirm(this, await card(this, name), this.cookie, { renewalDate: "2027-01-01" });
  const body = await json<{ errors: Record<string, string> }>(res, 422);
  assert.deepEqual(Object.keys(body.errors), ["cycle"]);
});

Then("another user cannot see or confirm {string}", async function (this: DiscoveryWorld, name: string) {
  const item = await card(this, name);
  const stranger = await signUp(this.api, "stranger@example.test");
  assert.deepEqual(await json(await call(this.api, "/review/candidates", "GET", undefined, stranger)), []);
  assert.equal((await confirm(this, item, stranger)).status, 404);
  assert.deepEqual(await json(await call(this.api, "/subscriptions", "GET", undefined, stranger)), []);
});

Then("the user is asked to reconnect Gmail", async function (this: DiscoveryWorld) {
  const { accounts } = await get<{ accounts: { status: string; latestJob: { errorMessage: string } }[] }>(
    this, "/email-accounts",
  );
  assert.equal(accounts[0].status, "revoked");
  assert.match(accounts[0].latestJob.errorMessage, /Reconnect Gmail/);
});
