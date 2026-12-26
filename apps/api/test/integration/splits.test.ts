import { fileURLToPath } from "node:url";
import type { INestApplication } from "@nestjs/common";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { runner } from "node-pg-migrate";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PromptPayView, ShareQr, SplitView } from "../../../../lib/splits-api";
import { createApi } from "../../src/api";
import type { EmailMessage } from "../../src/mail";
import { processDueReminders } from "../../src/reminders";
import { runSplitPass } from "../../src/splits/split-core";

// Splitting a bill with friends. All people, services and numbers are synthetic.
let db: StartedPostgreSqlContainer;
let pool: Pool;
let app: INestApplication;
let base: string;
let databaseUrl: string;
let now = new Date();
const origin = "https://whatsubb.example.test";
const codeInbox = new Map<string, string>();
const KEY = Buffer.alloc(32, 5).toString("base64");
const PHONE = "0891234567";
const migrations = {
  dir: fileURLToPath(new URL("../../db/migrations/", import.meta.url)),
  migrationsTable: "pgmigrations",
  singleTransaction: true,
  checkOrder: true,
  log: () => {},
};

type Bill = { id: string; version: number; amountInMinorUnits: number; nextBillingDate: string };

/** 10:00 in Bangkok on a day. */
const at = (day: string, time = "10:00") => new Date(`${day}T${time}:00+07:00`);

