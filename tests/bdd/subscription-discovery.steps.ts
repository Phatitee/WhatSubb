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

Given("Gmail holds these subscription receipts without a cycle:", function (this: DiscoveryWorld, table: DataTable) {
  for (const row of table.hashes()) {
    deliver(
      this,
      `Your ${row.merchant} subscription receipt`,
      `${row.merchant} <billing@${row.merchant.toLowerCase()}.example>`,
      `${row.paidOn}T02:00:00Z`,
      [
        "Subscription payment received",
        `Service: ${row.merchant}`,
        `Account: ${row.account}`,
        ...(row.invoice ? [`Invoice No: ${row.invoice}`] : []),
        `Payment date: ${row.paidOn}`,
        `Total: THB ${row.amount}`,
      ].join("\n"),
      row.folder?.toUpperCase(),
    );
  }
});

Given("Gmail holds ordinary one-off purchase receipts with ads and footers", function (this: DiscoveryWorld) {
  const rideDates = [
    "2026-10-01", "2026-10-02", "2026-10-02", "2026-10-05", "2026-10-09",
    "2026-10-12", "2026-10-14", "2026-10-19", "2026-10-21", "2026-10-25",
    "2026-10-29", "2026-11-03", "2026-11-04", "2026-11-08", "2026-11-15",
    "2026-11-18", "2026-11-22", "2026-11-27", "2026-12-02", "2026-12-09",
    "2026-12-15",
  ];
  const fares = [
    "165.00", "92.00", "210.00", "145.00", "88.00", "320.00", "115.00",
    "178.00", "95.00", "240.00", "132.00", "185.00", "76.00", "290.00",
    "154.00", "110.00", "205.00", "168.00", "124.00", "260.00", "149.00",
  ];
  for (let i = 0; i < rideDates.length; i += 1) {
    deliver(
      this,
      "Your Grab E-Receipt",
      "Grab <no-reply@grab.example>",
      `${rideDates[i]}T08:00:00Z`,
      [
        "Hope you enjoyed your ride!",
        `Booking ID: ADR-${10000 + i}`,
        "Total",
        `THB ${fares[i]}`,
        "Save more on every ride! Subscribe to GrabUnlimited for THB 19/month. Try free for 30 days.",
        "Manage your subscription preferences | Unsubscribe",
      ].join("\n"),
    );
  }
  deliver(
    this,
    "ใบเสร็จรับเงินอิเล็กทรอนิกส์ My Lotus's",
    "My Lotus's <ereceipt@lotuss.example>",
    "2026-12-10T11:20:00Z",
    [
      "My Lotus's e-Receipt",
      "หมายเลขสมาชิก My Lotus's Member: 882104",
      "ยอดรวมสุทธิ",
      "348.50 บาท",
      "คะแนนสมาชิกสะสม: 120 แต้ม",
      "หากไม่ต้องการรับอีเมลข่าวสาร ยกเลิกการรับข่าวสาร",
    ].join("\n"),
  );
  deliver(
    this,
    "Payment Receipt from Upwork",
    "Upwork <donotreply@upwork.example>",
    "2026-12-08T09:00:00Z",
    [
      "Thank you for your payment",
      "Milestone 1: Logo design",
      "Total",
      "$150.00",
      "Manage your subscription preferences | Unsubscribe",
    ].join("\n"),
  );
  deliver(
    this,
    "Your receipt from OpenRouter, Inc",
    "OpenRouter, Inc <receipts@openrouter.example>",
    "2026-12-12T04:00:00Z",
    [
      "Receipt from OpenRouter, Inc",
      "Amount paid",
      "$10.00",
      "OpenRouter API Credits purchase",
      "Total",
      "$10.00",
    ].join("\n"),
  );
});

Given("Gmail holds real recurring subscription and Thai bill receipts with HTML next-line totals", function (this: DiscoveryWorld) {
  deliver(
    this,
    "Your Netflix membership receipt",
    "Netflix <info@account.netflix.example>",
    "2026-12-15T02:00:00Z",
    [
      "Payment received",
      "Your Netflix monthly membership has been renewed.",
      "Total",
      "THB 419.00",
      "Next billing date",
      "January 15, 2027",
    ].join("\n"),
  );
  deliver(
    this,
    "Your GrabUnlimited subscription receipt",
    "Grab <no-reply@grab.example>",
    "2026-12-15T01:00:00Z",
    [
      "Payment received",
      "Plan: GrabUnlimited Monthly",
      "Your GrabUnlimited membership has been renewed automatically.",
      "Total",
      "THB 19.00",
      "Next billing date: 2027-01-15",
    ].join("\n"),
  );
  deliver(
    this,
    "Your Upwork Freelancer Plus membership receipt",
    "Upwork <billing@upwork.example>",
    "2026-12-12T02:00:00Z",
    [
      "Payment received",
      "Plan: Freelancer Plus (Monthly)",
      "Auto-renew enabled",
      "Amount paid",
      "$20.00",
    ].join("\n"),
  );
  deliver(
    this,
    "ใบเสร็จรับเงินค่าบริการรายเดือน AIS",
    "AIS <ebill@ais.example>",
    "2026-12-05T05:00:00Z",
    [
      "ใบเสร็จรับเงิน/ใบกำกับภาษี",
      "บริการ: AIS Postpaid",
      "ค่าโทรศัพท์รายเดือน รอบบิล 11/2569",
      "ชำระค่าบริการเรียบร้อย",
      "วันที่ชำระ: 5 ธ.ค. 2569",
      "ยอดชำระทั้งสิ้น",
      "640.93 บาท",
    ].join("\n"),
  );
});

