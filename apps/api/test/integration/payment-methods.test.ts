import { fileURLToPath } from "node:url";
import type { INestApplication } from "@nestjs/common";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { runner } from "node-pg-migrate";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildSyntheticDocumentBytes } from "../../../../eval/receipts/fixtures";
import { createApi } from "../../src/api";
import { DiscoveryService } from "../../src/discovery/discovery-service";
import { FixtureGmailClient } from "../../src/discovery/gmail";
import { DeterministicFakeOcrExtractor } from "../../src/receipts/ocr-adapter";
import { ReceiptOcrService } from "../../src/receipts/receipt-service";
import { MemoryDocumentStorage } from "../../src/receipts/storage";

// C-07: payment methods on bills. All data is synthetic.
let db: StartedPostgreSqlContainer;
let pool: Pool;
let app: INestApplication;
let base: string;
const origin = "https://whatsubb.example.test";
const codeInbox = new Map<string, string>();
const now = new Date("2027-01-10T03:00:00Z");
const UNKNOWN = "00000000-0000-4000-8000-000000000000";

type Method = { id: string; kind: string; label: string; issuer: string | null; last4: string | null; color: string; version: number };
type Bill = { id: string; name: string; paymentMethodId: string | null; nextBillingDate: string | null; version: number };

