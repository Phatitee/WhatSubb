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

// Home and the user's own spaces on bills. All data is synthetic.
let db: StartedPostgreSqlContainer;
let pool: Pool;
let app: INestApplication;
let base: string;
const origin = "https://whatsubb.example.test";
const codeInbox = new Map<string, string>();
const now = new Date("2027-01-10T03:00:00Z");
const UNKNOWN = "00000000-0000-4000-8000-000000000000";

type Space = { id: string; name: string; version: number };
type Bill = {
  id: string; name: string; vehicleId: string | null; vehicleRenewalType: string | null; space: string | null; version: number;
};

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
  const res = await call("/auth/signup", "POST", { name: "Tester", email, password: "space-password-1", consent: true });
  expect(res.status).toBe(202);
  const verify = await call("/auth/verify-email", "POST", { email, code: codeInbox.get(email) }, {
    cookie: res.headers.get("set-cookie")!.split(";")[0],
  });
  expect(verify.status).toBe(204);
  return verify.headers.get("set-cookie")!.split(";")[0];
}

const addSpace = async (cookie: string, name: string) => json<Space>(await call("/spaces", "POST", { name }, { cookie }), 201);
const spaces = async (cookie: string) => json<Space[]>(await call("/spaces", "GET", undefined, { cookie }));
const addVehicle = async (cookie: string, name = "Civic") =>
  json<{ id: string }>(await call("/vehicles", "POST", { name }, { cookie }), 201);
const addBill = async (cookie: string, extra: object = {}) =>
  json<Bill>(await call("/subscriptions", "POST", {
    name: "Rent", amountInMinorUnits: 1200000, currency: "THB", cycle: "monthly", nextBillingDate: "2027-02-01", nextBillingDateSource: "user-confirmed", ...extra,
  }, { cookie }), 201);
const getBill = async (cookie: string, id: string) => json<Bill>(await call(`/subscriptions/${id}`, "GET", undefined, { cookie }));
const patch = (cookie: string, bill: Bill, body: object) =>
  call(`/subscriptions/${bill.id}`, "PATCH", body, { cookie, "if-match": `"${bill.version}"` });