Given("Gmail holds realistic one-off receipts with membership CTAs and hotel dates", function (this: DiscoveryWorld) {
  deliver(
    this,
    "Your Grab E-Receipt",
    "Grab <no-reply@grab.example>",
    "2026-12-03T08:00:00Z",
    "Hope you enjoyed your ride!\nTotal Paid\nTHB 123.00\nBooking ID: A-7X\nPicked up on 3 December 2026\nSubscribe to GrabUnlimited and save up to 20% every month\nManage your membership\nThis is your receipt.",
  );
  deliver(
    this,
    "Your Grab E-Receipt",
    "Grab <no-reply@grab.example>",
    "2026-12-04T08:00:00Z",
    "Order from Somtam Shop\n1x Somtam ฿ 60.00\nDelivery fee ฿ 10.00\nTotal ฿ 70.00\nYou saved ฿15 with GrabUnlimited. Renew your subscription today.\nreceipt",
  );
  deliver(
    this,
    "Booking confirmation - payment received",
    "Agoda <no-reply@agoda.example>",
    "2026-12-05T08:00:00Z",
    "Payment received\nCheck-in: Dec 1, 2026 – Dec 31, 2026\n30 nights\nTotal THB 24,000.00\nBecome a member, member prices every month",
  );
  deliver(
    this,
    "Your receipt from Apple.",
    "Apple <no_reply@email.apple.example>",
    "2026-12-06T08:00:00Z",
    "Receipt\nDate Dec 6, 2026\nOrder ID M9981\nPixel Quest Game\nStarter Pack (In-App Purchase)\n฿179.00\nTOTAL\n฿179.00\nManage your subscriptions at apple.com/billing",
  );
});

Given("Gmail holds realistic Stripe, Apple, Google Play and Thai electricity receipts", function (this: DiscoveryWorld) {
  deliver(
    this,
    "Your receipt from Anthropic, PBC #2345-1111",
    "\"Anthropic, PBC\" <invoice+statements@mail.example>",
    "2026-12-05T03:00:00Z",
    "Receipt from Anthropic, PBC\n$20.00\nPaid December 5, 2026\nReceipt number 2345-1111\nDec 5, 2026 – Jan 5, 2027\nClaude Pro\nQty 1\n$20.00\nTotal\n$20.00\nAmount paid\n$20.00",
  );
  deliver(
    this,
    "Your receipt from Apple.",
    "Apple <no_reply@email.apple.example>",
    "2026-12-03T03:00:00Z",
    "Receipt\nDate Dec 3, 2026\nOrder ID MXYZ\niCloud+\niCloud+ with 200 GB (Monthly)\nRenews Jan 3, 2027\n฿99.00\nTOTAL\n฿99.00",
  );
  deliver(
    this,
    "ใบเสร็จคำสั่งซื้อ Google Play ของคุณ",
    "Google Play <googleplay-noreply@google.example>",
    "2026-12-04T03:00:00Z",
    "ขอบคุณ\nใบเสร็จ\nYouTube Premium (รายเดือน)\n฿179.00/เดือน\nรวม: ฿179.00/เดือน\nต่ออายุอัตโนมัติจนกว่าจะยกเลิก",
  );
  deliver(
    this,
    "ใบเสร็จรับเงินค่าไฟฟ้า",
    "MEA <noreply@mea.example>",
    "2026-12-05T03:00:00Z",
    "ใบเสร็จรับเงินค่าไฟฟ้า ประจำเดือน พฤศจิกายน 2569\nรวมเงินทั้งสิ้น 1,245.50 บาท",
  );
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

Then("{string} waiting for review has amount {int} satang {word}", async function (
  this: DiscoveryWorld, name: string, amount: number, currency: string,
) {
  const item = await card(this, name);
  assert.equal(item.amountInMinorUnits, amount);
  assert.equal(item.currency, currency);
});

Then("no sync summary notification was created", async function (this: DiscoveryWorld) {
  const notes = await get<{ kind: string }[]>(this, "/notifications");
  assert.equal(notes.filter((n) => n.kind === "sync_summary").length, 0);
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