function call(path: string, method = "GET", body?: object, headers: Record<string, string> = {}) {
  return fetch(base + path, {
    method,
    headers: { origin, "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function json<T>(res: Response, status = 200): Promise<T> {
  if (res.status !== status) throw new Error(`Expected ${status}, got ${res.status}: ${await res.text()}`);
  return (await res.json()) as T;
}

async function signup(email: string): Promise<string> {
  const res = await call("/auth/signup", "POST", { name: "Tester", email, password: "method-password-1", consent: true });
  expect(res.status).toBe(202);
  const verify = await call("/auth/verify-email", "POST", { email, code: codeInbox.get(email) }, {
    cookie: res.headers.get("set-cookie")!.split(";")[0],
  });
  expect(verify.status).toBe(204);
  return verify.headers.get("set-cookie")!.split(";")[0];
}

const CARD = { kind: "card", label: "Everyday card", issuer: "Sample Bank", last4: "4242", color: "forest" };
const addMethod = async (cookie: string, extra: object = {}) =>
  json<Method>(await call("/payment-methods", "POST", { ...CARD, ...extra }, { cookie }), 201);
const methods = async (cookie: string) => json<Method[]>(await call("/payment-methods", "GET", undefined, { cookie }));
const addBill = async (cookie: string, extra: object = {}) =>
  json<Bill>(await call("/subscriptions", "POST", {
    name: "Music", amountInMinorUnits: 13900, currency: "THB", cycle: "monthly", nextBillingDate: "2027-02-01", nextBillingDateSource: "user-confirmed", ...extra,
  }, { cookie }), 201);
const getBill = async (cookie: string, id: string) => json<Bill>(await call(`/subscriptions/${id}`, "GET", undefined, { cookie }));
const patch = (cookie: string, bill: Bill, body: object) =>
  call(`/subscriptions/${bill.id}`, "PATCH", body, { cookie, "if-match": `"${bill.version}"` });

describe("Payment methods", () => {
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
      now: () => new Date(now.getTime()),
      sendCode: async (email, code) => {
        codeInbox.set(email, code);
      },
      receiptOcr: { storage: new MemoryDocumentStorage(), ocrExtractor: new DeterministicFakeOcrExtractor(), logger: () => {} },
      discovery: { gmailClient: new FixtureGmailClient(), tokenEncryptionKey: Buffer.alloc(32, 9).toString("base64"), logger: () => {} },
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

  it("plan 9: creates, edits and lists them per account, with a version on every change", async () => {
    const cookie = await signup("method-owner@example.test");
    const card = await addMethod(cookie, { label: "  Everyday   card " });
    expect(card).toEqual({ id: card.id, ...CARD, version: 1 });
    const cash = await addMethod(cookie, { kind: "cash", label: "เงินสด", issuer: null, last4: null, color: "sand" });
    expect((await methods(cookie)).map((m) => m.id)).toEqual([card.id, cash.id]);

    const again = await call("/payment-methods", "POST", { ...CARD, label: "EVERYDAY CARD" }, { cookie });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: "payment_method_taken", paymentMethodId: card.id });

    expect((await call(`/payment-methods/${card.id}`, "PATCH", { color: "ocean" }, { cookie })).status).toBe(428);
    const edited = await json<Method>(await call(`/payment-methods/${card.id}`, "PATCH", { color: "ocean" }, { cookie, "if-match": '"1"' }));
    expect(edited).toEqual({ ...card, color: "ocean", version: 2 });
    expect((await call(`/payment-methods/${card.id}`, "PATCH", { color: "lime" }, { cookie, "if-match": '"1"' })).status).toBe(412);
    expect((await call("/payment-methods")).status).toBe(401);

    const other = await signup("method-other@example.test");
    expect(await methods(other)).toEqual([]);
    for (const [method, body] of [["PATCH", { color: "lime" }], ["DELETE", undefined]] as const) {
      expect((await call(`/payment-methods/${card.id}`, method, body, { cookie: other, "if-match": '"2"' })).status).toBe(404);
    }
    const theirs = await addBill(other);
    for (const id of [card.id, UNKNOWN]) {
      const res = await patch(other, theirs, { paymentMethodId: id });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: "payment_method_unavailable" });
    }
    expect((await call("/subscriptions", "POST", { name: "X", amountInMinorUnits: 100, currency: "THB", cycle: "monthly", paymentMethodId: card.id }, { cookie: other })).status).toBe(400);
  });

  it("plan 4, 5: refuses a full number, expiry or CVV in every field and never repeats it", async () => {
    const cookie = await signup("method-secret@example.test");
    for (const bad of [
      { label: "4111 1111 1111 1111" }, { label: "๔๑๑๑๑๑๑๑" }, { issuer: "4111-1111-1111-1111" }, { last4: "4111111111111111" }, { label: "Visa 12/28" }, { issuer: "CVV 123" },
    ]) {
      const res = await call("/payment-methods", "POST", { ...CARD, ...bad }, { cookie });
      const text = await res.text();
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect(JSON.parse(text)).toMatchObject({ error: "payment_secret_not_accepted" });
      expect(text).not.toMatch(/4111|๔๑๑๑/);
    }
    for (const bad of [
      { last4: "424" }, { last4: 4242 }, { kind: "crypto" }, { color: "#ff0000" }, { label: " " }, { label: "x".repeat(41) }, { cvv: "123" }, { cardNumber: "4111111111111111" }, { expiry: "12/28" },
    ]) expect((await call("/payment-methods", "POST", { ...CARD, ...bad }, { cookie })).status, JSON.stringify(bad)).toBe(400);
    const card = await addMethod(cookie);
    expect((await call(`/payment-methods/${card.id}`, "PATCH", { label: "4111111111111111" }, { cookie, "if-match": '"1"' })).status).toBe(400);
    expect(await methods(cookie)).toEqual([card]);
  });

  it("plan 10, 11: an edit without the field keeps it, paying keeps it, and deleting the method leaves the bill with none", async () => {
    const cookie = await signup("method-delete@example.test");
    const card = await addMethod(cookie);
    const bill = await addBill(cookie, { paymentMethodId: card.id });
    const plain = await addBill(cookie, { name: "Plain" });
    expect([bill.paymentMethodId, plain.paymentMethodId]).toEqual([card.id, null]);
    // An older web app does not know the field.
    const renamed = await json<Bill>(await patch(cookie, bill, { name: "Music family" }));
    expect(renamed.paymentMethodId).toBe(card.id);
    const paid = await json<{ subscription: Bill }>(await call(`/subscriptions/${bill.id}/payments`, "POST", { paidOn: "2027-01-10", dueDate: "2027-02-01" }, {
      cookie, "if-match": `"${renamed.version}"`, "idempotency-key": "pay-music",
    }), 201);
    expect(paid.subscription).toMatchObject({ paymentMethodId: card.id, nextBillingDate: "2027-03-01" });

    expect((await call(`/payment-methods/${card.id}`, "DELETE", undefined, { cookie })).status).toBe(428);
    expect(await json(await call(`/payment-methods/${card.id}`, "DELETE", undefined, { cookie, "if-match": '"1"' }))).toEqual({ id: card.id, releasedBills: 1 });
    expect(await getBill(cookie, bill.id)).toMatchObject({
      name: "Music family", paymentMethodId: null, nextBillingDate: "2027-03-01", version: paid.subscription.version + 1,
    });
    expect((await getBill(cookie, plain.id)).version).toBe(plain.version);
    expect(await json<unknown[]>(await call(`/subscriptions/${bill.id}/payments`, "GET", undefined, { cookie }))).toHaveLength(1);
    expect(await methods(cookie)).toEqual([]);
  });

  it("plan 13: clearing data and deleting the account remove them, for that account only", async () => {
    const cookie = await signup("method-clear@example.test");
    const keep = await signup("method-keep@example.test");
    await addMethod(keep);
    const card = await addMethod(cookie);
    await addBill(cookie, { paymentMethodId: card.id });
    expect((await call("/me/data", "DELETE", undefined, { cookie })).ok).toBe(true);
    expect(await methods(cookie)).toEqual([]);
    const next = await addMethod(cookie);
    await addBill(cookie, { paymentMethodId: next.id });
    expect((await call("/me", "DELETE", undefined, { cookie })).ok).toBe(true);
    expect((await pool.query("SELECT count(*)::int AS n FROM payment_methods WHERE id = ANY($1)", [[card.id, next.id]])).rows[0].n).toBe(0);
    expect(await methods(keep)).toHaveLength(1);
  });
});
