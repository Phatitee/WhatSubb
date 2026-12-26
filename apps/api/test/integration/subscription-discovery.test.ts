import { fileURLToPath } from "node:url";
import type { INestApplication } from "@nestjs/common";
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { runner } from "node-pg-migrate";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSyntheticDocumentBytes } from "../../../../eval/receipts/fixtures";
import { createApi } from "../../src/api";
import { DiscoveryService } from "../../src/discovery/discovery-service";
import { FixtureGmailClient, type FixtureMessage } from "../../src/discovery/gmail";
import { DeterministicFakeOcrExtractor } from "../../src/receipts/ocr-adapter";
import { ReceiptOcrService } from "../../src/receipts/receipt-service";
import { MemoryDocumentStorage } from "../../src/receipts/storage";

// Every email and receipt here is synthetic. Nothing is fetched from Google.
let db: StartedPostgreSqlContainer;
let pool: Pool;
let app: INestApplication;
let base: string;
const gmail = new FixtureGmailClient();
const origin = "https://whatsubb.example.test";
const codeInbox = new Map<string, string>();
const discoveryLogs: Record<string, unknown>[] = [];
let currentNow = new Date("2026-12-19T03:00:00Z");
let historyCounter = 10;

function call(path: string, method = "GET", body?: object, headers: Record<string, string> = {}) {
  return fetch(base + path, {
    method,
    redirect: "manual",
    headers: { origin, "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function json<T>(res: Response, status = 200): Promise<T> {
  if (res.status !== status) throw new Error(`Expected ${status}, got ${res.status}: ${await res.text()}`);
  return (await res.json()) as T;
}

async function signup(email: string): Promise<string> {
  const res = await call("/auth/signup", "POST", { name: "Tester", email, password: "discovery-password-1", consent: true });
  expect(res.status).toBe(202);
  const verify = await call("/auth/verify-email", "POST", { email, code: codeInbox.get(email) }, {
    cookie: res.headers.get("set-cookie")!.split(";")[0],
  });
  expect(verify.status).toBe(204);
  return verify.headers.get("set-cookie")!.split(";")[0];
}

function receiptEmail(input: {
  id: string;
  merchant: string;
  account?: string;
  invoice?: string;
  paidOn: string;
  amount: string;
  currency?: "THB" | "USD";
  cycle?: string;
  subject?: string;
  extra?: string[];
}): FixtureMessage {
  historyCounter += 1;
  return {
    id: input.id,
    historyId: historyCounter,
    from: `${input.merchant} <billing@${input.merchant.toLowerCase().replace(/\s+/g, "")}.example>`,
    subject: input.subject ?? `Your ${input.merchant} receipt`,
    receivedAt: `${input.paidOn}T02:00:00Z`,
    text: [
      "Payment received",
      `Service: ${input.merchant}`,
      ...(input.account ? [`Account: ${input.account}`] : []),
      ...(input.invoice ? [`Invoice No: ${input.invoice}`] : []),
      `Payment date: ${input.paidOn}`,
      ...(input.cycle ? [`Billing cycle: ${input.cycle}`] : []),
      `Total: ${input.currency ?? "THB"} ${input.amount}`,
      ...(input.extra ?? []),
    ].join("\n"),
  };
}

async function drain() {
  await app.get(ReceiptOcrService).drain();
  await app.get(DiscoveryService).drain();
}

async function connectGmail(cookie: string, rangeDays = 90, code = "ok"): Promise<string> {
  const start = await json<{ authorizationUrl: string }>(await call("/email-accounts/gmail/connect", "POST", { rangeDays }, { cookie }));
  const url = new URL(start.authorizationUrl);
  expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/gmail.readonly");
  const state = url.searchParams.get("state")!;
  const callback = await call(`/email-accounts/gmail/callback?state=${encodeURIComponent(state)}&code=${code}`, "GET", undefined, { cookie });
  expect(callback.status).toBe(302);
  expect(callback.headers.get("location")).toContain("gmail=connected");
  await drain();
  const accounts = await json<{ accounts: { id: string; status: string }[] }>(await call("/email-accounts", "GET", undefined, { cookie }));
  return accounts.accounts[0].id;
}

// Existing discovery scenarios need a completed initial search. Linking alone no longer starts one.
async function connectAndSearch(cookie: string, rangeDays = 90, code = "ok") {
  const mailbox = await connectGmail(cookie, rangeDays, code);
  await json(await call(`/email-accounts/${mailbox}/sync`, "POST", { rangeDays }, { cookie }), 202);
  await drain();
  return mailbox;
}

async function summary(cookie: string) {
  return json<{ pendingCount: number; unreadNotifications: number; unconfirmedMonthlyEstimates: { currency: string; amountInMinorUnits: number }[] }>(
    await call("/review/summary", "GET", undefined, { cookie }),
  );
}

interface Card {
  id: string;
  kind: string;
  state: string;
  serviceName: string;
  billingAccount: string | null;
  amountInMinorUnits: number | null;
  previousAmountInMinorUnits: number | null;
  currency: string;
  cycle: string | null;
  cycleSource: string | null;
  periodCount: number;
  evidenceCount: number;
  sources: { ocr: number; gmail: number };
  latestPaidOn: string | null;
  renewalDate: string | null;
  renewalDateSource: string | null;
  missingFields: string[];
  bulkBlockers: string[];
  match: { subscriptionId: string; reason: string | null } | null;
  version: number;
}

async function pending(cookie: string): Promise<Card[]> {
  return json<Card[]>(await call("/review/candidates", "GET", undefined, { cookie }));
}

async function activeSubscriptions(cookie: string) {
  const subs = await json<{ id: string; status: string; amountInMinorUnits: number; cycle: string; nextBillingDate: string | null; billingAccount: string | null }[]>(
    await call("/subscriptions", "GET", undefined, { cookie }),
  );
  return subs.filter((s) => s.status === "active");
}

async function confirmFields(cookie: string, card: Card, overrides: Record<string, unknown> = {}) {
  return call(`/review/candidates/${card.id}/confirm`, "POST", {
    fields: {
      name: card.serviceName,
      amountInMinorUnits: card.amountInMinorUnits,
      currency: card.currency,
      cycle: card.cycle,
      renewalDate: card.renewalDate,
      billingAccount: card.billingAccount,
      ...overrides,
    },
  }, { cookie });
}

async function payments(cookie: string, subscriptionId: string) {
  return json<{ paidOn: string; amountInMinorUnits: number }[]>(await call(`/subscriptions/${subscriptionId}/payments`, "GET", undefined, { cookie }));
}

describe("Subscription discovery and confirmation", () => {
  beforeAll(async () => {
    db = await new PostgreSqlContainer("postgres:16-alpine").start();
    const databaseUrl = db.getConnectionUri();
    await runner({
      databaseUrl,
      dir: fileURLToPath(new URL("../../db/migrations/", import.meta.url)),
      migrationsTable: "pgmigrations",
      direction: "up",
      singleTransaction: true,
      checkOrder: true,
      log: () => {},
    });
    pool = new Pool({ connectionString: databaseUrl });
    app = await createApi({
      pool,
      origin,
      now: () => new Date(currentNow.getTime()),
      sendCode: async (email, code) => {
        codeInbox.set(email, code);
      },
      receiptOcr: { storage: new MemoryDocumentStorage(), ocrExtractor: new DeterministicFakeOcrExtractor(), logger: () => {} },
      discovery: {
        gmailClient: gmail,
        tokenEncryptionKey: Buffer.alloc(32, 9).toString("base64"),
        logger: (record) => discoveryLogs.push(record),
      },
    });
    await app.listen(0, "127.0.0.1");
    base = (await app.getUrl()) + "/api/v1";
  }, 120_000);

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await pool?.end();
      await db?.stop();
    }
  }, 30_000);

  beforeEach(() => {
    currentNow = new Date("2026-12-19T03:00:00Z");
    gmail.messages = [];
    gmail.failAfterReads = null;
    gmail.reads = 0;
    gmail.revokedTokens.clear();
    gmail.apiDisabled = false;
  });

  it("saves a valid manual entry as ACTIVE without adding to Pending Review", async () => {
    const cookie = await signup("manual@example.test");
    const before = await summary(cookie);
    const res = await call("/subscriptions", "POST", {
      name: "Gym Plus", amountInMinorUnits: 99000, currency: "THB", cycle: "monthly",
      nextBillingDate: "2027-01-01", nextBillingDateSource: "user-confirmed",
    }, { cookie });
    expect(res.status).toBe(201);
    expect((await activeSubscriptions(cookie))).toHaveLength(1);
    expect((await summary(cookie)).pendingCount).toBe(before.pendingCount);

    // Duplicate check before saving another one
    const dupes = await json<{ subscriptions: { name: string }[] }>(
      await call("/review/duplicates", "POST", { name: "GYM PLUS", currency: "THB" }, { cookie }),
    );
    expect(dupes.subscriptions.map((s) => s.name)).toEqual(["Gym Plus"]);
  });

  it("finishes a scan the server accepted after the user leaves, as one pending item", async () => {
    const cookie = await signup("leave@example.test");
    await call("/receipt-ocr/consent", "POST", { accepted: true }, { cookie });
    const png = buildSyntheticDocumentBytes("png", ["Payment Receipt", "Service: NoteCloud", "Billing Cycle: Monthly", "Total: THB 99.00", "Paid Date: 2026-12-02"].join("\n"));
    const upload = await call("/documents", "POST", { filename: "notecloud.png", contentBase64: png.bytes.toString("base64"), runOcr: true }, { cookie });
    expect(upload.status).toBe(201);
    // The user navigates away here; nothing else is requested.
    await drain();
    const cards = await pending(cookie);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ serviceName: "NoteCloud", amountInMinorUnits: 9900, sources: { ocr: 1, gmail: 0 } });
    expect(await activeSubscriptions(cookie)).toHaveLength(0);
    // Pending items never produce reminders or confirmed totals.
    const jobs = await pool.query("SELECT count(*)::int AS n FROM reminder_jobs rj JOIN accounts a ON a.id = rj.account_id WHERE a.email = 'leave@example.test'");
    expect(jobs.rows[0].n).toBe(0);
  });

  it("confirms in the OCR preview, leaves no pending card, and a retry creates nothing more", async () => {
    const cookie = await signup("preview@example.test");
    await call("/receipt-ocr/consent", "POST", { accepted: true }, { cookie });
    const png = buildSyntheticDocumentBytes("png", ["Payment Receipt", "Service: PhotoVault", "Total: $2.99", "Paid Date: 2026-12-03"].join("\n"));
    const upload = await json<{ id: string }>(await call("/documents", "POST", { filename: "pv.png", contentBase64: png.bytes.toString("base64"), runOcr: true }, { cookie }), 201);
    await drain();
    const doc = await json<{ candidateId: string; candidateState: string }>(await call(`/documents/${upload.id}`, "GET", undefined, { cookie }));
    expect(doc.candidateState).toBe("pending");
    const card = await json<Card>(await call(`/review/candidates/${doc.candidateId}`, "GET", undefined, { cookie }));
    // The cycle was not on the receipt, so it is missing until the user picks one.
    expect(card.missingFields).toEqual(["cycle", "renewalDate"]);
    const incomplete = await confirmFields(cookie, card);
    expect(incomplete.status).toBe(422);
    expect(((await incomplete.json()) as { errors: Record<string, string> }).errors).toHaveProperty("cycle");

    const ok = await confirmFields(cookie, card, { cycle: "monthly", renewalDateUnknown: true, renewalDate: undefined });
    const result = await json<{ alreadyResolved: boolean; subscriptionId: string }>(ok);
    expect(result.alreadyResolved).toBe(false);
    const retry = await json<{ alreadyResolved: boolean }>(await confirmFields(cookie, card, { cycle: "monthly", renewalDateUnknown: true }));
    expect(retry.alreadyResolved).toBe(true);

    expect(await activeSubscriptions(cookie)).toHaveLength(1);
    expect(await pending(cookie)).toHaveLength(0);
    expect((await summary(cookie)).pendingCount).toBe(0);
    // Unknown renewal date: reminders wait for a reliable date.
    const jobs = await pool.query("SELECT count(*)::int AS n FROM reminder_jobs WHERE subscription_id = $1", [result.subscriptionId]);
    expect(jobs.rows[0].n).toBe(0);
  });

  it("keeps the pending count when all notifications are marked read", async () => {
    const cookie = await signup("bell@example.test");
    const mailbox = await connectAndSearch(cookie);
    gmail.messages = [
      receiptEmail({ id: "b1", merchant: "StreamBox", account: "bell@example.test", paidOn: "2026-12-01", amount: "149.00", cycle: "Monthly" }),
      receiptEmail({ id: "b2", merchant: "MusicHub", account: "bell@example.test", paidOn: "2026-12-02", amount: "129.00", cycle: "Monthly" }),
      receiptEmail({ id: "b3", merchant: "NewsDaily", account: "bell@example.test", paidOn: "2026-12-03", amount: "59.00", cycle: "Monthly" }),
    ];
    await json(await call(`/email-accounts/${mailbox}/sync`, "POST", {}, { cookie }), 202);
    await drain();
    const before = await summary(cookie);
    expect(before.pendingCount).toBe(3);
    const notes = await json<{ kind: string; title: string }[]>(await call("/notifications", "GET", undefined, { cookie }));
    // One summary per sync, not one alert per email.
    expect(notes.filter((n) => n.kind === "sync_summary")).toHaveLength(1);
    await json(await call("/notifications/read-all", "POST", {}, { cookie }));
    const after = await summary(cookie);
    expect(after.unreadNotifications).toBe(0);
    expect(after.pendingCount).toBe(3);
    // Estimates are per currency and come from pending items only.
    expect(after.unconfirmedMonthlyEstimates).toEqual([{ currency: "THB", amountInMinorUnits: 33700 }]);
  });

  it("groups three monthly receipts into one card and records each payment once", async () => {
    const cookie = await signup("group@example.test");
    const mailbox = await connectAndSearch(cookie);
    gmail.messages = ["2026-10-05", "2026-11-05", "2026-12-05"].map((paidOn, i) =>
      receiptEmail({ id: `g${i}`, merchant: "StreamBox", account: "ploy@example.test", invoice: `SBX-${i}`, paidOn, amount: "149.00" }),
    );
    // Promotions, failed charges, refunds and cancellations never become payments.
    gmail.messages.push(
      { ...receiptEmail({ id: "promo", merchant: "StreamBox", paidOn: "2026-12-06", amount: "99.00" }), subject: "50% off StreamBox", text: "Special offer: subscribe now for THB 99.00" },
      { ...receiptEmail({ id: "failed", merchant: "StreamBox", paidOn: "2026-12-07", amount: "149.00" }), subject: "Payment failed", text: "Your card was declined. Amount: THB 149.00" },
      { ...receiptEmail({ id: "refund", merchant: "StreamBox", paidOn: "2026-12-08", amount: "149.00" }), subject: "Refund issued", text: "We refunded THB 149.00" },
    );
    await json(await call(`/email-accounts/${mailbox}/sync`, "POST", {}, { cookie }), 202);
    await drain();
    const cards = await pending(cookie);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      serviceName: "StreamBox",
      billingAccount: "p***@example.test",
      amountInMinorUnits: 14900,
      currency: "THB",
      cycle: "monthly",
      cycleSource: "inferred",
      periodCount: 3,
      latestPaidOn: "2026-12-05",
      renewalDate: "2027-01-05",
      renewalDateSource: "estimated",
    });
    const result = await json<{ subscriptionId: string }>(await confirmFields(cookie, cards[0]));
    const subs = await activeSubscriptions(cookie);
    expect(subs).toHaveLength(1);
    expect(subs[0]).toMatchObject({ amountInMinorUnits: 14900, cycle: "monthly", nextBillingDate: "2027-01-05" });
    const history = await payments(cookie, result.subscriptionId);
    expect(history).toHaveLength(3);
    expect(history.reduce((sum, p) => sum + p.amountInMinorUnits, 0)).toBe(44700);
    // Reminders now exist, exactly once.
    const jobs = await pool.query("SELECT count(*)::int AS n FROM reminder_jobs WHERE subscription_id = $1 AND status = 'pending'", [result.subscriptionId]);
    expect(jobs.rows[0].n).toBe(1);

    // A renewal price increase from THB 149 to THB 179
    currentNow = new Date("2027-01-06T03:00:00Z");
    gmail.messages.push(receiptEmail({ id: "g-price", merchant: "StreamBox", account: "ploy@example.test", invoice: "SBX-9", paidOn: "2027-01-05", amount: "179.00" }));
    await json(await call(`/email-accounts/${mailbox}/sync`, "POST", {}, { cookie }), 202);
    await drain();
    const afterIncrease = await payments(cookie, result.subscriptionId);
    expect(afterIncrease.map((p) => p.amountInMinorUnits).sort()).toEqual([14900, 14900, 14900, 17900]);
    const [sub] = await activeSubscriptions(cookie);
    expect(sub.amountInMinorUnits).toBe(14900); // forecast unchanged until accepted
    expect(sub.nextBillingDate).toBe("2027-02-05");
    const priceCards = await pending(cookie);
    expect(priceCards).toHaveLength(1);
    expect(priceCards[0]).toMatchObject({ kind: "price_change", previousAmountInMinorUnits: 14900, amountInMinorUnits: 17900 });
    const notes = await json<{ kind: string }[]>(await call("/notifications", "GET", undefined, { cookie }));
    expect(notes.some((n) => n.kind === "price_change")).toBe(true);

    // An older receipt arriving late never moves the renewal date backward.
    gmail.messages.push(receiptEmail({ id: "g-old", merchant: "StreamBox", account: "ploy@example.test", invoice: "SBX-OLD", paidOn: "2026-09-05", amount: "149.00" }));
    await json(await call(`/email-accounts/${mailbox}/sync`, "POST", {}, { cookie }), 202);
    await drain();
    expect((await activeSubscriptions(cookie))[0].nextBillingDate).toBe("2027-02-05");
    expect(await pending(cookie)).toHaveLength(1);

    await json(await call(`/review/candidates/${priceCards[0].id}/confirm`, "POST", {}, { cookie }));
    expect((await activeSubscriptions(cookie))[0].amountInMinorUnits).toBe(17900);
    expect((await summary(cookie)).pendingCount).toBe(0);
  });

  it("keeps both sources of a receipt that was scanned and emailed, and counts the payment once", async () => {
    const cookie = await signup("twin@example.test");
    await call("/receipt-ocr/consent", "POST", { accepted: true }, { cookie });
    const png = buildSyntheticDocumentBytes("png", ["Payment Receipt", "Service: CloudDrive", "Invoice No: CD-7781", "Billing Cycle: Monthly", "Total: THB 79.00", "Paid Date: 2026-12-04"].join("\n"));
    await json(await call("/documents", "POST", { filename: "cd.png", contentBase64: png.bytes.toString("base64"), runOcr: true }, { cookie }), 201);
    await drain();
    const mailbox = await connectAndSearch(cookie);
    gmail.messages = [receiptEmail({ id: "cd-mail", merchant: "CloudDrive", account: "twin@example.test", invoice: "CD-7781", paidOn: "2026-12-04", amount: "79.00", cycle: "Monthly" })];
    await json(await call(`/email-accounts/${mailbox}/sync`, "POST", {}, { cookie }), 202);
    await drain();
    // Repeat the sync: the same message is not stored twice.
    await json(await call(`/email-accounts/${mailbox}/sync`, "POST", { rangeDays: 365 }, { cookie }), 202);
    await drain();
    const cards = await pending(cookie);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ sources: { ocr: 1, gmail: 1 }, evidenceCount: 2, periodCount: 1 });
    const result = await json<{ subscriptionId: string }>(await confirmFields(cookie, cards[0]));
    expect(await payments(cookie, result.subscriptionId)).toHaveLength(1);
    const stored = await pool.query("SELECT count(*)::int AS n FROM detection_sources WHERE subscription_id = $1", [result.subscriptionId]);
    expect(stored.rows[0].n).toBe(2);
  });

  it("keeps the same service in two accounts separate, and ignoring one leaves the other", async () => {
    const cookie = await signup("two-accounts@example.test");
    const mailbox = await connectAndSearch(cookie);
    gmail.messages = [
      receiptEmail({ id: "a1", merchant: "StreamBox", account: "first@example.test", paidOn: "2026-12-01", amount: "149.00", cycle: "Monthly" }),
      receiptEmail({ id: "b1", merchant: "StreamBox", account: "second@example.test", paidOn: "2026-12-01", amount: "149.00", cycle: "Monthly" }),
    ];
    await json(await call(`/email-accounts/${mailbox}/sync`, "POST", {}, { cookie }), 202);
    await drain();
    const cards = await pending(cookie);
    expect(cards.map((c) => c.billingAccount).sort()).toEqual(["f***@example.test", "s***@example.test"]);
    const first = cards.find((c) => c.billingAccount === "f***@example.test")!;
    await json(await call(`/review/candidates/${first.id}/dismiss`, "POST", { reason: "stop_service" }, { cookie }));

    gmail.messages.push(
      receiptEmail({ id: "a2", merchant: "StreamBox", account: "first@example.test", paidOn: "2027-01-01", amount: "149.00", cycle: "Monthly" }),
      receiptEmail({ id: "b2", merchant: "StreamBox", account: "second@example.test", paidOn: "2027-01-01", amount: "149.00", cycle: "Monthly" }),
    );
    currentNow = new Date("2027-01-02T03:00:00Z");
    await json(await call(`/email-accounts/${mailbox}/sync`, "POST", {}, { cookie }), 202);
    await drain();
    const after = await pending(cookie);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ billingAccount: "s***@example.test", periodCount: 2 });

    // The rule can be inspected and revoked; manual entry stays possible either way.
    const rules = await json<{ id: string; serviceLabel: string; accountLabel: string; status: string }[]>(await call("/ignore-rules", "GET", undefined, { cookie }));
    expect(rules).toMatchObject([{ serviceLabel: "StreamBox", accountLabel: "f***@example.test", status: "active" }]);
    expect((await call(`/ignore-rules/${rules[0].id}/revoke`, "POST", {}, { cookie })).status).toBe(204);
    expect((await json<{ status: string }[]>(await call("/ignore-rules", "GET", undefined, { cookie })))[0].status).toBe("revoked");
  });

  it("ignoring one receipt leaves the next bill eligible", async () => {
    const cookie = await signup("ignore-one@example.test");
    const mailbox = await connectAndSearch(cookie);
    gmail.messages = [receiptEmail({ id: "i1", merchant: "FitApp", account: "ignore-one@example.test", paidOn: "2026-12-01", amount: "199.00", extra: ["Subscription payment received"] })];
    await json(await call(`/email-accounts/${mailbox}/sync`, "POST", {}, { cookie }), 202);
    await drain();
    const [card] = await pending(cookie);
    await json(await call(`/review/candidates/${card.id}/dismiss`, "POST", { reason: "evidence" }, { cookie }));
    expect(await pending(cookie)).toHaveLength(0);
    gmail.messages.push(receiptEmail({ id: "i2", merchant: "FitApp", account: "ignore-one@example.test", paidOn: "2026-12-15", amount: "199.00", extra: ["Subscription payment received"] }));
    await json(await call(`/email-accounts/${mailbox}/sync`, "POST", {}, { cookie }), 202);
    await drain();
    const next = await pending(cookie);
    expect(next).toHaveLength(1);
    expect(next[0].latestPaidOn).toBe("2026-12-15");
  });

  it("lets exactly one decision win when two devices confirm, or Confirm races Dismiss", async () => {
    const cookie = await signup("race@example.test");
    const mailbox = await connectAndSearch(cookie);
    gmail.messages = [
      receiptEmail({ id: "r1", merchant: "VideoMax", account: "race@example.test", paidOn: "2026-12-10", amount: "299.00", cycle: "Monthly" }),
      receiptEmail({ id: "r2", merchant: "PodPlus", account: "race@example.test", paidOn: "2026-12-11", amount: "89.00", cycle: "Monthly" }),
    ];
    await json(await call(`/email-accounts/${mailbox}/sync`, "POST", {}, { cookie }), 202);
    await drain();
    const cards = await pending(cookie);
    const video = cards.find((c) => c.serviceName === "VideoMax")!;
    const pod = cards.find((c) => c.serviceName === "PodPlus")!;

    const twoDevices = await Promise.all([confirmFields(cookie, video), confirmFields(cookie, video), confirmFields(cookie, video)]);
    const bodies = await Promise.all(twoDevices.map((r) => json<{ alreadyResolved: boolean }>(r)));
    expect(bodies.filter((b) => !b.alreadyResolved)).toHaveLength(1);

    const raced = await Promise.all([
      confirmFields(cookie, pod),
      call(`/review/candidates/${pod.id}/dismiss`, "POST", { reason: "evidence" }, { cookie }),
    ]);
    const racedBodies = await Promise.all(raced.map((r) => json<{ alreadyResolved: boolean; candidate: { state: string } }>(r)));
    expect(racedBodies.filter((b) => !b.alreadyResolved)).toHaveLength(1);
    const finalState = racedBodies[0].candidate.state;
    expect(racedBodies[1].candidate.state).toBe(finalState);

    const subs = await activeSubscriptions(cookie);
    expect(subs.filter((s) => s.amountInMinorUnits === 29900)).toHaveLength(1);
    expect(subs).toHaveLength(finalState === "approved" ? 2 : 1);
    const jobs = await pool.query(
      `SELECT subscription_id, count(*)::int AS n FROM reminder_jobs
       WHERE account_id = (SELECT id FROM accounts WHERE email = 'race@example.test') AND status = 'pending'
       GROUP BY subscription_id`,
    );
    expect(jobs.rows.every((r) => r.n === 1)).toBe(true);
  });

  it("explains revoked Gmail access, keeps existing data, creates no false items, and resumes after reconnecting", async () => {
    const cookie = await signup("revoked@example.test");
    const mailbox = await connectAndSearch(cookie, 90, "first");
    gmail.messages = [receiptEmail({ id: "v1", merchant: "StreamBox", account: "revoked@example.test", paidOn: "2026-12-01", amount: "149.00", cycle: "Monthly" })];
    await json(await call(`/email-accounts/${mailbox}/sync`, "POST", {}, { cookie }), 202);
    await drain();
    expect(await pending(cookie)).toHaveLength(1);

    gmail.revokedTokens.add("fixture-refresh-first");
    gmail.messages.push(receiptEmail({ id: "v2", merchant: "MusicHub", account: "revoked@example.test", paidOn: "2026-12-12", amount: "129.00", cycle: "Monthly" }));
    await json(await call(`/email-accounts/${mailbox}/sync`, "POST", {}, { cookie }), 202);
    await drain();
    const accounts = await json<{ accounts: { status: string; latestJob: { state: string; errorCode: string; errorMessage: string } }[] }>(
      await call("/email-accounts", "GET", undefined, { cookie }),
    );
    expect(accounts.accounts[0].status).toBe("revoked");
    expect(accounts.accounts[0].latestJob).toMatchObject({ state: "failed", errorCode: "access_revoked" });
    expect(accounts.accounts[0].latestJob.errorMessage).toMatch(/Reconnect Gmail/);
    expect(await pending(cookie)).toHaveLength(1); // existing item kept, nothing false added
    expect((await summary(cookie)).pendingCount).toBe(1);
    const token = await pool.query("SELECT token_ciphertext FROM email_accounts WHERE id = $1", [mailbox]);
    expect(token.rows[0].token_ciphertext).toBeNull();
    const retryWhileRevoked = await call(`/email-accounts/${mailbox}/sync`, "POST", {}, { cookie });
    expect(retryWhileRevoked.status).toBe(400);

    await connectAndSearch(cookie, 90, "second");
    expect((await pending(cookie)).map((c) => c.serviceName).sort()).toEqual(["MusicHub", "StreamBox"]);
    // Logs carry ids and counts only.
    expect(JSON.stringify(discoveryLogs)).not.toMatch(/StreamBox|MusicHub|fixture-refresh|revoked@example/);
  });

  it("resumes an interrupted sync from its last checkpoint and extends to 12 months", async () => {
    const cookie = await signup("resume@example.test");
    gmail.messages = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"].map((d, i) =>
      receiptEmail({ id: `res${i}`, merchant: `Service ${String.fromCharCode(65 + i)}`, account: "resume@example.test", paidOn: d, amount: "50.00", cycle: "Monthly" }),
    );
    gmail.messages.push(receiptEmail({ id: "annual", merchant: "AnnualVPN", account: "resume@example.test", paidOn: "2026-03-01", amount: "1990.00", cycle: "Annual" }));
    gmail.failAfterReads = 3;
    // The user starts the first 90-day search, which is interrupted on the second page.
    const mailbox = await connectAndSearch(cookie);
    const jobs = await json<{ state: string; errorCode: string; messagesScanned: number }[]>(await call(`/email-accounts/${mailbox}/jobs`, "GET", undefined, { cookie }));
    expect(jobs[0]).toMatchObject({ state: "failed", errorCode: "sync_interrupted", messagesScanned: 3 });
    expect(await pending(cookie)).toHaveLength(3);

    gmail.failAfterReads = null;
    gmail.reads = 0;
    await json(await call(`/email-accounts/${mailbox}/sync`, "POST", {}, { cookie }), 202);
    await drain();
    // The retry starts from the last saved page, so the first page is not read again.
    expect(gmail.reads).toBe(2);
    expect(await pending(cookie)).toHaveLength(4);

    await json(await call(`/email-accounts/${mailbox}/sync`, "POST", { rangeDays: 365 }, { cookie }), 202);
    await drain();
    const names = (await pending(cookie)).map((c) => c.serviceName);
    expect(names).toContain("AnnualVPN");
    const accounts = await json<{ accounts: { syncedRangeDays: number }[] }>(await call("/email-accounts", "GET", undefined, { cookie }));
    expect(accounts.accounts[0].syncedRangeDays).toBe(365);

    // Disconnecting stops syncing and deletes the token.
    expect((await call(`/email-accounts/${mailbox}`, "DELETE", undefined, { cookie })).status).toBe(204);
    expect((await call(`/email-accounts/${mailbox}/sync`, "POST", {}, { cookie })).status).toBe(400);
  });

  it("links a pending item while saving a manual entry, resolving both in one step", async () => {
    const cookie = await signup("manual-link@example.test");
    const mailbox = await connectAndSearch(cookie);
    gmail.messages = [receiptEmail({ id: "m1", merchant: "LangLearn", account: "manual-link@example.test", paidOn: "2026-12-09", amount: "250.00", cycle: "Monthly" })];
    await json(await call(`/email-accounts/${mailbox}/sync`, "POST", {}, { cookie }), 202);
    await drain();
    const check = await json<{ candidates: { id: string }[] }>(await call("/review/duplicates", "POST", { name: "LangLearn", currency: "THB" }, { cookie }));
    expect(check.candidates).toHaveLength(1);
    const saved = await json<{ id: string; linkedCandidateIds: string[] }>(await call("/subscriptions", "POST", {
      name: "LangLearn", amountInMinorUnits: 25000, currency: "THB", cycle: "monthly",
      nextBillingDate: "2027-01-09", nextBillingDateSource: "user-confirmed", linkCandidateIds: [check.candidates[0].id],
    }, { cookie }), 201);
    expect(saved.linkedCandidateIds).toEqual([check.candidates[0].id]);
    expect(await pending(cookie)).toHaveLength(0);
    expect(await payments(cookie, saved.id)).toHaveLength(1);
  });

  it("denies another user viewing or linking a candidate and leaves every record unchanged", async () => {
    const owner = await signup("owner@example.test");
    const other = await signup("other@example.test");
    const mailbox = await connectAndSearch(owner);
    gmail.messages = [receiptEmail({ id: "o1", merchant: "SecretApp", account: "owner@example.test", paidOn: "2026-12-01", amount: "10.00", cycle: "Monthly" })];
    await json(await call(`/email-accounts/${mailbox}/sync`, "POST", {}, { cookie: owner }), 202);
    await drain();
    const [card] = await pending(owner);
    const otherSub = await json<{ id: string }>(await call("/subscriptions", "POST", {
      name: "SecretApp", amountInMinorUnits: 1000, currency: "THB", cycle: "monthly",
    }, { cookie: other }), 201);
    const snapshot = async () => (await pool.query(
      "SELECT state, version FROM subscription_candidates WHERE id = $1", [card.id],
    )).rows[0];
    const before = await snapshot();

    expect((await call(`/review/candidates/${card.id}`, "GET", undefined, { cookie: other })).status).toBe(404);
    expect((await call(`/review/candidates/${card.id}/link`, "POST", { subscriptionId: otherSub.id }, { cookie: other })).status).toBe(404);
    expect((await call(`/review/candidates/${card.id}/confirm`, "POST", { fields: { name: "x" } }, { cookie: other })).status).toBe(404);
    expect((await call(`/review/candidates/${card.id}/dismiss`, "POST", { reason: "evidence" }, { cookie: other })).status).toBe(404);
    // The owner cannot attach evidence to another user's subscription either.
    expect((await call(`/review/candidates/${card.id}/link`, "POST", { subscriptionId: otherSub.id }, { cookie: owner })).status).toBe(404);
    expect((await call(`/email-accounts/${mailbox}/sync`, "POST", {}, { cookie: other })).status).toBe(404);

    expect(await snapshot()).toEqual(before);
    expect(await payments(other, otherSub.id)).toHaveLength(0);
  });

  it("confirms only the selected cards that are complete and unchanged, and leaves the rest pending", async () => {
    const cookie = await signup("bulk@example.test");
    gmail.messages = [
      receiptEmail({ id: "b1", merchant: "NoteKeep", account: "bulk@example.test", paidOn: "2026-11-03", amount: "99.00", cycle: "Monthly" }),
      receiptEmail({ id: "b2", merchant: "NoteKeep", account: "bulk@example.test", paidOn: "2026-12-03", amount: "99.00", cycle: "Monthly" }),
      receiptEmail({ id: "b3", merchant: "PhotoVault", account: "bulk@example.test", paidOn: "2026-12-10", amount: "990.00", cycle: "Annual" }),
      receiptEmail({ id: "b4", merchant: "MysteryApp", account: "bulk@example.test", paidOn: "2026-12-11", amount: "59.00", extra: ["Subscription payment received"] }),
    ];
    await connectAndSearch(cookie);
    const cards = await pending(cookie);
    const byName = (name: string) => cards.find((c) => c.serviceName === name)!;
    expect(byName("NoteKeep").bulkBlockers).toEqual([]);
    expect(byName("PhotoVault").bulkBlockers).toEqual([]);
    expect(byName("MysteryApp").bulkBlockers).toContain("missing_fields");

    const res = await json<{ results: { id: string; outcome: string; reason?: string }[] }>(
      await call("/review/candidates/bulk-confirm", "POST", {
        items: [
          { id: byName("NoteKeep").id, version: byName("NoteKeep").version },
          { id: byName("PhotoVault").id, version: byName("PhotoVault").version + 1 },
          { id: byName("MysteryApp").id, version: byName("MysteryApp").version },
        ],
      }, { cookie }),
    );
    expect(res.results.map((r) => [r.outcome, r.reason ?? null])).toEqual([
      ["approved", null],
      ["skipped", "changed"],
      ["skipped", "missing_fields"],
    ]);
    const subs = await activeSubscriptions(cookie);
    expect(subs).toHaveLength(1);
    expect(subs[0].nextBillingDate).toBe("2027-01-03");
    expect((await summary(cookie)).pendingCount).toBe(2);

    const again = await json<{ results: { outcome: string }[] }>(
      await call("/review/candidates/bulk-confirm", "POST", { items: [{ id: byName("NoteKeep").id, version: byName("NoteKeep").version }] }, { cookie }),
    );
    expect(again.results[0].outcome).toBe("already_resolved");
    expect(await activeSubscriptions(cookie)).toHaveLength(1);

    expect((await call("/review/candidates/bulk-confirm", "POST", { items: [] }, { cookie })).status).toBe(400);
    const other = await signup("bulk-other@example.test");
    const foreign = await json<{ results: { outcome: string; reason?: string }[] }>(
      await call("/review/candidates/bulk-confirm", "POST", { items: [{ id: byName("PhotoVault").id, version: byName("PhotoVault").version }] }, { cookie: other }),
    );
    expect(foreign.results[0]).toMatchObject({ outcome: "skipped", reason: "not_found" });
    expect((await summary(cookie)).pendingCount).toBe(2);
  });

  it("explains each Google sign-in outcome, creates no mailbox on failure and keeps the rest usable", async () => {
    const cookie = await signup("outcomes@example.test");
    const start = async () => {
      const res = await json<{ authorizationUrl: string }>(await call("/email-accounts/gmail/connect", "POST", { rangeDays: 90 }, { cookie }));
      return new URL(res.authorizationUrl).searchParams.get("state")!;
    };
    const back = async (query: string) => {
      const res = await call(`/email-accounts/gmail/callback?${query}`, "GET", undefined, { cookie });
      expect(res.status).toBe(302);
      return res.headers.get("location");
    };
    // Google's generic denial: Cancel, or an account not on the tester list
    expect(await back(`state=${encodeURIComponent(await start())}&error=access_denied`)).toBe("/app/account/?gmail=denied#email-sync");
    expect(await back(`state=${encodeURIComponent(await start())}`)).toBe("/app/account/?gmail=cancelled#email-sync");
    // Read access left unticked on Google's screen
    expect(await back(`state=${encodeURIComponent(await start())}&code=denied`)).toBe("/app/account/?gmail=scope_missing#email-sync");
    // A wrong client, redirect URI or disabled Gmail API on the server's side
    expect(await back(`state=${encodeURIComponent(await start())}&code=misconfigured`)).toBe("/app/account/?gmail=setup#email-sync");
    // A sign-in link used twice, or older than ten minutes
    const used = await start();
    expect(await back(`state=${encodeURIComponent(used)}&code=once`)).toBe("/app/account/?gmail=connected#email-sync");
    expect(await back(`state=${encodeURIComponent(used)}&code=twice`)).toBe("/app/account/?gmail=expired#email-sync");
    const late = await start();
    currentNow = new Date(currentNow.getTime() + 11 * 60 * 1000);
    expect(await back(`state=${encodeURIComponent(late)}&code=late`)).toBe("/app/account/?gmail=expired#email-sync");
    await drain();

    const accounts = await json<{ gmailAvailable: boolean; gmailTesting: boolean; accounts: { status: string }[] }>(
      await call("/email-accounts", "GET", undefined, { cookie }),
    );
    expect(accounts.gmailAvailable).toBe(true);
    expect(accounts.gmailTesting).toBe(false);
    expect(accounts.accounts.map((a) => a.status)).toEqual(["connected"]);
    // Bills still work whatever happened with Gmail
    expect((await call("/subscriptions", "GET", undefined, { cookie })).status).toBe(200);
  });

  it("returns to Add a bill with the chosen range and advertises manual search", async () => {
    const cookie = await signup("add@example.test");
    const start = await json<{ authorizationUrl: string; manualSearch: boolean }>(
      await call("/email-accounts/gmail/connect", "POST", { rangeDays: 365, fromAdd: true }, { cookie }),
    );
    expect(start.manualSearch).toBe(true);
    const state = new URL(start.authorizationUrl).searchParams.get("state");
    const result = await call(`/email-accounts/gmail/callback?state=${state}&code=ok`, "GET", undefined, { cookie });
    expect(result.headers.get("location")).toBe("/app/?addGmail=connected&rangeDays=365");
  });

  it("waits for Search on connect and reconnect, even when the worker runs", async () => {
    const cookie = await signup("manual-search@example.test");
    const mailbox = await connectGmail(cookie, 365);
    const service = app.get(DiscoveryService);
    expect(await service.processPending()).toBe(0);
    expect(await json(await call(`/email-accounts/${mailbox}/jobs`, "GET", undefined, { cookie }))).toEqual([]);
    const search = async (rangeDays: number) => {
      const job = await json(await call(`/email-accounts/${mailbox}/sync`, "POST", { rangeDays }, { cookie }), 202);
      await drain();
      return job;
    };
    expect(await search(90)).toMatchObject({ mode: "initial", rangeDays: 90 });
    expect(await search(365)).toMatchObject({ mode: "extend", rangeDays: 365 });
    expect(await search(90)).toMatchObject({ mode: "initial", rangeDays: 90 });
    await pool.query(`INSERT INTO email_sync_jobs (account_id,email_account_id,mode,range_days,created_at)
      SELECT account_id,id,'incremental',365,now() FROM email_accounts WHERE id=$1`, [mailbox]);
    expect(await connectGmail(cookie)).toBe(mailbox);
    expect(await service.processPending()).toBe(0);
    expect(gmail.reads).toBe(0);
    const list = await json<{ accounts: { latestJob: unknown }[] }>(await call("/email-accounts", "GET", undefined, { cookie }));
    expect(list.accounts[0].latestJob).toBeNull();
  });

  it("searches 12 months on first search, repeats Sync now without duplicates, and reconnects the same mailbox", async () => {
    const cookie = await signup("tester@example.test");
    gmail.messages = [
      receiptEmail({ id: "y1", merchant: "AnnualVPN", account: "tester@example.test", paidOn: "2026-03-01", amount: "1990.00", cycle: "Annual" }),
      receiptEmail({ id: "m1", merchant: "StreamBox", account: "tester@example.test", paidOn: "2026-11-01", amount: "149.00" }),
      receiptEmail({ id: "m2", merchant: "StreamBox", account: "tester@example.test", paidOn: "2026-12-01", amount: "149.00" }),
    ];
    const mailbox = await connectAndSearch(cookie, 365, "tester-first");
    const firstCards = await pending(cookie);
    expect(firstCards.map((c) => c.serviceName).sort()).toEqual(["AnnualVPN", "StreamBox"]);
    expect(firstCards.every((c) => c.state === "pending")).toBe(true);
    // Nothing is tracked until it is confirmed
    expect(await activeSubscriptions(cookie)).toHaveLength(0);
    const evidenceCount = async () =>
      Number((await pool.query(
        "SELECT count(*)::int AS n FROM detection_sources WHERE email_account_id = $1", [mailbox],
      )).rows[0].n);
    const evidenceBefore = await evidenceCount();

    // Sync now twice with no new mail: same cards, no new evidence
    for (let i = 0; i < 2; i++) {
      const job = await json<{ mode: string }>(await call(`/email-accounts/${mailbox}/sync`, "POST", {}, { cookie }), 202);
      expect(job.mode).toBe("incremental");
      await drain();
    }
    expect((await pending(cookie)).map((c) => [c.serviceName, c.evidenceCount])).toEqual(firstCards.map((c) => [c.serviceName, c.evidenceCount]));
    expect(await evidenceCount()).toBe(evidenceBefore);

    // One new receipt on the next sync adds to the existing card instead of a new one
    gmail.messages.push(receiptEmail({ id: "m3", merchant: "StreamBox", account: "tester@example.test", paidOn: "2026-12-18", amount: "149.00" }));
    await json(await call(`/email-accounts/${mailbox}/sync`, "POST", {}, { cookie }), 202);
    await drain();
    expect((await pending(cookie)).map((c) => c.serviceName).sort()).toEqual(["AnnualVPN", "StreamBox"]);

    // Disconnect, then reconnect the same Google account: the same mailbox comes back, connected
    expect((await call(`/email-accounts/${mailbox}`, "DELETE", undefined, { cookie })).status).toBe(204);
    const again = await connectAndSearch(cookie, 90, "tester-second");
    expect(again).toBe(mailbox);
    const accounts = await json<{ accounts: { id: string; status: string }[] }>(await call("/email-accounts", "GET", undefined, { cookie }));
    expect(accounts.accounts).toEqual([expect.objectContaining({ id: mailbox, status: "connected" })]);
    // The full search after reconnecting finds nothing new and duplicates nothing
    expect((await pending(cookie)).map((c) => c.serviceName).sort()).toEqual(["AnnualVPN", "StreamBox"]);
    expect(await activeSubscriptions(cookie)).toHaveLength(0);
  });

  it("offers Reconnect when a stored grant can't be opened, and keeps the mailbox when Google setup is at fault", async () => {
    const cookie = await signup("setup@example.test");
    const mailbox = await connectAndSearch(cookie, 90, "setup-first");

    // The Gmail API was turned off in the Google Cloud project: the grant is kept
    gmail.apiDisabled = true;
    await json(await call(`/email-accounts/${mailbox}/sync`, "POST", {}, { cookie }), 202);
    await drain();
    let view = await json<{ accounts: { status: string; latestJob: { errorCode: string; errorMessage: string } }[] }>(
      await call("/email-accounts", "GET", undefined, { cookie }),
    );
    expect(view.accounts[0].status).toBe("connected");
    expect(view.accounts[0].latestJob).toMatchObject({ errorCode: "gmail_setup" });
    expect(view.accounts[0].latestJob.errorMessage).toMatch(/set up correctly/);
    gmail.apiDisabled = false;

    // A grant sealed with another EMAIL_TOKEN_ENCRYPTION_KEY can't be read: ask to reconnect
    await pool.query("UPDATE email_accounts SET token_ciphertext = 'v1.AAAA.AAAA.AAAA' WHERE id = $1", [mailbox]);
    await json(await call(`/email-accounts/${mailbox}/sync`, "POST", {}, { cookie }), 202);
    await drain();
    view = await json(await call("/email-accounts", "GET", undefined, { cookie }));
    expect(view.accounts[0].status).toBe("revoked");
    expect(view.accounts[0].latestJob).toMatchObject({ errorCode: "token_unreadable" });
    expect(await connectAndSearch(cookie, 90, "setup-second")).toBe(mailbox);
  });

  it("requires sign-in for the review queue", async () => {
    const res = await fetch(base.replace("/api/v1", "") + "/api/v1/review/summary");
    expect(res.status).toBe(401);
  });

  const spamReceipt = (id: string, merchant: string, labelIds: string[]): FixtureMessage => ({
    ...receiptEmail({ id, merchant, paidOn: "2026-12-10", amount: "99.00", cycle: "Monthly" }),
    labelIds,
  });
  const names = async (cookie: string) => (await pending(cookie)).map((c) => c.serviceName).sort();
  const sync = async (cookie: string, mailbox: string, body: object = {}) => {
    await json(await call(`/email-accounts/${mailbox}/sync`, "POST", body, { cookie }), 202);
    await drain();
  };
  const job = async (mailbox: string) =>
    (await pool.query(
      `SELECT j.state, j.page_token, j.messages_scanned, a.history_checkpoint
       FROM email_sync_jobs j JOIN email_accounts a ON a.id = j.email_account_id
       WHERE j.email_account_id = $1 ORDER BY j.seq DESC LIMIT 1`,
      [mailbox],
    )).rows[0];

  it("skips new Spam and Trash in a later sync, keeping pages, checkpoint and earlier items", async () => {
    const cookie = await signup("spam-history@example.test");
    gmail.messages = [spamReceipt("s-first", "KeptCloud", ["INBOX"])];
    const mailbox = await connectAndSearch(cookie);
    gmail.messages.push(
      spamReceipt("s-spam", "SpamCloud", ["SPAM"]),
      spamReceipt("s-trash", "TrashCloud", ["TRASH"]),
      spamReceipt("s-inbox", "InboxCloud", ["INBOX"]),
    );
    // Deleting mail that already made an item must not remove that item.
    gmail.messages[0].labelIds = ["TRASH"];
    await sync(cookie, mailbox);
    expect(await names(cookie)).toEqual(["InboxCloud", "KeptCloud"]);
    const last = historyCounter;
    expect(await job(mailbox)).toEqual({ state: "succeeded", page_token: null, messages_scanned: 1, history_checkpoint: String(last) });
    const stored = await pool.query("SELECT count(*)::int AS n FROM detection_sources WHERE external_message_id IN ('s-spam','s-trash')");
    expect(stored.rows[0].n).toBe(0);
  });

  it("checks the labels the message has when fetched, not when it was listed", async () => {
    const cookie = await signup("spam-moved@example.test");
    gmail.messages = [spamReceipt("m-moved", "MovedCloud", ["INBOX"]), spamReceipt("m-stays", "StaysCloud", ["INBOX"])];
    const read = gmail.getMessage.bind(gmail);
    const spy = vi.spyOn(gmail, "getMessage").mockImplementation((token, id) => {
      if (id === "m-moved") gmail.messages[0].labelIds = ["SPAM"];
      return read(token, id);
    });
    try {
      await connectAndSearch(cookie);
    } finally {
      spy.mockRestore();
    }
    expect(await names(cookie)).toEqual(["StaysCloud"]);
  });

  it("does not pick up mail that leaves Spam until a wider search runs", async () => {
    const cookie = await signup("spam-rescued@example.test");
    const mailbox = await connectAndSearch(cookie);
    gmail.messages.push(spamReceipt("r-1", "RescuedCloud", ["SPAM"]));
    await sync(cookie, mailbox);
    gmail.messages[0].labelIds = ["INBOX"];
    await sync(cookie, mailbox);
    expect(await names(cookie)).toEqual([]);
    await sync(cookie, mailbox, { rangeDays: 365 });
    expect(await names(cookie)).toEqual(["RescuedCloud"]);
  });

  it("writes notifications in Thai with Buddhist-era dates and baht when account locale is th", async () => {
    const cookie = await signup("thai-notify@example.test");
    expect((await call("/me", "PATCH", { locale: "th" }, { cookie })).status).toBe(200);
    const inThreeDays = new Date(currentNow.getTime() + 3 * 86_400_000).toISOString().slice(0, 10);
    const expectedBeYear = String(Number(inThreeDays.slice(0, 4)) + 543);
    const createdSub = await call(
      "/subscriptions",
      "POST",
      {
        name: "Netflix",
        amountInMinorUnits: 41900,
        currency: "THB",
        cycle: "monthly",
        nextBillingDate: inThreeDays,
        nextBillingDateSource: "user-confirmed",
      },
      { cookie },
    );
    expect(createdSub.status).toBe(201);

    const notifications = await json<{ kind: string; title: string; body: string | null }[]>(
      await call("/notifications", "GET", undefined, { cookie }),
    );
    const upcoming = notifications.find((n) => n.kind === "upcoming_charge")!;
    const monthly = notifications.find((n) => n.kind === "monthly_summary")!;
    expect(upcoming.title).toContain("Netflix ครบกำหนดวันที่");
    expect(upcoming.title).toContain(expectedBeYear);
    expect(upcoming.body).toContain("419.00 บาท");
    expect(monthly.title).toContain(expectedBeYear);
    expect(monthly.body).toContain("บาท");
    expect(upcoming.title).not.toMatch(/[๐-๙]/);
  });

  it("keeps one-off Gmail receipts silent, opens only recurring bills, and promotes a silent receipt once a pattern forms", async () => {
    const cookie = await signup("recurring-filter@example.test");
    const mailbox = await connectGmail(cookie);

    const grabDates = [
      "2026-10-01", "2026-10-02", "2026-10-02", "2026-10-05", "2026-10-09",
      "2026-10-12", "2026-10-14", "2026-10-19", "2026-10-21", "2026-10-25",
      "2026-10-29", "2026-11-03", "2026-11-04", "2026-11-08", "2026-11-15",
      "2026-11-18", "2026-11-22", "2026-11-27", "2026-12-02", "2026-12-09",
      "2026-12-15",
    ];
    const grabFares = [
      "165.00", "92.00", "210.00", "145.00", "88.00", "320.00", "115.00",
      "178.00", "95.00", "240.00", "132.00", "185.00", "76.00", "290.00",
      "154.00", "110.00", "205.00", "168.00", "124.00", "260.00", "149.00",
    ];
    const rawMail = (id: string, from: string, subject: string, paidOn: string, text: string): FixtureMessage => {
      historyCounter += 1;
      return { id, historyId: historyCounter, from, subject, receivedAt: `${paidOn}T06:00:00Z`, text };
    };

    gmail.messages = [
      ...grabDates.map((d, i) =>
        rawMail(
          `grab-${i}`,
          "Grab <no-reply@grab.example>",
          "Your Grab E-Receipt",
          d,
          [
            "Hope you enjoyed your ride!",
            `Booking ID: ADR-${10000 + i}`,
            "Total",
            `THB ${grabFares[i]}`,
            "Save more on every ride! Subscribe to GrabUnlimited for THB 19/month. Try free for 30 days.",
            "Manage your subscription preferences | Unsubscribe",
          ].join("\n"),
        ),
      ),
      rawMail(
        "lotuss-1",
        "My Lotus's <ereceipt@lotuss.example>",
        "ใบเสร็จรับเงินอิเล็กทรอนิกส์ My Lotus's",
        "2026-12-10",
        "My Lotus's e-Receipt\nหมายเลขสมาชิก My Lotus's Member: 882104\nยอดรวมสุทธิ\n348.50 บาท\nคะแนนสมาชิกสะสม: 120 แต้ม\nหากไม่ต้องการรับอีเมลข่าวสาร ยกเลิกการรับข่าวสาร",
      ),
      rawMail(
        "upwork-oneoff",
        "Upwork <donotreply@upwork.example>",
        "Payment Receipt from Upwork",
        "2026-12-08",
        "Thank you for your payment\nMilestone 1: Logo design\nTotal\n$150.00\nManage your subscription preferences | Unsubscribe",
      ),
      rawMail(
        "openrouter-1",
        "OpenRouter, Inc <receipts@openrouter.example>",
        "Your receipt from OpenRouter, Inc",
        "2026-12-12",
        "Receipt from OpenRouter, Inc\nAmount paid\n$10.00\nOpenRouter API Credits purchase\nTotal\n$10.00",
      ),
      // First payment of a future repeating bill with no recurring wording
      rawMail(
        "studio-1",
        "StudioCloud <billing@studiocloud.example>",
        "Your receipt from StudioCloud",
        "2026-11-05",
        "Payment received\nInvoice No: SC-1\nTotal\nTHB 299.00",
      ),
    ];

    await sync(cookie, mailbox);
    // Zero wrong cards, zero badge count, zero sync_summary notification, zero candidatesCreated
    expect(await pending(cookie)).toHaveLength(0);
    expect((await summary(cookie)).pendingCount).toBe(0);
    const notesAfterNeg = await json<{ kind: string }[]>(await call("/notifications", "GET", undefined, { cookie }));
    expect(notesAfterNeg.filter((n) => n.kind === "sync_summary")).toHaveLength(0);
    const jobsAfterNeg = await json<{ candidatesCreated: number }[]>(await call(`/email-accounts/${mailbox}/jobs`, "GET", undefined, { cookie }));
    expect(jobsAfterNeg[0].candidatesCreated).toBe(0);
    // Silent receipts ARE stored in detection_sources with candidate_id IS NULL
    const silentCount = await pool.query(
      "SELECT count(*)::int AS n FROM detection_sources WHERE email_account_id = $1 AND candidate_id IS NULL",
      [mailbox],
    );
    expect(silentCount.rows[0].n).toBe(25);

    // Second regular monthly payment from StudioCloud (still no recurring wording) promotes the silent receipt into 1 card!
    gmail.messages.push(
      rawMail(
        "studio-2",
        "StudioCloud <billing@studiocloud.example>",
        "Your receipt from StudioCloud",
        "2026-12-05",
        "Payment received\nInvoice No: SC-2\nTotal\nTHB 299.00",
      ),
      // Real platform memberships + Thai phone bill still found alongside the one-off receipts
      rawMail(
        "gu-1",
        "Grab <no-reply@grab.example>",
        "Your GrabUnlimited subscription receipt",
        "2026-12-15",
        "Payment received\nPlan: GrabUnlimited Monthly\nYour GrabUnlimited membership has been renewed automatically.\nTotal\nTHB 19.00\nNext billing date: 2027-01-15",
      ),
      rawMail(
        "uw-plus-1",
        "Upwork <billing@upwork.example>",
        "Your Upwork Freelancer Plus membership receipt",
        "2026-12-12",
        "Payment received\nPlan: Freelancer Plus (Monthly)\nAuto-renew enabled\nAmount paid\n$20.00",
      ),
      rawMail(
        "ais-1",
        "AIS <ebill@ais.example>",
        "ใบเสร็จรับเงินค่าบริการรายเดือน AIS",
        "2026-12-05",
        "ใบเสร็จรับเงิน/ใบกำกับภาษี\nบริการ: AIS Postpaid\nค่าโทรศัพท์รายเดือน รอบบิล 11/2569\nชำระค่าบริการเรียบร้อย\nวันที่ชำระ: 5 ธ.ค. 2569\nยอดชำระทั้งสิ้น\n640.93 บาท",
      ),
    );
    await sync(cookie, mailbox);
    const cards = await pending(cookie);
    expect(cards.map((c) => c.serviceName).sort()).toEqual([
      "AIS Postpaid",
      "GrabUnlimited",
      "StudioCloud",
      "Upwork Freelancer Plus",
    ]);
    expect(cards.find((c) => c.serviceName === "StudioCloud")).toMatchObject({
      amountInMinorUnits: 29900,
      currency: "THB",
      cycle: "monthly",
      cycleSource: "inferred",
      periodCount: 2,
    });
    expect(cards.find((c) => c.serviceName === "GrabUnlimited")).toMatchObject({
      amountInMinorUnits: 1900,
      currency: "THB",
      cycle: "monthly",
    });
    expect(cards.find((c) => c.serviceName === "Upwork Freelancer Plus")).toMatchObject({
      amountInMinorUnits: 2000,
      currency: "USD",
      cycle: "monthly",
    });
    expect(cards.find((c) => c.serviceName === "AIS Postpaid")).toMatchObject({
      amountInMinorUnits: 64093,
      currency: "THB",
      cycle: "monthly",
    });

    // Confirm StudioCloud, then receive a 3rd monthly receipt WITHOUT recurring wording -> matches renewal automatically!
    const studioCard = cards.find((c) => c.serviceName === "StudioCloud")!;
    const confirmed = await json<{ subscriptionId: string }>(await confirmFields(cookie, studioCard));
    currentNow = new Date("2027-01-06T03:00:00Z");
    gmail.messages.push(
      rawMail(
        "studio-3",
        "StudioCloud <billing@studiocloud.example>",
        "Your receipt from StudioCloud",
        "2027-01-05",
        "Payment received\nInvoice No: SC-3\nTotal\nTHB 299.00",
      ),
    );
    await sync(cookie, mailbox);
    expect(await payments(cookie, confirmed.subscriptionId)).toHaveLength(3);
    expect((await activeSubscriptions(cookie))[0].nextBillingDate).toBe("2027-02-05");
  });

  it("cleans up legacy v1 wrong Gmail cards automatically without touching decided, OCR, or valid recurring cards, and re-reads legacy sources on next sync", async () => {
    const cookie = await signup("legacy-cleanup@example.test");
    const mailbox = await connectGmail(cookie);
    const { rows: [{ id: accountId }] } = await pool.query<{ id: string }>(
      "SELECT id FROM accounts WHERE email = 'legacy-cleanup@example.test'",
    );

    // 1. Add a scanned OCR receipt with NO cycle or recurring wording -> MUST be preserved!
    await call("/receipt-ocr/consent", "POST", { accepted: true }, { cookie });
    const png = buildSyntheticDocumentBytes("png", ["Payment Receipt", "Service: ScannedShop", "Total: THB 120.00", "Paid Date: 2026-12-03"].join("\n"));
    await json(await call("/documents", "POST", { filename: "shop.png", contentBase64: png.bytes.toString("base64"), runOcr: true }, { cookie }), 201);
    await drain();

    // 2. Seed pre-deploy v1 database state directly:
    // - email_accounts.rules_version = 1
    // - 4 wrong pending cards (Grab 21 irregular emails, My Lotus's 1, Upwork 1, OpenRouter 1) with null amounts/cycles
    // - 1 valid legacy Gmail card WITH explicit cycle (Netflix)
    // - 1 valid legacy Gmail card WITH a 3-month repeating pattern (StreamBox)
    // - 1 legacy Gmail card for a real HTML subscription whose v1 parser missed BOTH price and cycle (Spotify) -> cleaned on read, then recovered on rescan!
    // - 1 user-dismissed card and 1 user-approved card -> MUST stay untouched!
    await pool.query("UPDATE email_accounts SET rules_version = 1, synced_range_days = 90 WHERE id = $1", [mailbox]);

    const seedLegacyCard = async (input: {
      name: string;
      key: string;
      state?: "pending" | "approved" | "dismissed";
      amount?: number | null;
      currency?: "THB" | "USD" | null;
      cycle?: string | null;
      cycleSource?: string | null;
      sources: { msgId: string; paidOn: string; amount?: number | null; currency?: "THB" | "USD" | null; cycle?: string | null }[];
    }) => {
      const state = input.state ?? "pending";
      const { rows: [{ id: candId }] } = await pool.query<{ id: string }>(
        `INSERT INTO subscription_candidates (
           account_id, state, kind, group_key, merchant_key, account_key, service_name,
           amount_in_minor_units, currency, cycle, cycle_source,
           decision, dismiss_reason, decided_at, rules_version
         ) VALUES ($1,$2,'new',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,1) RETURNING id`,
        [
          accountId,
          state,
          `${input.key}|mailbox:${mailbox}|${input.currency ?? "-"}`,
          input.key,
          `mailbox:${mailbox}`,
          input.name,
          input.amount ?? null,
          input.currency ?? null,
          input.cycle ?? null,
          input.cycleSource ?? null,
          state === "approved" ? "confirm" : state === "dismissed" ? "dismiss" : null,
          state === "dismissed" ? "one_time" : null,
          state === "pending" ? null : currentNow,
        ],
      );
      for (const s of input.sources) {
        await pool.query(
          `INSERT INTO detection_sources (
             account_id, source_kind, email_account_id, external_message_id, line_item_key,
             event_kind, merchant_key, account_key, extracted, occurred_on, candidate_id, parser_version
           ) VALUES ($1,'gmail',$2,$3,'','payment',$4,$5,$6,$7,$8,1)`,
          [
            accountId,
            mailbox,
            s.msgId,
            input.key,
            `mailbox:${mailbox}`,
            JSON.stringify({
              name: input.name,
              amountInMinorUnits: s.amount ?? null,
              currency: s.currency ?? null,
              cycle: s.cycle ?? null,
              paidOn: s.paidOn,
            }),
            s.paidOn,
            candId,
          ],
        );
      }
      return candId;
    };

    const grabDates = Array.from({ length: 21 }, (_, i) => `2026-11-${String((i % 20) + 1).padStart(2, "0")}`);
    await seedLegacyCard({
      name: "Grab",
      key: "grab",
      sources: grabDates.map((d, i) => ({ msgId: `old-grab-${i}`, paidOn: d })),
    });
    await seedLegacyCard({
      name: "My Lotus's",
      key: "mylotuss",
      sources: [{ msgId: "old-lotuss", paidOn: "2026-12-10" }],
    });
    await seedLegacyCard({
      name: "Upwork",
      key: "upwork",
      sources: [{ msgId: "old-upwork", paidOn: "2026-12-08" }],
    });
    await seedLegacyCard({
      name: "OpenRouter, Inc",
      key: "openrouter",
      sources: [{ msgId: "old-openrouter", paidOn: "2026-12-12" }],
    });
    await seedLegacyCard({
      name: "Netflix",
      key: "netflix",
      amount: 41900,
      currency: "THB",
      cycle: "monthly",
      cycleSource: "extracted",
      sources: [{ msgId: "old-netflix", paidOn: "2026-12-15", amount: 41900, currency: "THB", cycle: "monthly" }],
    });
    await seedLegacyCard({
      name: "StreamBox",
      key: "streambox",
      amount: 14900,
      currency: "THB",
      cycle: "monthly",
      cycleSource: "inferred",
      sources: [
        { msgId: "old-sb-1", paidOn: "2026-10-05", amount: 14900, currency: "THB" },
        { msgId: "old-sb-2", paidOn: "2026-11-05", amount: 14900, currency: "THB" },
        { msgId: "old-sb-3", paidOn: "2026-12-05", amount: 14900, currency: "THB" },
      ],
    });
    // Real Spotify HTML email where v1 missed both amount and cycle
    await seedLegacyCard({
      name: "Spotify",
      key: "spotify",
      sources: [{ msgId: "old-spotify", paidOn: "2026-12-10" }],
    });
    const dismissedId = await seedLegacyCard({
      name: "OldDismissed",
      key: "olddismissed",
      state: "dismissed",
      sources: [{ msgId: "old-dismissed", paidOn: "2026-12-01" }],
    });
    const approvedId = await seedLegacyCard({
      name: "OldApproved",
      key: "oldapproved",
      state: "approved",
      amount: 9900,
      currency: "THB",
      cycle: "monthly",
      cycleSource: "extracted",
      sources: [{ msgId: "old-approved", paidOn: "2026-12-01", amount: 9900, currency: "THB", cycle: "monthly" }],
    });

    // Step A: Immediately after deploy (BEFORE any new sync), opening the app removes the wrong legacy cards automatically.
    const afterDeploy = await pending(cookie);
    expect(afterDeploy.map((c) => c.serviceName).sort()).toEqual(["Netflix", "ScannedShop", "StreamBox"]);
    expect((await summary(cookie)).pendingCount).toBe(3);

    // Decided cards were NEVER touched!
    const decidedStates = await pool.query<{ id: string; state: string }>(
      "SELECT id, state FROM subscription_candidates WHERE id IN ($1, $2) ORDER BY service_name",
      [approvedId, dismissedId],
    );
    expect(decidedStates.rows).toEqual([
      { id: approvedId, state: "approved" },
      { id: dismissedId, state: "dismissed" },
    ]);

    // Step B: On the next sync, rules_version = 1 triggers a rescan of existing Gmail messages with v2 rules.
    const raw = (id: string, from: string, subject: string, paidOn: string, text: string): FixtureMessage => {
      historyCounter += 1;
      return { id, historyId: historyCounter, from, subject, receivedAt: `${paidOn}T06:00:00Z`, text };
    };
    gmail.messages = [
      ...grabDates.map((d, i) =>
        raw(`old-grab-${i}`, "Grab <no-reply@grab.example>", "Your Grab E-Receipt", d, `Ride receipt\nTotal\nTHB ${100 + i * 17}.00`),
      ),
      raw("old-lotuss", "My Lotus's <ereceipt@lotuss.example>", "My Lotus's e-Receipt", "2026-12-10", "My Lotus's e-Receipt\nยอดรวมสุทธิ\n348.50 บาท"),
      raw("old-upwork", "Upwork <donotreply@upwork.example>", "Payment Receipt from Upwork", "2026-12-08", "Thank you for your payment\nMilestone 1\nTotal\n$150.00"),
      raw("old-openrouter", "OpenRouter, Inc <receipts@openrouter.example>", "Your receipt from OpenRouter, Inc", "2026-12-12", "Receipt from OpenRouter, Inc\nAmount paid\n$10.00\nTotal\n$10.00"),
      // Real Spotify HTML email recovered by v2 rescan!
      raw("old-spotify", "Spotify <no-reply@spotify.example>", "ใบเสร็จรับเงิน Spotify Premium รายเดือน", "2026-12-10", "ใบเสร็จรับเงิน\nแพ็กเกจ Spotify Premium รายเดือน ต่ออายุอัตโนมัติ\nยอดชำระทั้งสิ้น\n139.00 บาท"),
      // Decided message must stay untouched on rescan
      raw("old-dismissed", "OldDismissed <b@old.example>", "Your OldDismissed subscription receipt", "2026-12-01", "Subscription payment\nTotal\nTHB 99.00"),
    ];

    await sync(cookie, mailbox);
    // The 4 wrong cards stay gone; Spotify is recovered with its real next-line price & monthly cycle; Netflix, StreamBox, ScannedShop stay!
    const afterRescan = await pending(cookie);
    expect(afterRescan.map((c) => c.serviceName).sort()).toEqual(["Netflix", "ScannedShop", "Spotify", "StreamBox"]);
    expect(afterRescan.find((c) => c.serviceName === "Spotify")).toMatchObject({
      amountInMinorUnits: 13900,
      currency: "THB",
      cycle: "monthly",
    });
    // Mailbox is now at rules_version = 2 and old-grab/lotuss/upwork/openrouter sources are upgraded to parser_version = 2 silently
    const acctVer = await pool.query<{ rules_version: number }>("SELECT rules_version FROM email_accounts WHERE id = $1", [mailbox]);
    expect(acctVer.rows[0].rules_version).toBe(2);
    const openRouterSrc = await pool.query<{ parser_version: number; candidate_id: string | null; extracted: { amountInMinorUnits: number } }>(
      "SELECT parser_version, candidate_id, extracted FROM detection_sources WHERE email_account_id = $1 AND external_message_id = 'old-openrouter'",
      [mailbox],
    );
    expect(openRouterSrc.rows[0]).toMatchObject({
      parser_version: 2,
      candidate_id: null,
      extracted: expect.objectContaining({ amountInMinorUnits: 1000 }),
    });

    // Account with ONLY the 4 wrong legacy cards + unread sync_summary: all 4 and the stale unread summary disappear on load.
    gmail.messages = [];
    const onlyWrongCookie = await signup("only-wrong-legacy@example.test");
    const onlyWrongMailbox = await connectGmail(onlyWrongCookie);
    const { rows: [{ id: onlyWrongAccountId }] } = await pool.query<{ id: string }>(
      "SELECT id FROM accounts WHERE email = 'only-wrong-legacy@example.test'",
    );
    const { rows: [{ id: wrongCandId }] } = await pool.query<{ id: string }>(
      `INSERT INTO subscription_candidates (account_id, state, kind, group_key, merchant_key, account_key, service_name, rules_version)
       VALUES ($1,'pending','new',$2,'openrouter',$3,'OpenRouter, Inc',1) RETURNING id`,
      [onlyWrongAccountId, `openrouter|mailbox:${onlyWrongMailbox}|-`, `mailbox:${onlyWrongMailbox}`],
    );
    await pool.query(
      `INSERT INTO detection_sources (account_id, source_kind, email_account_id, external_message_id, line_item_key, event_kind, merchant_key, account_key, extracted, occurred_on, candidate_id, parser_version)
       VALUES ($1,'gmail',$2,'only-wrong-1','','payment','openrouter',$3,'{"name":"OpenRouter, Inc"}','2026-12-12',$4,1)`,
      [onlyWrongAccountId, onlyWrongMailbox, `mailbox:${onlyWrongMailbox}`, wrongCandId],
    );
    await pool.query(
      `INSERT INTO notifications (account_id, kind, title, body, dedupe_key)
       VALUES ($1,'sync_summary','พบ 1 รายการใน Gmail ที่รอคุณตรวจสอบ','รอตรวจสอบ','sync:legacy-only-wrong')`,
      [onlyWrongAccountId],
    );
    expect(await summary(onlyWrongCookie)).toMatchObject({ pendingCount: 0, unreadNotifications: 0 });
    expect(await pending(onlyWrongCookie)).toEqual([]);
  });

  it("resumes an interrupted one-time v2 rules rescan from its saved page token and resets last_synced_at on reconnect", async () => {
    const cookie = await signup("rescan-resume@example.test");
    const mailbox = await connectAndSearch(cookie);
    // Downgrade the already-synced mailbox to rules_version = 1 to simulate pre-deploy state.
    await pool.query(
      "UPDATE email_accounts SET rules_version = 1, synced_range_days = 90, history_checkpoint = '10' WHERE id = $1",
      [mailbox],
    );
    const service = app.get(DiscoveryService);
    // Waiting for an explicit user search: the background worker never auto-rescans.
    expect(await service.processPending()).toBe(0);

    gmail.messages = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"].map((d, i) =>
      receiptEmail({
        id: `rr-${i}`,
        merchant: `Plan ${String.fromCharCode(65 + i)}`,
        account: "rescan-resume@example.test",
        paidOn: d,
        amount: "99.00",
        cycle: "Monthly",
      }),
    );
    gmail.failAfterReads = 3;
    gmail.reads = 0;
    // User starts an incremental search; rules_version = 1 forces a full-window rescan, interrupted after page 1.
    await sync(cookie, mailbox);
    const failedJob = await job(mailbox);
    expect(failedJob.state).toBe("failed");
    expect(failedJob.page_token).not.toBeNull();
    expect(await pending(cookie)).toHaveLength(3);
    // rules_version stays 1 until the rescan finishes.
    expect((await pool.query<{ rules_version: number }>("SELECT rules_version FROM email_accounts WHERE id = $1", [mailbox])).rows[0].rules_version).toBe(1);

    // Retry resumes from page_token without re-reading page 1, then bumps rules_version to 2.
    gmail.failAfterReads = null;
    gmail.reads = 0;
    await sync(cookie, mailbox);
    expect(gmail.reads).toBe(2);
    expect(await pending(cookie)).toHaveLength(4);
    expect((await pool.query<{ rules_version: number; last_synced_at: Date | null }>(
      "SELECT rules_version, last_synced_at FROM email_accounts WHERE id = $1",
      [mailbox],
    )).rows[0]).toMatchObject({ rules_version: 2, last_synced_at: expect.any(Date) });

    // Reconnecting clears last_synced_at, keeps rules_version = 2, and does not auto-start a search.
    await pool.query("UPDATE email_accounts SET rules_version = 1 WHERE id = $1", [mailbox]);
    expect(await connectGmail(cookie, 90, "reconnect-check")).toBe(mailbox);
    expect(await service.processPending()).toBe(0);
    expect((await pool.query<{ rules_version: number; last_synced_at: Date | null; synced_range_days: number }>(
      "SELECT rules_version, last_synced_at, synced_range_days FROM email_accounts WHERE id = $1",
      [mailbox],
    )).rows[0]).toEqual({ rules_version: 2, last_synced_at: null, synced_range_days: 0 });
  });
});