describe("Home and custom spaces on bills", () => {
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

  it("plan 9: creates, renames and archives a space; its bill and payment stay as a General bill", async () => {
    const cookie = await signup("work-space@example.test");
    const work = await addSpace(cookie, "Work");
    const bill = await addBill(cookie, { space: work.id });
    expect(bill).toMatchObject({ space: work.id, vehicleId: null });
    const paid = await call(`/subscriptions/${bill.id}/payments`, "POST", { paidOn: "2027-01-10", amountInMinorUnits: 1200000, dueDate: "2027-02-01" }, {
      cookie, "if-match": '"1"', "idempotency-key": "pay-rent",
    });
    expect((await json<{ subscription: Bill }>(paid, 201)).subscription.space).toBe(work.id);

    expect((await call(`/spaces/${work.id}`, "PATCH", { name: "Office" }, { cookie })).status).toBe(428);
    const office = await json<Space>(await call(`/spaces/${work.id}`, "PATCH", { name: "Office" }, { cookie, "if-match": '"1"' }));
    expect(office).toEqual({ id: work.id, name: "Office", version: 2 });
    expect((await call(`/spaces/${work.id}`, "PATCH", { name: "Studio" }, { cookie, "if-match": '"1"' })).status).toBe(412);
    expect((await getBill(cookie, bill.id)).space).toBe(work.id);

    const beforeArchive = await getBill(cookie, bill.id);
    const archived = await json<{ id: string; releasedBills: number }>(
      await call(`/spaces/${work.id}/archive`, "POST", {}, { cookie, "if-match": '"2"' }),
    );
    expect(archived).toEqual({ id: work.id, releasedBills: 1 });
    expect(await spaces(cookie)).toEqual([]);
    const after = await getBill(cookie, bill.id);
    expect(after).toMatchObject({ space: null, vehicleId: null, version: beforeArchive.version + 1 });
    expect(await json<unknown[]>(await call(`/subscriptions/${bill.id}/payments`, "GET", undefined, { cookie }))).toHaveLength(1);

    // An archived space takes no new bills, and its name can be used again.
    expect((await patch(cookie, after, { space: work.id })).status).toBe(400);
    expect((await addSpace(cookie, "Office")).id).not.toBe(work.id);
  });

  it("plan 10: checks names after trimming, against duplicates and the built-in choices", async () => {
    const cookie = await signup("names@example.test");
    const work = await addSpace(cookie, "  Work  ");
    expect(work.name).toBe("Work");
    const again = await call("/spaces", "POST", { name: "work" }, { cookie });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: "space_name_taken", spaceId: work.id });
    for (const reserved of ["Home", " vehicles ", "GENERAL BILL", "All Bills"]) {
      const res = await call("/spaces", "POST", { name: reserved }, { cookie });
      expect(res.status, reserved).toBe(400);
      expect(await res.json()).toMatchObject({ error: "space_name_reserved" });
    }
    for (const bad of [{ name: "" }, { name: "   " }, { name: "x".repeat(61) }, { name: 5 }, { name: "Ok", icon: "x" }]) {
      expect((await call("/spaces", "POST", bad, { cookie })).status).toBe(400);
    }
    const long = "ก".repeat(60);
    expect((await addSpace(cookie, long)).name).toBe(long);
    const clash = await call(`/spaces/${work.id}`, "PATCH", { name: long }, { cookie, "if-match": '"1"' });
    expect(clash.status).toBe(409);
    expect((await call(`/spaces/${work.id}`, "PATCH", { name: "home" }, { cookie, "if-match": '"1"' })).status).toBe(400);
    // Changing only the case of its own name is allowed.
    expect((await json<Space>(await call(`/spaces/${work.id}`, "PATCH", { name: "WORK" }, { cookie, "if-match": '"1"' }))).name).toBe("WORK");
    expect((await spaces(cookie)).map((s) => s.name)).toEqual(["WORK", long]);
  });

  it("a repeated create at the same moment makes one space", async () => {
    const cookie = await signup("twice@example.test");
    const both = await Promise.all([call("/spaces", "POST", { name: "Work" }, { cookie }), call("/spaces", "POST", { name: "Work" }, { cookie })]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await spaces(cookie)).toHaveLength(1);
  });

  it("plan 13: another account cannot see, use or change my space, and a bill has one place at most", async () => {
    const owner = await signup("space-owner@example.test");
    const work = await addSpace(owner, "Work");
    const other = await signup("space-intruder@example.test");
    expect(await spaces(other)).toEqual([]);
    expect((await call(`/spaces/${work.id}`, "PATCH", { name: "Mine" }, { cookie: other, "if-match": '"1"' })).status).toBe(404);
    expect((await call(`/spaces/${work.id}/archive`, "POST", {}, { cookie: other, "if-match": '"1"' })).status).toBe(404);
    const own = await addBill(other);
    for (const space of [work.id, UNKNOWN, "vehicles", "all", 5]) {
      expect((await patch(other, own, { space })).status).toBe(400);
      expect((await call("/subscriptions", "POST", { name: "Crafted", amountInMinorUnits: 100, currency: "THB", cycle: "monthly", space }, { cookie: other })).status).toBe(400);
    }
    const car = await addVehicle(other);
    expect((await call("/subscriptions", "POST", { name: "Both", amountInMinorUnits: 100, currency: "THB", cycle: "monthly", space: "home", vehicleId: car.id }, { cookie: other })).status).toBe(400);
    expect((await call("/spaces", "GET")).status).toBe(401);
    expect(await json<Bill[]>(await call("/subscriptions", "GET", undefined, { cookie: other }))).toHaveLength(1);
    expect((await spaces(owner))[0]).toEqual(work);
  });

  it("plan 7, 14: omitted fields keep the saved place; an explicit move clears the old one", async () => {
    const cookie = await signup("moves@example.test");
    const car = await addVehicle(cookie);
    let bill = await addBill(cookie, { space: "home" });
    expect(bill.space).toBe("home");
    bill = await json<Bill>(await patch(cookie, bill, { name: "Condo rent" }));
    expect(bill).toMatchObject({ name: "Condo rent", space: "home" });
    // An older page that sends vehicleId but knows nothing of spaces keeps Home, and cannot
    // leave the bill in two places.
    bill = await json<Bill>(await patch(cookie, bill, { vehicleId: null, vehicleRenewalType: null }));
    expect(bill.space).toBe("home");
    expect((await patch(cookie, bill, { vehicleId: car.id })).status).toBe(400);

    bill = await json<Bill>(await patch(cookie, bill, { space: null, vehicleId: car.id, vehicleRenewalType: "annual_tax" }));
    expect(bill).toMatchObject({ space: null, vehicleId: car.id, vehicleRenewalType: "annual_tax" });
    expect((await patch(cookie, bill, { space: "home" })).status).toBe(400);
    bill = await json<Bill>(await patch(cookie, bill, { vehicleId: null }));
    expect(bill).toMatchObject({ space: null, vehicleId: null, vehicleRenewalType: null });
    const legacy = await addBill(cookie, { name: "Netflix" });
    expect(legacy.space).toBeNull();
  });

  it("archiving while a bill is being added never leaves a bill in the archived space", async () => {
    const cookie = await signup("race@example.test");
    const work = await addSpace(cookie, "Work");
    const bill = await addBill(cookie, { space: work.id });
    const results = await Promise.all([
      call(`/spaces/${work.id}/archive`, "POST", {}, { cookie, "if-match": '"1"' }),
      patch(cookie, bill, { name: "Renamed" }),
      ...Array.from({ length: 4 }, (_, i) =>
        call("/subscriptions", "POST", { name: `Bill ${i}`, amountInMinorUnits: 100, currency: "THB", cycle: "monthly", space: work.id }, { cookie })),
    ]);
    expect(results[0].status).toBe(200);
    expect(results.every((r) => r.status < 500)).toBe(true);
    const all = await json<Bill[]>(await call("/subscriptions", "GET", undefined, { cookie }));
    expect(all.filter((b) => b.space !== null)).toEqual([]);
  });

  it("C-19: clearing account data also removes spaces", async () => {
    const cookie = await signup("clear-spaces@example.test");
    const work = await addSpace(cookie, "Work");
    await addBill(cookie, { space: work.id });
    expect((await call("/me/data", "DELETE", undefined, { cookie })).status).toBe(204);
    expect(await spaces(cookie)).toEqual([]);
    expect((await pool.query("SELECT count(*)::int AS n FROM bill_spaces WHERE id = $1", [work.id])).rows[0].n).toBe(0);
  });

  it("plan 20: linking a receipt with a vehicle moves a Home bill to that vehicle", async () => {
    const cookie = await signup("link-home@example.test");
    const car = await addVehicle(cookie);
    const existing = await addBill(cookie, { name: "Vehicle tax", cycle: "annual", space: "home" });
    await call("/receipt-ocr/consent", "POST", { accepted: true }, { cookie });
    const png = buildSyntheticDocumentBytes("png", ["Payment Receipt", "Service: Vehicle tax", "Total: THB 1155.00", "Paid Date: 2027-01-05"].join("\n"));
    const upload = await json<{ id: string }>(await call("/documents", "POST", { filename: "tax.png", contentBase64: png.bytes.toString("base64"), runOcr: true }, { cookie }), 201);
    await app.get(ReceiptOcrService).drain();
    await app.get(DiscoveryService).drain();
    const doc = await json<{ candidateId: string }>(await call(`/documents/${upload.id}`, "GET", undefined, { cookie }));
    const link = (extra: object = {}) => call(`/review/candidates/${doc.candidateId}/link`, "POST", {
      subscriptionId: existing.id, vehicleId: car.id, vehicleRenewalType: "annual_tax", ...extra,
    }, { cookie });
    // M3: it is never moved without saying so.
    const asked = await link();
    expect(asked.status).toBe(409);
    expect(await asked.json()).toMatchObject({ error: "bill_would_move", currentPlace: "Home" });
    expect(await getBill(cookie, existing.id)).toMatchObject({ vehicleId: null, space: "home" });
    expect((await link({ moveBill: true })).status).toBe(200);
    expect(await getBill(cookie, existing.id)).toMatchObject({ vehicleId: car.id, vehicleRenewalType: "annual_tax", space: null });
  });
});
