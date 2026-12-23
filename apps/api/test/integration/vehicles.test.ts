import { fileURLToPath } from "node:url";
import type { INestApplication } from "@nestjs/common";
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { runner } from "node-pg-migrate";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildSyntheticDocumentBytes } from "../../../../eval/receipts/fixtures";
import { createApi } from "../../src/api";
import { DiscoveryService } from "../../src/discovery/discovery-service";
import { FixtureGmailClient } from "../../src/discovery/gmail";
import { DeterministicFakeOcrExtractor } from "../../src/receipts/ocr-adapter";
import { ReceiptOcrService } from "../../src/receipts/receipt-service";
import { MemoryDocumentStorage } from "../../src/receipts/storage";

// C-10–C-15, C-25: vehicle profiles and vehicle-linked bills. All data is synthetic.
let db: StartedPostgreSqlContainer;
let pool: Pool;
let app: INestApplication;
let base: string;
const origin = "https://whatsubb.example.test";
const codeInbox = new Map<string, string>();
let currentNow = new Date("2027-01-10T03:00:00Z");

type Vehicle = {
  id: string;
  name: string;
  registration: string | null;
  makeModel: string | null;
  archivedAt: string | null;
  version: number;
};
type Bill = {
  id: string;
  name: string;
  status: string;
  category: string;
  vehicleId: string | null;
  vehicleRenewalType: string | null;
  nextBillingDate: string | null;
  version: number;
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
  const res = await call("/auth/signup", "POST", { name: "Tester", email, password: "vehicle-password-1", consent: true });
  expect(res.status).toBe(202);
  const verify = await call("/auth/verify-email", "POST", { email, code: codeInbox.get(email) }, {
    cookie: res.headers.get("set-cookie")!.split(";")[0],
  });
  expect(verify.status).toBe(204);
  return verify.headers.get("set-cookie")!.split(";")[0];
}

async function addVehicle(cookie: string, name = "Civic", extra: object = {}) {
  return json<Vehicle>(await call("/vehicles", "POST", { name, ...extra }, { cookie }), 201);
}

const taxBill = (vehicleId: string | null, overrides: object = {}) => ({
  name: "Vehicle tax · Civic",
  amountInMinorUnits: 115500,
  currency: "THB",
  cycle: "annual",
  category: "vehicle",
  nextBillingDate: "2027-01-20",
  nextBillingDateSource: "user-confirmed",
  vehicleId,
  vehicleRenewalType: vehicleId ? "annual_tax" : null,
  ...overrides,
});

async function addBill(cookie: string, body: object) {
  return json<Bill>(await call("/subscriptions", "POST", body, { cookie }), 201);
}

async function bills(cookie: string) {
  return json<Bill[]>(await call("/subscriptions", "GET", undefined, { cookie }));
}

async function countBills(email: string) {
  const { rows } = await pool.query(
    "SELECT count(*)::int AS n FROM subscriptions s JOIN accounts a ON a.id = s.account_id WHERE a.email = $1",
    [email],
  );
  return rows[0].n as number;
}