function call(path: string, method = "GET", body?: object, headers: Record<string, string> = {}, root = base) {
  return fetch(root + path, {
    method,
    headers: { origin, "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function json<T>(res: Response, status = 200): Promise<T> {
  if (res.status !== status) throw new Error(`Expected ${status}, got ${res.status}: ${await res.text()}`);
  return (await res.json()) as T;
}

const failure = async (res: Response) => ({ status: res.status, error: ((await res.json()) as { error?: string }).error });

let people = 0;
async function signup(): Promise<string> {
  const email = `split-${++people}@example.test`;
  const res = await call("/auth/signup", "POST", { name: "Tester", email, password: "split-password-1", consent: true });
  expect(res.status).toBe(202);
  const verify = await call("/auth/verify-email", "POST", { email, code: codeInbox.get(email) }, {
    cookie: res.headers.get("set-cookie")!.split(";")[0],
  });
  expect(verify.status).toBe(204);
  // Tests move the clock by months; the session should not be what ends them.
  await pool.query("UPDATE sessions SET expires_at = '2030-01-01'");
  return verify.headers.get("set-cookie")!.split(";")[0];
}

const addBill = async (cookie: string, extra: object = {}) =>
  json<Bill>(await call("/subscriptions", "POST", {
    name: "StreamBox", amountInMinorUnits: 41900, currency: "THB", cycle: "monthly",
    nextBillingDate: "2027-01-15", nextBillingDateSource: "user-confirmed", ...extra,
  }, { cookie }), 201);
const getBill = async (cookie: string, id: string) => json<Bill>(await call(`/subscriptions/${id}`, "GET", undefined, { cookie }));
const editBill = async (cookie: string, id: string, body: object) => {
  const { version } = await getBill(cookie, id);
  return json<Bill>(await call(`/subscriptions/${id}`, "PATCH", body, { cookie, "if-match": `"${version}"` }));
};
const payBill = async (cookie: string, id: string, amountInMinorUnits = 41900) => {
  const bill = await getBill(cookie, id);
  return call(`/subscriptions/${id}/payments`, "POST", { paidOn: "2027-01-10", amountInMinorUnits, dueDate: bill.nextBillingDate }, {
    cookie, "if-match": `"${bill.version}"`, "idempotency-key": `pay-${id}-${bill.version}`,
  });
};
const friends = (...names: string[]) => names.map((name) => ({ name }));
const THREE = friends("Nok", "Ploy", "Ton");
const split = async (cookie: string, id: string) => json<SplitView>(await call(`/subscriptions/${id}/split`, "GET", undefined, { cookie }));
const putSplit = (cookie: string, id: string, body: object, version?: number | null) =>
  call(`/subscriptions/${id}/split`, "PUT", body, { cookie, ...(version ? { "if-match": `"${version}"` } : {}) });
const newSplit = async (cookie: string, id: string, body: object = { members: THREE }) =>
  json<SplitView>(await putSplit(cookie, id, body));
const setStatus = (cookie: string, id: string, shareId: string, status: string) =>
  call(`/subscriptions/${id}/split/shares/${shareId}/status`, "POST", { status }, { cookie });
const getQr = (cookie: string, id: string, shareId: string, root = base) =>
  call(`/subscriptions/${id}/split/shares/${shareId}/qr`, "GET", undefined, { cookie }, root);
const updateCurrent = (cookie: string, id: string, view: SplitView) =>
  call(`/subscriptions/${id}/split/collections/${view.collections[0].id}/update`, "POST", {}, { cookie });
const setThb = (cookie: string, id: string, collectionId: string, amountInMinorUnits: number) =>
  call(`/subscriptions/${id}/split/collections/${collectionId}/thb`, "PUT", { amountInMinorUnits }, { cookie });
const savePromptPay = (cookie: string, body: object = { kind: "phone", id: PHONE, displayName: "Mint" }) =>
  call("/promptpay", "PUT", body, { cookie });

const amounts = (view: SplitView, period = 0) => view.collections[period].shares.map((share) => share.amountInMinorUnits);
const dates = (view: SplitView) => view.collections.map((collection) => collection.dueDate);
const accountOf = async (billId: string) =>
  (await pool.query<{ account_id: string }>("SELECT account_id FROM subscriptions WHERE id = $1", [billId])).rows[0].account_id;
const notes = async (cookie: string) =>
  json<{ kind: string; title: string; body: string }[]>(await call("/notifications", "GET", undefined, { cookie }));

async function startApi(promptPayEncryptionKey?: string) {
  const api = await createApi({
    pool,
    origin,
    now: () => new Date(now.getTime()),
    sendCode: async (email, code) => {
      codeInbox.set(email, code);
    },
    promptPayEncryptionKey,
  });
  await api.listen(0, "127.0.0.1");
  return api;
}

describe("splitting a bill with friends", () => {
  beforeAll(async () => {
    db = await new PostgreSqlContainer("postgres:16-alpine").start();
    databaseUrl = db.getConnectionUri();
    await runner({ ...migrations, databaseUrl, direction: "up" });
    pool = new Pool({ connectionString: databaseUrl });
    app = await startApi(KEY);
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
    now = at("2027-01-12");
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("plan 1, 9: creates the period 3 days before the charge, with equal shares", async () => {
    now = at("2027-01-11");
    const cookie = await signup();
    const bill = await addBill(cookie);
    expect(await split(cookie, bill.id)).toMatchObject({ version: null, active: false, settings: null, collections: [], amountToSplit: 41900 });
    const before = await newSplit(cookie, bill.id);
    expect(before).toMatchObject({ version: 1, active: true, collections: [], next: { dueDate: "2027-01-15", createsOn: "2027-01-12" } });
    expect(before.settings).toMatchObject({ mode: "equal", leadDays: 3, ownerAmountInMinorUnits: null });

    now = at("2027-01-12", "00:01");
    const view = await split(cookie, bill.id);
    expect(dates(view)).toEqual(["2027-01-15"]);
    expect(view.collections[0]).toMatchObject({ amountInMinorUnits: 41900, ownerAmountInMinorUnits: 10475, currency: "THB" });
    expect(view.collections[0].shares.map((s) => [s.name, s.amountInMinorUnits, s.status])).toEqual([
      ["Nok", 10475, "unpaid"], ["Ploy", 10475, "unpaid"], ["Ton", 10475, "unpaid"],
    ]);
    expect(view.next).toEqual({ dueDate: "2027-02-15", createsOn: "2027-02-12" });
  });

  it("plan 3: refuses custom amounts that do not equal the bill", async () => {
    const cookie = await signup();
    const bill = await addBill(cookie);
    const custom = (owner: number, ...rest: number[]) => ({
      mode: "custom", ownerAmountInMinorUnits: owner,
      members: rest.map((amountInMinorUnits, i) => ({ name: `Friend ${i + 1}`, amountInMinorUnits })),
    });
    expect(await failure(await putSplit(cookie, bill.id, custom(10000, 20000, 10000)))).toEqual({ status: 409, error: "split_amounts_mismatch" });
    expect(await split(cookie, bill.id)).toMatchObject({ version: null, collections: [] });
    expect(await failure(await putSplit(cookie, bill.id, custom(1.5, 20000, 10000)))).toEqual({ status: 400, error: "split_amount_invalid" });
    const saved = await newSplit(cookie, bill.id, custom(0, 20000, 21900));
    expect(saved.collections[0].ownerAmountInMinorUnits).toBe(0);
    expect(amounts(saved)).toEqual([20000, 21900]);
  });

  it("plan 8: running the job twice, or at the same moment, creates one period", async () => {
    now = at("2027-01-10");
    const cookie = await signup();
    const bill = await addBill(cookie);
    await newSplit(cookie, bill.id);
    now = at("2027-01-13");
    const account = await accountOf(bill.id);
    const passes = await Promise.all([1, 2, 3, 4].map(() => runSplitPass(pool, now, account)));
    expect(passes.reduce((sum, pass) => sum + pass.created, 0)).toBe(1);
    expect(passes.every((pass) => pass.failed === 0)).toBe(true);
    expect(await runSplitPass(pool, now, account)).toEqual({ created: 0, moved: 0, overdue: 0, failed: 0 });
    const view = await split(cookie, bill.id);
    expect(dates(view)).toEqual(["2027-01-15"]);
    expect(view.collections[0].shares).toHaveLength(3);
    expect((await notes(cookie)).filter((n) => n.kind === "split_ready")).toHaveLength(1);
  });

  it("plan 10: a new price leaves this period alone and applies to the next", async () => {
    const cookie = await signup();
    const bill = await addBill(cookie);
    await newSplit(cookie, bill.id);
    await editBill(cookie, bill.id, { amountInMinorUnits: 44900 });
    const same = await split(cookie, bill.id);
    expect(same.collections[0].amountInMinorUnits).toBe(41900);
    expect(amounts(same)).toEqual([10475, 10475, 10475]);
    expect(same.canUpdateCurrent).toBe(true);

    now = at("2027-02-12");
    const next = await split(cookie, bill.id);
    expect(dates(next)).toEqual(["2027-02-15", "2027-01-15"]);
    expect(amounts(next)).toEqual([11225, 11225, 11225]);
    expect(amounts(next, 1)).toEqual([10475, 10475, 10475]);
  });

  it("plan 10: the owner can apply a change to the current period, and paid shares keep their amount", async () => {
    const cookie = await signup();
    const bill = await addBill(cookie);
    const view = await newSplit(cookie, bill.id);
    await setStatus(cookie, bill.id, view.collections[0].shares[0].id, "paid");
    await editBill(cookie, bill.id, { amountInMinorUnits: 44900 });
    const updated = await json<SplitView>(await updateCurrent(cookie, bill.id, view));
    expect(amounts(updated)).toEqual([10475, 11225, 11225]);
    expect(updated.collections[0]).toMatchObject({ amountInMinorUnits: 44900, ownerAmountInMinorUnits: 44900 - 10475 - 11225 * 2 });
    expect(updated.canUpdateCurrent).toBe(false);

    // Friends who already paid more than the new price: nothing is changed or guessed.
    for (const share of updated.collections[0].shares) await setStatus(cookie, bill.id, share.id, "paid");
    await editBill(cookie, bill.id, { amountInMinorUnits: 20000 });
    expect(await failure(await updateCurrent(cookie, bill.id, updated))).toEqual({ status: 409, error: "split_paid_exceeds" });
    expect((await split(cookie, bill.id)).collections[0].amountInMinorUnits).toBe(44900);
  });

  it("uses the amount recorded for the charge once the bill is marked paid", async () => {
    const cookie = await signup();
    const bill = await addBill(cookie);
    const view = await newSplit(cookie, bill.id);
    await json(await payBill(cookie, bill.id, 42000), 201);
    const after = await split(cookie, bill.id);
    expect(dates(after)).toEqual(["2027-01-15"]);
    expect(after.canUpdateCurrent).toBe(true);
    expect(amounts(await json<SplitView>(await updateCurrent(cookie, bill.id, view)))).toEqual([10500, 10500, 10500]);
  });

  it("a custom split stops when the price no longer matches, and continues once it is fixed", async () => {
    const cookie = await signup();
    const bill = await addBill(cookie);
    const body = { mode: "custom", ownerAmountInMinorUnits: 11900, members: [{ name: "Nok", amountInMinorUnits: 30000 }] };
    const view = await newSplit(cookie, bill.id, body);
    await editBill(cookie, bill.id, { amountInMinorUnits: 44900 });
    now = at("2027-02-12");
    const waiting = await split(cookie, bill.id);
    expect(dates(waiting)).toEqual(["2027-01-15"]);
    expect(waiting).toMatchObject({ amountsNeedReview: true, amountToSplit: 44900, canUpdateCurrent: false });
    expect((await notes(cookie)).filter((n) => n.kind === "split_amounts")).toHaveLength(1);
    const fixed = await json<SplitView>(await putSplit(cookie, bill.id, {
      ...body, ownerAmountInMinorUnits: 14900, members: [{ ...body.members[0], id: view.settings!.members[0].id }],
    }, waiting.version));
    expect(dates(fixed)).toEqual(["2027-02-15", "2027-01-15"]);
    expect(fixed.amountsNeedReview).toBe(false);
  });

  it("plan 7, 11: tracks paid and unpaid, and keeps an unpaid share separate next period", async () => {
    const cookie = await signup();
    const bill = await addBill(cookie);
    const view = await newSplit(cookie, bill.id);
    const [nok, ploy, ton] = view.collections[0].shares;
    const statuses = (v: SplitView, period = 0) => v.collections[period].shares.map((s) => s.status);
    expect(statuses(await json<SplitView>(await setStatus(cookie, bill.id, nok.id, "paid")))).toEqual(["paid", "unpaid", "unpaid"]);
    expect(statuses(await json<SplitView>(await setStatus(cookie, bill.id, nok.id, "paid")))).toEqual(["paid", "unpaid", "unpaid"]);
    expect(statuses(await json<SplitView>(await setStatus(cookie, bill.id, nok.id, "unpaid")))).toEqual(["unpaid", "unpaid", "unpaid"]);
    await setStatus(cookie, bill.id, nok.id, "paid");
    await setStatus(cookie, bill.id, ploy.id, "skipped");
    expect(await failure(await setStatus(cookie, bill.id, nok.id, "confirmed"))).toEqual({ status: 400, error: "share_status_invalid" });

    now = at("2027-02-12");
    const next = await split(cookie, bill.id);
    expect(amounts(next)).toEqual([10475, 10475, 10475]);
    expect(statuses(next, 1)).toEqual(["paid", "skipped", "unpaid"]);
    expect(next.collections[1].shares[2]).toMatchObject({ id: ton.id, amountInMinorUnits: 10475 });
  });

  it("plan 12: the bill, its payments and the forecast inputs stay at the full amount", async () => {
    const cookie = await signup();
    const bill = await addBill(cookie);
    const before = await getBill(cookie, bill.id);
    const view = await newSplit(cookie, bill.id);
    for (const share of view.collections[0].shares) await setStatus(cookie, bill.id, share.id, "paid");
    expect(await getBill(cookie, bill.id)).toEqual(before);
    expect(await json(await call(`/subscriptions/${bill.id}/payments`, "GET", undefined, { cookie }))).toEqual([]);
    await json(await payBill(cookie, bill.id), 201);
    expect(await json(await call(`/subscriptions/${bill.id}/payments`, "GET", undefined, { cookie }))).toMatchObject([{ amountInMinorUnits: 41900 }]);
  });

  it("plan 13: another account cannot read or change anything", async () => {
    const owner = await signup();
    const other = await signup();
    const bill = await addBill(owner);
    const otherBill = await addBill(other);
    const view = await newSplit(owner, bill.id);
    await json(await savePromptPay(owner));
    await newSplit(other, otherBill.id, { members: friends("Someone") });
    const share = view.collections[0].shares[0].id;
    const collection = view.collections[0].id;

    for (const id of [bill.id, otherBill.id]) {
      expect((await getQr(other, id, share)).status).toBe(404);
      expect((await setStatus(other, id, share, "paid")).status).toBe(404);
      expect((await call(`/subscriptions/${id}/split/collections/${collection}/update`, "POST", {}, { cookie: other })).status).toBe(404);
      expect((await setThb(other, id, collection, 1000)).status).toBe(404);
    }
    expect((await call(`/subscriptions/${bill.id}/split`, "GET", undefined, { cookie: other })).status).toBe(404);
    expect((await putSplit(other, bill.id, { members: THREE }, 1)).status).toBe(404);
    expect((await call(`/subscriptions/${bill.id}/split/stop`, "POST", {}, { cookie: other, "if-match": '"1"' })).status).toBe(404);
    expect(await json<PromptPayView>(await call("/promptpay", "GET", undefined, { cookie: other }))).toEqual({ available: true, profile: null });
    expect((await call(`/subscriptions/${bill.id}/split`)).status).toBe(401);
    expect((await call("/promptpay")).status).toBe(401);
    // A friend's id from another account cannot be adopted into a split.
    const stolen = { members: [{ id: view.settings!.members[0].id, name: "Nok" }] };
    expect(await failure(await putSplit(other, otherBill.id, stolen, 1))).toEqual({ status: 409, error: "member_unavailable" });
    expect((await split(owner, bill.id)).collections).toEqual(view.collections);

    // The database refuses rows that cross accounts, whatever the API does.
    const [ownerId, otherId] = [await accountOf(bill.id), await accountOf(otherBill.id)];
    expect(ownerId).not.toBe(otherId);
    await expect(pool.query(
      "INSERT INTO bill_splits (account_id, subscription_id, starts_on) VALUES ($1,$2,'2027-01-15')", [otherId, bill.id],
    )).rejects.toMatchObject({ code: "23503" });
    await expect(pool.query(
      "INSERT INTO bill_collection_shares (account_id, collection_id, member_id, amount_in_minor_units) VALUES ($1,$2,$3,100)",
      [otherId, collection, (await split(other, otherBill.id)).settings!.members[0].id],
    )).rejects.toMatchObject({ code: "23503" });
  });

  it("plan 14: correcting the billing date moves the open period", async () => {
    const cookie = await signup();
    const bill = await addBill(cookie);
    const view = await newSplit(cookie, bill.id);
    await setStatus(cookie, bill.id, view.collections[0].shares[0].id, "paid");
    await editBill(cookie, bill.id, { nextBillingDate: "2027-01-20", nextBillingDateSource: "user-confirmed" });
    now = at("2027-01-18");
    const moved = await split(cookie, bill.id);
    expect(dates(moved)).toEqual(["2027-01-20"]);
    expect(moved.collections[0].id).toBe(view.collections[0].id);
    expect(moved.collections[0].shares[0].status).toBe("paid");
  });

  it("plan 15: never converts another currency; the owner types the baht amount", async () => {
    const cookie = await signup();
    const bill = await addBill(cookie, { name: "CloudBox", amountInMinorUnits: 2000, currency: "USD" });
    await json(await savePromptPay(cookie));
    const view = await newSplit(cookie, bill.id, { members: friends("Nok", "Ploy") });
    expect(view.collections[0]).toMatchObject({ currency: "USD", ownerAmountInMinorUnits: 668, thbAmountInMinorUnits: null });
    expect(amounts(view)).toEqual([666, 666]);
    const { id: collection, shares } = view.collections[0];
    expect(await failure(await getQr(cookie, bill.id, shares[0].id))).toEqual({ status: 409, error: "thb_amount_needed" });
    expect(await failure(await setThb(cookie, bill.id, collection, 0))).toEqual({ status: 400, error: "thb_amount_invalid" });

    const priced = await json<SplitView>(await setThb(cookie, bill.id, collection, 72000));
    expect(priced.collections[0]).toMatchObject({ amountInMinorUnits: 2000, thbAmountInMinorUnits: 72000, thbOwnerAmountInMinorUnits: 24000 });
    expect(priced.collections[0].shares.map((s) => s.thbAmountInMinorUnits)).toEqual([24000, 24000]);
    expect(await json<ShareQr>(await getQr(cookie, bill.id, shares[0].id))).toMatchObject({ amountInMinorUnits: 24000 });

    // A friend who paid keeps the amount they paid when the owner corrects the total.
    await setStatus(cookie, bill.id, shares[0].id, "paid");
    const corrected = await json<SplitView>(await setThb(cookie, bill.id, collection, 75000));
    expect(corrected.collections[0].shares.map((s) => s.thbAmountInMinorUnits)).toEqual([24000, 25000]);
    expect(corrected.collections[0].thbOwnerAmountInMinorUnits).toBe(26000);

    const baht = await addBill(cookie);
    const bahtView = await newSplit(cookie, baht.id);
    expect(await failure(await setThb(cookie, baht.id, bahtView.collections[0].id, 100))).toEqual({ status: 409, error: "thb_amount_not_needed" });
  });

  it("plan 4, 7: the QR has the friend's amount and the owner's number, and sharing it changes nothing", async () => {
    const cookie = await signup();
    const bill = await addBill(cookie);
    const view = await newSplit(cookie, bill.id);
    const [nok, ploy] = view.collections[0].shares;
    expect(await failure(await getQr(cookie, bill.id, nok.id))).toEqual({ status: 409, error: "promptpay_missing" });
    await json(await savePromptPay(cookie));
    const qr = await json<ShareQr>(await getQr(cookie, bill.id, nok.id));
    expect(qr).toEqual({
      payload: expect.stringMatching(/^00020101021229370016A000000677010111011300668912345675802TH53037645406104\.756304[0-9A-F]{4}$/),
      amountInMinorUnits: 10475, service: "StreamBox", cycle: "monthly", dueDate: "2027-01-15", displayName: "Mint", everyoneSame: true,
    });
    expect((await split(cookie, bill.id)).collections).toEqual(view.collections);

    await setStatus(cookie, bill.id, ploy.id, "paid");
    expect(await failure(await getQr(cookie, bill.id, ploy.id))).toEqual({ status: 409, error: "share_settled" });
    expect((await call("/promptpay", "DELETE", undefined, { cookie })).status).toBe(204);
    expect(await failure(await getQr(cookie, bill.id, nok.id))).toEqual({ status: 409, error: "promptpay_missing" });
    expect((await split(cookie, bill.id)).promptPay).toEqual({ available: true, profile: null });
  });

  it("plan 6: refuses a national ID number and stores nothing", async () => {
    const cookie = await signup();
    const bill = await addBill(cookie);
    for (const id of ["1234567890123", "1-2345-67890-12-3"]) {
      const res = await savePromptPay(cookie, { kind: "phone", id, displayName: "Mint" });
      expect(res.status).toBe(400);
      const text = await res.text();
      expect(text).toContain("national_id_not_accepted");
      expect(text).not.toContain(id);
    }
    expect(await failure(await savePromptPay(cookie, { kind: "phone", id: "12345", displayName: "Mint" }))).toEqual({ status: 400, error: "promptpay_invalid" });
    expect(await failure(await savePromptPay(cookie, { kind: "phone", id: PHONE, displayName: "1234567890123" }))).toEqual({ status: 400, error: "display_name_invalid" });
    const { rowCount } = await pool.query("SELECT 1 FROM promptpay_profiles WHERE account_id = $1", [await accountOf(bill.id)]);
    expect(rowCount).toBe(0);
  });

  it("plan 17: encrypts the number, ties it to the account, and keeps it out of logs, emails and notifications", async () => {
    const written: string[] = [];
    for (const method of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void written.push(args.map(String).join(" ")));
    }
    const cookie = await signup();
    const bill = await addBill(cookie);
    const profile = await json<PromptPayView>(await savePromptPay(cookie, { kind: "phone", id: "+66 89-123-4567", displayName: "Mint" }));
    expect(profile).toEqual({ available: true, profile: { kind: "phone", masked: "•••-•••-4567", displayName: "Mint" } });
    const account = await accountOf(bill.id);
    const { rows: [row] } = await pool.query("SELECT * FROM promptpay_profiles WHERE account_id = $1", [account]);
    expect(row.id_ciphertext).toMatch(/^v1\./);
    expect(JSON.stringify(row)).not.toContain("891234567");
    await expect(pool.query("UPDATE promptpay_profiles SET id_ciphertext = $2 WHERE account_id = $1", [account, PHONE])).rejects.toMatchObject({ code: "23514" });

    // Renaming keeps the number without asking for it again.
    await json(await savePromptPay(cookie, { displayName: "Mint T." }));
    const view = await newSplit(cookie, bill.id);
    expect(await json<ShareQr>(await getQr(cookie, bill.id, view.collections[0].shares[0].id))).toMatchObject({ displayName: "Mint T." });

    const sent: EmailMessage[] = [];
    now = at("2027-01-16", "09:00");
    await runSplitPass(pool, now, account);
    await processDueReminders(pool, async (message) => void sent.push(message), origin, now);
    expect(sent.length).toBeGreaterThan(0);
    const everything = JSON.stringify([written, sent, await notes(cookie), await split(cookie, bill.id)]);
    expect(everything).not.toContain("891234567");
    expect(JSON.stringify([written, sent, await notes(cookie)])).not.toMatch(/Nok|Ploy|Ton/);

    // Ciphertext copied to another account cannot be opened there.
    const other = await signup();
    const otherBill = await addBill(other);
    const otherView = await newSplit(other, otherBill.id);
    await pool.query(
      `INSERT INTO promptpay_profiles (account_id, kind, id_ciphertext, id_last4, display_name)
       SELECT $2, kind, id_ciphertext, id_last4, display_name FROM promptpay_profiles WHERE account_id = $1`,
      [account, await accountOf(otherBill.id)],
    );
    now = at("2027-01-12");
    expect(await failure(await getQr(other, otherBill.id, otherView.collections[0].shares[0].id))).toEqual({ status: 409, error: "promptpay_unreadable" });
  });

  it("plan 17: without an encryption key QR codes are off and the split still works", async () => {
    const cookie = await signup();
    const bill = await addBill(cookie);
    const view = await newSplit(cookie, bill.id);
    const api = await startApi();
    try {
      const root = (await api.getUrl()) + "/api/v1";
      expect(await json<PromptPayView>(await call("/promptpay", "GET", undefined, { cookie }, root))).toEqual({ available: false, profile: null });
      expect(await failure(await call("/promptpay", "PUT", { kind: "phone", id: PHONE, displayName: "Mint" }, { cookie }, root))).toEqual({ status: 503, error: "promptpay_off" });
      const share = view.collections[0].shares[0].id;
      expect(await failure(await getQr(cookie, bill.id, share, root))).toEqual({ status: 503, error: "promptpay_off" });
      const paid = await call(`/subscriptions/${bill.id}/split/shares/${share}/status`, "POST", { status: "paid" }, { cookie }, root);
      expect((await json<SplitView>(paid)).collections[0].shares[0].status).toBe("paid");
    } finally {
      await api.close();
    }
  });

  it("plan 16: removing a friend clears the name and keeps the past amounts", async () => {
    const cookie = await signup();
    const bill = await addBill(cookie);
    const view = await newSplit(cookie, bill.id);
    const [nok, ploy, ton] = view.settings!.members;
    await setStatus(cookie, bill.id, view.collections[0].shares[0].id, "paid");
    const after = await json<SplitView>(await putSplit(cookie, bill.id, { members: [ploy, ton].map(({ id, name }) => ({ id, name })) }, 1));
    expect(after.settings!.members.map((m) => m.name)).toEqual(["Ploy", "Ton"]);
    expect(after.collections[0].shares.map((s) => [s.name, s.amountInMinorUnits, s.status])).toContainEqual([null, 10475, "paid"]);
    expect(after.collections[0].amountInMinorUnits).toBe(41900);
    const { rows } = await pool.query("SELECT name, removed_at FROM bill_split_members WHERE id = $1", [nok.id]);
    expect(rows[0].name).toBeNull();
    expect(rows[0].removed_at).not.toBeNull();
    expect(await failure(await putSplit(cookie, bill.id, { members: [{ id: nok.id, name: "Nok" }] }, 2))).toEqual({ status: 409, error: "member_unavailable" });
  });

  it("asks for the current version and explains a stale one", async () => {
    const cookie = await signup();
    const bill = await addBill(cookie);
    await newSplit(cookie, bill.id);
    expect(await failure(await putSplit(cookie, bill.id, { members: THREE }))).toEqual({ status: 428, error: "split_changed" });
    expect(await failure(await putSplit(cookie, bill.id, { members: THREE }, 9))).toEqual({ status: 412, error: "split_changed" });
    expect(await failure(await putSplit(cookie, bill.id, { members: [] }, 1))).toEqual({ status: 400, error: "split_members_required" });
    expect(await failure(await putSplit(cookie, bill.id, { members: friends("0812345678") }, 1))).toEqual({ status: 400, error: "member_name_invalid" });
    expect(await failure(await putSplit(cookie, bill.id, { members: friends("Nok", "nok") }, 1))).toEqual({ status: 400, error: "member_name_taken" });
    expect(await failure(await putSplit(cookie, bill.id, { leadDays: 31, members: THREE }, 1))).toEqual({ status: 400, error: "split_lead_invalid" });
    expect((await putSplit(cookie, bill.id, { members: [{ name: "Nok", phone: "x" }] }, 1)).status).toBe(400);
    const weekly = await addBill(cookie, { cycle: "weekly" });
    expect(await failure(await putSplit(cookie, weekly.id, { leadDays: 7, members: THREE }))).toEqual({ status: 400, error: "split_lead_invalid" });
  });

  it("stopping keeps past periods and creates no more; starting again skips the gap", async () => {
    const cookie = await signup();
    const bill = await addBill(cookie);
    const view = await newSplit(cookie, bill.id);
    const stop = await call(`/subscriptions/${bill.id}/split/stop`, "POST", {}, { cookie, "if-match": '"1"' });
    expect(await json<SplitView>(stop)).toMatchObject({ active: false, version: 2, next: null });
    now = at("2027-04-13");
    expect(dates(await split(cookie, bill.id))).toEqual(["2027-01-15"]);
    expect((await setStatus(cookie, bill.id, view.collections[0].shares[0].id, "paid")).status).toBe(200);
    expect(await failure(await updateCurrent(cookie, bill.id, view))).toEqual({ status: 409, error: "split_stopped" });
    const members = view.settings!.members.map(({ id, name }) => ({ id, name }));
    expect(dates(await json<SplitView>(await putSplit(cookie, bill.id, { members }, 2)))).toEqual(["2027-04-15", "2027-01-15"]);
  });

  it("plan 18: emails the owner once, the day after the charge, only while a share is unpaid", async () => {
    const cookie = await signup();
    const [bill, settled, quiet] = [await addBill(cookie), await addBill(cookie, { name: "TuneBox" }), await addBill(cookie, { name: "GameBox" })];
    const account = await accountOf(bill.id);
    await newSplit(cookie, bill.id);
    const settledView = await newSplit(cookie, settled.id);
    await newSplit(cookie, quiet.id);
    for (const share of settledView.collections[0].shares) await setStatus(cookie, settled.id, share.id, "paid");
    await editBill(cookie, quiet.id, { remindersEnabled: false });
    const { rows: [{ email }] } = await pool.query("SELECT email FROM accounts WHERE id = $1", [account]);

    const sent: EmailMessage[] = [];
    const pass = async (time: Date) => {
      now = time;
      await runSplitPass(pool, now, account);
      await processDueReminders(pool, async (message) => void sent.push(message), origin, now);
    };
    const splitEmails = () => sent.filter((message) => message.to === email && message.subject.includes("unpaid"));
    await pass(at("2027-01-15", "23:00"));
    expect(splitEmails()).toHaveLength(0);
    await pass(at("2027-01-16", "09:00"));
    await pass(at("2027-01-16", "09:05"));
    expect(splitEmails()).toHaveLength(1);
    expect(splitEmails()[0].subject).toContain("3 shares are still unpaid for StreamBox");
    expect(splitEmails()[0].text).toContain("314.25");
    const unpaid = (await notes(cookie)).filter((n) => n.kind === "split_unpaid");
    expect(unpaid.map((n) => n.title).sort()).toEqual(["3 unpaid shares for GameBox", "3 unpaid shares for StreamBox"]);
  });

  it("suggests friends from other bills in the same space, and gives nobody access", async () => {
    const cookie = await signup();
    const space = await json<{ id: string }>(await call("/spaces", "POST", { name: "Flat" }, { cookie }), 201);
    const first = await addBill(cookie, { space: space.id });
    const second = await addBill(cookie, { name: "TuneBox", space: space.id });
    const elsewhere = await addBill(cookie, { name: "GameBox" });
    await newSplit(cookie, first.id, { members: friends("Nok", "Ploy") });
    expect((await split(cookie, second.id)).suggestions.sort()).toEqual(["Nok", "Ploy"]);
    expect((await split(cookie, elsewhere.id)).suggestions).toEqual([]);
    expect((await newSplit(cookie, second.id, { members: friends("nok") })).suggestions).toEqual(["Ploy"]);
  });

  it("explains why a bill cannot be split", async () => {
    const cookie = await signup();
    const undated = await addBill(cookie, { nextBillingDate: null, nextBillingDateSource: null });
    expect(await failure(await putSplit(cookie, undated.id, { members: THREE }))).toEqual({ status: 409, error: "split_bill_no_date" });
    expect((await split(cookie, undated.id)).amountToSplit).toBeNull();
    const tiny = await addBill(cookie, { amountInMinorUnits: 3 });
    expect(await failure(await putSplit(cookie, tiny.id, { members: THREE }))).toEqual({ status: 409, error: "split_too_small" });
  });

  it("deletes split data with the bill, and everything with the account's data", async () => {
    const cookie = await signup();
    const [bill, kept] = [await addBill(cookie), await addBill(cookie, { name: "TuneBox" })];
    const account = await accountOf(bill.id);
    await newSplit(cookie, bill.id);
    await newSplit(cookie, kept.id);
    await json(await savePromptPay(cookie));
    const count = async (table: string) =>
      (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE account_id = $1`, [account])).rows[0].n;
    // A friend with shares cannot be deleted alone, which would lose past amounts.
    await expect(pool.query("DELETE FROM bill_split_members WHERE account_id = $1", [account])).rejects.toMatchObject({ code: "23503" });
    expect((await call(`/subscriptions/${bill.id}`, "DELETE", undefined, { cookie, "if-match": `"${bill.version}"` })).status).toBe(204);
    expect([await count("bill_splits"), await count("bill_split_members"), await count("bill_collection_shares")]).toEqual([1, 3, 3]);
    const erased = await call("/me/data", "DELETE", undefined, { cookie });
    expect(erased.status).toBeLessThan(300);
    for (const table of ["bill_splits", "bill_split_members", "bill_collections", "bill_collection_shares", "promptpay_profiles"]) {
      expect([table, await count(table)]).toEqual([table, 0]);
    }
  });

  it("two devices that split the same bill at once make one split", async () => {
    const cookie = await signup();
    const bill = await addBill(cookie);
    const results = await Promise.all([putSplit(cookie, bill.id, { members: THREE }), putSplit(cookie, bill.id, { members: friends("Someone") })]);
    expect(results.map((res) => res.status).sort()).toEqual([200, 428]);
    expect((await split(cookie, bill.id)).collections).toHaveLength(1);
  });

  it("deleting the account removes friends, shares and the PromptPay number", async () => {
    const cookie = await signup();
    const bill = await addBill(cookie);
    const account = await accountOf(bill.id);
    await newSplit(cookie, bill.id);
    await json(await savePromptPay(cookie));
    await pool.query("DELETE FROM accounts WHERE id = $1", [account]);
    const { rows } = await pool.query(
      `SELECT (SELECT count(*) FROM bill_split_members WHERE account_id = $1)::int AS friends,
              (SELECT count(*) FROM bill_collection_shares WHERE account_id = $1)::int AS shares,
              (SELECT count(*) FROM promptpay_profiles WHERE account_id = $1)::int AS numbers`, [account],
    );
    expect(rows).toEqual([{ friends: 0, shares: 0, numbers: 0 }]);
  });

  it("plan 19: the migration can be undone without touching bills or payments", async () => {
    const cookie = await signup();
    const bill = await addBill(cookie);
    await newSplit(cookie, bill.id);
    await json(await payBill(cookie, bill.id), 201);
    now = at("2027-01-17");
    await runSplitPass(pool, now);
    const snapshot = async () => ({
      bills: (await pool.query("SELECT * FROM subscriptions ORDER BY id")).rows,
      payments: (await pool.query("SELECT * FROM payments ORDER BY id")).rows,
    });
    // Payment methods, account locale and Gmail recurring evidence came after bill splits; roll them back before comparing bill columns.
    await runner({ ...migrations, databaseUrl, direction: "down", count: 3 });
    const before = await snapshot();
    await runner({ ...migrations, databaseUrl, direction: "down", count: 1 });
    expect(await snapshot()).toEqual(before);
    expect((await pool.query("SELECT to_regclass('bill_splits') AS t")).rows[0].t).toBeNull();
    await runner({ ...migrations, databaseUrl, direction: "up", count: 1 });
    expect(await snapshot()).toEqual(before);
    await runner({ ...migrations, databaseUrl, direction: "up" });
    expect(await split(cookie, bill.id)).toMatchObject({ version: null, collections: [] });
  });
});