describe("Vehicles and vehicle-linked bills (C-10–C-15, C-25)", () => {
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
        gmailClient: new FixtureGmailClient(),
        tokenEncryptionKey: Buffer.alloc(32, 9).toString("base64"),
        logger: () => {},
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
    currentNow = new Date("2027-01-10T03:00:00Z");
  });

  it("AC02: creates, lists, edits and reads several vehicles with optional details only", async () => {
    const cookie = await signup("garage@example.test");
    const civic = await addVehicle(cookie, "  Civic ", { registration: "1AB 2345", makeModel: "Honda Civic" });
    expect(civic).toMatchObject({ name: "Civic", registration: "1AB 2345", makeModel: "Honda Civic", archivedAt: null, version: 1 });
    const bike = await addVehicle(cookie, "Scooter");
    expect(bike).toMatchObject({ registration: null, makeModel: null });

    const list = await json<Vehicle[]>(await call("/vehicles", "GET", undefined, { cookie }));
    expect(list.map((v) => v.name)).toEqual(["Civic", "Scooter"]);

    const noMatch = await call(`/vehicles/${civic.id}`, "PATCH", { name: "Family car" }, { cookie });
    expect(noMatch.status).toBe(428);
    const edited = await call(`/vehicles/${civic.id}`, "PATCH", { name: "Family car", registration: null }, { cookie, "if-match": '"1"' });
    expect(edited.status).toBe(200);
    expect(edited.headers.get("etag")).toBe('"2"');
    expect(await edited.json()).toMatchObject({ name: "Family car", registration: null, makeModel: "Honda Civic", version: 2 });

    for (const bad of [{ name: "" }, { name: "x".repeat(61) }, { name: "Car", vin: "123" }, { name: "Car", registration: "x".repeat(21) }]) {
      expect((await call("/vehicles", "POST", bad, { cookie })).status).toBe(400);
    }
  });

  it("AC11: a repeated create does not make a second vehicle", async () => {
    const cookie = await signup("double-tap@example.test");
    const first = await addVehicle(cookie, "Civic");
    const again = await call("/vehicles", "POST", { name: "civic" }, { cookie });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: "vehicle_name_taken", vehicleId: first.id });
    expect(await json<Vehicle[]>(await call("/vehicles", "GET", undefined, { cookie }))).toHaveLength(1);
  });

  it("AC12: a stale vehicle edit is refused and changes nothing", async () => {
    const cookie = await signup("stale-vehicle@example.test");
    const civic = await addVehicle(cookie);
    await json(await call(`/vehicles/${civic.id}`, "PATCH", { name: "Civic 2" }, { cookie, "if-match": '"1"' }));
    const stale = await call(`/vehicles/${civic.id}`, "PATCH", { name: "Civic 3" }, { cookie, "if-match": '"1"' });
    expect(stale.status).toBe(412);
    expect((await json<Vehicle>(await call(`/vehicles/${civic.id}`, "GET", undefined, { cookie }))).name).toBe("Civic 2");
  });

  it("AC03, AC05: saves a bill linked to a vehicle once, and keeps normal bills unlinked", async () => {
    const email = "linked@example.test";
    const cookie = await signup(email);
    const civic = await addVehicle(cookie);
    const tax = await addBill(cookie, taxBill(civic.id));
    expect(tax).toMatchObject({ vehicleId: civic.id, vehicleRenewalType: "annual_tax", category: "vehicle" });
    const netflix = await addBill(cookie, { name: "Netflix", amountInMinorUnits: 41900, currency: "THB", cycle: "monthly" });
    expect(netflix).toMatchObject({ vehicleId: null, vehicleRenewalType: null });
    const all = await bills(cookie);
    expect(all.filter((b) => b.id === tax.id)).toHaveLength(1);
    expect(await countBills(email)).toBe(2);
    expect((await json<Bill>(await call(`/subscriptions/${tax.id}`, "GET", undefined, { cookie }))).vehicleId).toBe(civic.id);
  });

  it("M2: a vehicle archived meanwhile is refused by name, so the app can reload its list", async () => {
    const cookie = await signup("gone-vehicle@example.test");
    const civic = await addVehicle(cookie);
    const own = await addBill(cookie, taxBill(null));
    await json<Vehicle>(await call(`/vehicles/${civic.id}/archive`, "POST", { activeBills: "keep", billIds: [] }, { cookie, "if-match": '"1"' }));

    const created = await call("/subscriptions", "POST", taxBill(civic.id), { cookie });
    const moved = await call(`/subscriptions/${own.id}`, "PATCH", { vehicleId: civic.id, vehicleRenewalType: "annual_tax" }, { cookie, "if-match": '"1"' });
    for (const res of [created, moved]) {
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: "vehicle_unavailable" });
    }
    expect(await bills(cookie)).toHaveLength(1);
  });

  it("AC10: another account cannot read, change, archive or link to my vehicle", async () => {
    const owner = await signup("owner@example.test");
    const civic = await addVehicle(owner);
    const otherEmail = "intruder@example.test";
    const other = await signup(otherEmail);

    expect((await call(`/vehicles/${civic.id}`, "GET", undefined, { cookie: other })).status).toBe(404);
    expect((await call(`/vehicles/${civic.id}`, "PATCH", { name: "Mine" }, { cookie: other, "if-match": '"1"' })).status).toBe(404);
    expect((await call(`/vehicles/${civic.id}/archive`, "POST", { activeBills: "keep", billIds: [] }, { cookie: other, "if-match": '"1"' })).status).toBe(404);
    expect((await call(`/vehicles/${civic.id}`, "DELETE", undefined, { cookie: other, "if-match": '"1"' })).status).toBe(404);
    expect(await json<Vehicle[]>(await call("/vehicles", "GET", undefined, { cookie: other }))).toEqual([]);

    const crafted = await call("/subscriptions", "POST", taxBill(civic.id), { cookie: other });
    expect(crafted.status).toBe(400);
    expect(await crafted.text()).toContain("Invalid vehicle");
    const unknown = await call("/subscriptions", "POST", taxBill("00000000-0000-4000-8000-000000000000"), { cookie: other });
    expect(unknown.status).toBe(400);
    expect(await unknown.text()).toContain("Invalid vehicle");

    const own = await addBill(other, taxBill(null));
    const relink = await call(`/subscriptions/${own.id}`, "PATCH", { vehicleId: civic.id, vehicleRenewalType: "annual_tax" }, { cookie: other, "if-match": '"1"' });
    expect(relink.status).toBe(400);
    expect(await countBills(otherEmail)).toBe(1);
    expect((await json<Vehicle>(await call(`/vehicles/${civic.id}`, "GET", undefined, { cookie: owner }))).name).toBe("Civic");
  });

  it("AC11: a refused vehicle bill leaves no bill behind", async () => {
    const email = "refused@example.test";
    const cookie = await signup(email);
    const civic = await addVehicle(cookie);
    expect((await call("/subscriptions", "POST", taxBill(civic.id, { vehicleRenewalType: "fuel" }), { cookie })).status).toBe(400);
    expect((await call("/subscriptions", "POST", taxBill(null, { vehicleRenewalType: "annual_tax" }), { cookie })).status).toBe(400);
    await json(await call(`/vehicles/${civic.id}/archive`, "POST", { activeBills: "keep", billIds: [] }, { cookie, "if-match": '"1"' }));
    expect((await call("/subscriptions", "POST", taxBill(civic.id), { cookie })).status).toBe(400);
    expect(await countBills(email)).toBe(0);
  });

  it("AC07: moving a bill to another vehicle keeps one bill and its payment history", async () => {
    const cookie = await signup("move@example.test");
    const civic = await addVehicle(cookie, "Civic");
    const jazz = await addVehicle(cookie, "Jazz");
    const tax = await addBill(cookie, taxBill(civic.id));
    const paid = await call(`/subscriptions/${tax.id}/payments`, "POST", {
      paidOn: "2027-01-10", amountInMinorUnits: 115500, dueDate: "2027-01-20",
    }, { cookie, "if-match": '"1"', "idempotency-key": "pay-tax-1" });
    expect(paid.status).toBe(201);
    const afterPay = await json<Bill>(await call(`/subscriptions/${tax.id}`, "GET", undefined, { cookie }));
    expect(afterPay.nextBillingDate).toBe("2028-01-20");

    const moved = await json<Bill>(await call(`/subscriptions/${tax.id}`, "PATCH", { vehicleId: jazz.id }, {
      cookie, "if-match": `"${afterPay.version}"`,
    }));
    expect(moved).toMatchObject({ id: tax.id, vehicleId: jazz.id, vehicleRenewalType: "annual_tax", nextBillingDate: "2028-01-20" });
    const history = await json<unknown[]>(await call(`/subscriptions/${tax.id}/payments`, "GET", undefined, { cookie }));
    expect(history).toHaveLength(1);
    expect(await bills(cookie)).toHaveLength(1);

    // Removing the vehicle also clears the renewal type.
    const unlinked = await json<Bill>(await call(`/subscriptions/${tax.id}`, "PATCH", { vehicleId: null }, {
      cookie, "if-match": `"${moved.version}"`,
    }));
    expect(unlinked).toMatchObject({ vehicleId: null, vehicleRenewalType: null });
  });

  it("AC12: archiving asks what happens to active bills and keeps history either way", async () => {
    const cookie = await signup("archive@example.test");
    const civic = await addVehicle(cookie, "Civic");
    const tax = await addBill(cookie, taxBill(civic.id));
    const insurance = await addBill(cookie, taxBill(civic.id, { name: "Car insurance · Civic", vehicleRenewalType: "voluntary_insurance", amountInMinorUnits: 1800000, nextBillingDate: "2027-02-05" }));
    await addBill(cookie, taxBill(civic.id, { name: "Old repair", cycle: "one_time", status: "cancelled", vehicleRenewalType: "other" }));
    await call(`/subscriptions/${tax.id}/payments`, "POST", { paidOn: "2027-01-10", amountInMinorUnits: 115500, dueDate: "2027-01-20" }, { cookie, "if-match": '"1"', "idempotency-key": "arch-pay" });

    // Missing choice, or a list that no longer matches the active bills, changes nothing.
    expect((await call(`/vehicles/${civic.id}/archive`, "POST", { billIds: [tax.id, insurance.id] }, { cookie, "if-match": '"1"' })).status).toBe(400);
    const changed = await call(`/vehicles/${civic.id}/archive`, "POST", { activeBills: "cancel", billIds: [tax.id] }, { cookie, "if-match": '"1"' });
    expect(changed.status).toBe(409);
    expect(await changed.json()).toMatchObject({ error: "active_bills_changed" });
    expect((await json<Vehicle>(await call(`/vehicles/${civic.id}`, "GET", undefined, { cookie }))).archivedAt).toBeNull();

    const archived = await json<Vehicle>(await call(`/vehicles/${civic.id}/archive`, "POST", { activeBills: "cancel", billIds: [insurance.id, tax.id] }, { cookie, "if-match": '"1"' }));
    expect(archived.archivedAt).not.toBeNull();
    const after = await bills(cookie);
    expect(after.map((b) => [b.name, b.status, b.vehicleId]).sort()).toEqual([
      ["Car insurance · Civic", "cancelled", civic.id],
      ["Old repair", "cancelled", civic.id],
      ["Vehicle tax · Civic", "cancelled", civic.id],
    ]);
    expect(await json<unknown[]>(await call(`/subscriptions/${tax.id}/payments`, "GET", undefined, { cookie }))).toHaveLength(1);
    const { rows } = await pool.query(
      "SELECT count(*)::int AS n FROM reminder_jobs WHERE subscription_id = ANY($1) AND status = 'pending'",
      [[tax.id, insurance.id]],
    );
    expect(rows[0].n).toBe(0);
    // Archived vehicles are listed only on request, and can be restored.
    expect(await json<Vehicle[]>(await call("/vehicles", "GET", undefined, { cookie }))).toEqual([]);
    expect(await json<Vehicle[]>(await call("/vehicles?include=archived", "GET", undefined, { cookie }))).toHaveLength(1);
    const restored = await json<Vehicle>(await call(`/vehicles/${civic.id}/restore`, "POST", {}, { cookie, "if-match": `"${archived.version}"` }));
    expect(restored.archivedAt).toBeNull();
  });

  it("AC12: archiving with keep leaves active bills active and linked", async () => {
    const cookie = await signup("archive-keep@example.test");
    const civic = await addVehicle(cookie);
    const tax = await addBill(cookie, taxBill(civic.id));
    await json(await call(`/vehicles/${civic.id}/archive`, "POST", { activeBills: "keep", billIds: [tax.id] }, { cookie, "if-match": '"1"' }));
    const [bill] = await bills(cookie);
    expect(bill).toMatchObject({ status: "active", vehicleId: civic.id });
    // Editing a bill that already points at the archived vehicle keeps working.
    const edited = await call(`/subscriptions/${tax.id}`, "PATCH", { amountInMinorUnits: 120000 }, { cookie, "if-match": `"${bill.version}"` });
    expect(edited.status).toBe(200);
  });

  it("AC12: only a vehicle without bills can be deleted", async () => {
    const cookie = await signup("delete-vehicle@example.test");
    const civic = await addVehicle(cookie, "Civic");
    const spare = await addVehicle(cookie, "Spare");
    await addBill(cookie, taxBill(civic.id));
    const refused = await call(`/vehicles/${civic.id}`, "DELETE", undefined, { cookie, "if-match": '"1"' });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: "vehicle_has_bills" });
    expect((await call(`/vehicles/${spare.id}`, "DELETE", undefined, { cookie, "if-match": '"1"' })).status).toBe(204);
    expect((await json<Vehicle[]>(await call("/vehicles", "GET", undefined, { cookie }))).map((v) => v.name)).toEqual(["Civic"]);
  });

  it("AC12, C-19: clearing account data also removes vehicles", async () => {
    const email = "clear-data@example.test";
    const cookie = await signup(email);
    const civic = await addVehicle(cookie);
    await addVehicle(cookie, "Scooter");
    await addBill(cookie, taxBill(civic.id));
    const cleared = await call("/me/data", "DELETE", undefined, { cookie });
    expect(cleared.status).toBe(204);
    const { rows } = await pool.query(
      "SELECT count(*)::int AS n FROM vehicles v JOIN accounts a ON a.id = v.account_id WHERE a.email = $1",
      [email],
    );
    expect(rows[0].n).toBe(0);
  });

  it("AC09: a scanned receipt becomes a vehicle bill only when confirmed, with the chosen vehicle", async () => {
    const email = "scan-vehicle@example.test";
    const cookie = await signup(email);
    const civic = await addVehicle(cookie, "Civic");
    const jazz = await addVehicle(cookie, "Jazz");
    await call("/receipt-ocr/consent", "POST", { accepted: true }, { cookie });
    const card = async (service: string) => {
      const png = buildSyntheticDocumentBytes("png", ["Payment Receipt", `Service: ${service}`, "Billing Cycle: Yearly", "Total: THB 645.21", "Paid Date: 2027-01-05"].join("\n"));
      const upload = await json<{ id: string }>(await call("/documents", "POST", { filename: "prb.png", contentBase64: png.bytes.toString("base64"), runOcr: true }, { cookie }), 201);
      await app.get(ReceiptOcrService).drain();
      await app.get(DiscoveryService).drain();
      const doc = await json<{ candidateId: string }>(await call(`/documents/${upload.id}`, "GET", undefined, { cookie }));
      return doc.candidateId;
    };
    const first = await card("Compulsory Insurance");
    expect(await countBills(email)).toBe(0);
    const fields = { name: "Compulsory Insurance", amountInMinorUnits: 64521, currency: "THB", cycle: "annual", renewalDate: "2028-01-05", billingAccount: null };

    const crafted = await call(`/review/candidates/${first}/confirm`, "POST", { fields: { ...fields, vehicleId: "00000000-0000-4000-8000-000000000000", vehicleRenewalType: "compulsory_insurance" } }, { cookie });
    expect(crafted.status).toBe(422);
    expect(await countBills(email)).toBe(0);

    const confirmed = await json<{ subscriptionId: string }>(await call(`/review/candidates/${first}/confirm`, "POST", {
      fields: { ...fields, vehicleId: civic.id, vehicleRenewalType: "compulsory_insurance" },
    }, { cookie }));
    const bill = await json<Bill>(await call(`/subscriptions/${confirmed.subscriptionId}`, "GET", undefined, { cookie }));
    expect(bill).toMatchObject({ vehicleId: civic.id, vehicleRenewalType: "compulsory_insurance", category: "vehicle" });

    // The same name on another vehicle is a separate bill, not a duplicate; on the same vehicle it is.
    const dupes = async (vehicleId?: string) =>
      (await json<{ subscriptions: unknown[] }>(await call("/review/duplicates", "POST", {
        name: "Compulsory Insurance", currency: "THB", ...(vehicleId ? { vehicleId } : {}),
      }, { cookie }))).subscriptions.length;
    expect(await dupes(jazz.id)).toBe(0);
    expect(await dupes(civic.id)).toBe(1);
    expect(await dupes()).toBe(1);
    expect(await countBills(email)).toBe(1);
  });

  it("AC09: confirming without a vehicle keeps today's behaviour", async () => {
    const cookie = await signup("scan-plain@example.test");
    await call("/receipt-ocr/consent", "POST", { accepted: true }, { cookie });
    const png = buildSyntheticDocumentBytes("png", ["Payment Receipt", "Service: NoteCloud", "Billing Cycle: Monthly", "Total: THB 99.00", "Paid Date: 2027-01-02"].join("\n"));
    const upload = await json<{ id: string }>(await call("/documents", "POST", { filename: "nc.png", contentBase64: png.bytes.toString("base64"), runOcr: true }, { cookie }), 201);
    await app.get(ReceiptOcrService).drain();
    await app.get(DiscoveryService).drain();
    const doc = await json<{ candidateId: string }>(await call(`/documents/${upload.id}`, "GET", undefined, { cookie }));
    const confirmed = await json<{ subscriptionId: string }>(await call(`/review/candidates/${doc.candidateId}/confirm`, "POST", {
      fields: { name: "NoteCloud", amountInMinorUnits: 9900, currency: "THB", cycle: "monthly", renewalDate: "2027-02-02", billingAccount: null },
    }, { cookie }));
    const bill = await json<Bill>(await call(`/subscriptions/${confirmed.subscriptionId}`, "GET", undefined, { cookie }));
    expect(bill).toMatchObject({ vehicleId: null, vehicleRenewalType: null, category: "subscription" });
  });

  it("AC09: linking a receipt to an existing bill can also set its vehicle", async () => {
    const cookie = await signup("link-vehicle@example.test");
    const civic = await addVehicle(cookie);
    const existing = await addBill(cookie, taxBill(null, { name: "Vehicle tax", category: "other" }));
    await call("/receipt-ocr/consent", "POST", { accepted: true }, { cookie });
    const png = buildSyntheticDocumentBytes("png", ["Payment Receipt", "Service: Vehicle tax", "Total: THB 1155.00", "Paid Date: 2027-01-05"].join("\n"));
    const upload = await json<{ id: string }>(await call("/documents", "POST", { filename: "tax.png", contentBase64: png.bytes.toString("base64"), runOcr: true }, { cookie }), 201);
    await app.get(ReceiptOcrService).drain();
    await app.get(DiscoveryService).drain();
    const doc = await json<{ candidateId: string }>(await call(`/documents/${upload.id}`, "GET", undefined, { cookie }));
    const linked = await call(`/review/candidates/${doc.candidateId}/link`, "POST", { subscriptionId: existing.id, vehicleId: civic.id, vehicleRenewalType: "annual_tax" }, { cookie });
    expect(linked.status).toBe(200);
    const bill = await json<Bill>(await call(`/subscriptions/${existing.id}`, "GET", undefined, { cookie }));
    expect(bill).toMatchObject({ vehicleId: civic.id, vehicleRenewalType: "annual_tax", version: existing.version + 1 });
  });

  it("M3: linking never leaves a vehicle bill without a type or moves it unasked", async () => {
    const cookie = await signup("link-move@example.test");
    const civic = await addVehicle(cookie, "Civic");
    const jazz = await addVehicle(cookie, "Jazz");
    const plain = await addBill(cookie, taxBill(null, { name: "Vehicle tax", category: "other" }));
    const onJazz = await addBill(cookie, taxBill(jazz.id, { name: "Jazz tax" }));
    await call("/receipt-ocr/consent", "POST", { accepted: true }, { cookie });
    const png = buildSyntheticDocumentBytes("png", ["Payment Receipt", "Service: Vehicle tax", "Total: THB 1155.00", "Paid Date: 2027-01-05"].join("\n"));
    const upload = await json<{ id: string }>(await call("/documents", "POST", { filename: "tax.png", contentBase64: png.bytes.toString("base64"), runOcr: true }, { cookie }), 201);
    await app.get(ReceiptOcrService).drain();
    await app.get(DiscoveryService).drain();
    const doc = await json<{ candidateId: string }>(await call(`/documents/${upload.id}`, "GET", undefined, { cookie }));
    const link = (body: object) => call(`/review/candidates/${doc.candidateId}/link`, "POST", body, { cookie });

    expect((await link({ subscriptionId: plain.id, vehicleId: civic.id })).status).toBe(400);
    expect((await link({ subscriptionId: plain.id, vehicleId: civic.id, vehicleRenewalType: "fuel" })).status).toBe(400);
    expect((await link({ subscriptionId: plain.id, vehicleRenewalType: "annual_tax" })).status).toBe(400);
    const asked = await link({ subscriptionId: onJazz.id, vehicleId: civic.id, vehicleRenewalType: "annual_tax" });
    expect(asked.status).toBe(409);
    expect(await asked.json()).toMatchObject({ error: "bill_would_move", currentPlace: "Jazz" });
    expect((await bills(cookie)).map((b) => [b.name, b.vehicleId, b.version]).sort()).toEqual(
      [["Jazz tax", jazz.id, 1], ["Vehicle tax", null, 1]],
    );

    // Choosing to keep it where it is links the evidence and leaves the bill's place alone.
    expect((await link({ subscriptionId: onJazz.id })).status).toBe(200);
    expect(await json<Bill>(await call(`/subscriptions/${onJazz.id}`, "GET", undefined, { cookie }))).toMatchObject({ vehicleId: jazz.id });
  });

  /** Resolves once this many database sessions are waiting for a lock. */
  async function lockWaiters(count: number) {
    for (let attempt = 0; attempt < 200; attempt++) {
      const { rows } = await pool.query(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
      );
      if (rows[0].n >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Expected ${count} sessions waiting for a lock`);
  }

  it.each(["keep", "cancel"])("M1: archiving (%s) while a bill of the vehicle is being saved does not deadlock", async (activeBills) => {
    const cookie = await signup(`deadlock-${activeBills}@example.test`);
    const civic = await addVehicle(cookie);
    const bill = await addBill(cookie, taxBill(civic.id));
    const gate = await pool.connect();
    try {
      // Holds the save after it has locked its bill and before it asks for the vehicle.
      await gate.query("BEGIN");
      await gate.query("LOCK TABLE reminder_offsets IN ACCESS EXCLUSIVE MODE");
      const save = call(`/subscriptions/${bill.id}`, "PATCH", { amountInMinorUnits: 120000 }, { cookie, "if-match": '"1"' });
      await lockWaiters(1);
      const archive = call(`/vehicles/${civic.id}/archive`, "POST", { activeBills, billIds: [bill.id] }, { cookie, "if-match": '"1"' });
      await lockWaiters(2);
      await gate.query("COMMIT");
      expect([(await save).status, (await archive).status]).toEqual([200, 200]);
    } finally {
      await gate.query("ROLLBACK");
      gate.release();
    }
  });
});
