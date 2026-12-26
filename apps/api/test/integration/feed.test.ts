import { fileURLToPath } from "node:url";
import type { INestApplication } from "@nestjs/common";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { runner } from "node-pg-migrate";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FeedItemDetail, FeedPage, FeedPreferences, ScenarioResponse } from "../../../../lib/feed-view";
import { createApi } from "../../src/api";
import { feedProvidersFromEnv, OpenRouterFeedExtractor, pageText, PublicPageFetcher, robotsAllow, type FeedProviders } from "../../src/feed/adapters";
import { FEED_DEFAULTS, feedConfigFromEnv } from "../../src/feed/config";
import { runFeedDiscovery } from "../../src/feed/discovery";
import { FixtureExtractor, FixtureFetcher, FIXTURE_REGISTRY } from "../../src/feed/fixtures";
import { decideClaim, listQueue } from "../../src/feed/review";
import { FIXTURE_SERVICES } from "../../../../lib/feed-catalog";

// Rows 25–36 of the approved plan against real PostgreSQL. Services and people are fictional.
let db: StartedPostgreSqlContainer;
let pool: Pool;
let app: INestApplication;
let base: string;
const origin = "https://whatsubb.example.test";
const codeInbox = new Map<string, string>();
let now = new Date("2026-12-21T23:05:00Z");

function call(path: string, method = "GET", body?: object, headers: Record<string, string> = {}) {
  return fetch(base + path, {
    method, headers: { origin, "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
async function json<T>(res: Response, status = 200): Promise<T> {
  if (res.status !== status) throw new Error(`Expected ${status}, got ${res.status}: ${await res.text()}`);
  return (await res.json()) as T;
}
async function signup(email: string): Promise<string> {
  const res = await call("/auth/signup", "POST", { name: "Tester", email, password: "feed-password-1", consent: true });
  expect(res.status).toBe(202);
  const verify = await call("/auth/verify-email", "POST", { email, code: codeInbox.get(email) }, { cookie: res.headers.get("set-cookie")!.split(";")[0] });
  expect(verify.status).toBe(204);
  return verify.headers.get("set-cookie")!.split(";")[0];
}
type Bill = { id: string; name: string; version: number };
const addBill = async (cookie: string, extra: object = {}) => json<Bill>(await call("/subscriptions", "POST", {
  name: "Streambox", amountInMinorUnits: 45900, currency: "THB", cycle: "monthly", category: "subscription",
  nextBillingDate: "2027-01-05", nextBillingDateSource: "user-confirmed", ...extra,
}, { cookie }), 201);
const pay = async (cookie: string, bill: Bill, amountInMinorUnits: number, paidOn: string) =>
  json<{ payment: { id: string }; subscription: Bill }>(await call(`/subscriptions/${bill.id}/payments`, "POST", { paidOn, amountInMinorUnits }, { cookie }), 201);
const feed = async (cookie: string, query = "") => json<FeedPage>(await call(`/feed${query}`, "GET", undefined, { cookie }));
const detail = async (cookie: string, id: string) => json<FeedItemDetail>(await call(`/feed/items/${id}`, "GET", undefined, { cookie }));
const settings = async (cookie: string, body: object) =>
  (await json<{ preferences: FeedPreferences }>(await call("/feed/preferences", "PATCH", body, { cookie }))).preferences;
const config = { ...FEED_DEFAULTS };
const providers = (overrides: Partial<FeedProviders> = {}): FeedProviders => ({
  search: null, fetcher: new FixtureFetcher(() => now), extractor: new FixtureExtractor(() => now),
  registry: FIXTURE_REGISTRY, services: FIXTURE_SERVICES, isFixture: true, ...overrides,
});
const discover = (overrides: Partial<FeedProviders> = {}, extra: Partial<typeof config> = {}) =>
  runFeedDiscovery(pool, providers(overrides), { ...config, ...extra }, { now, wait: async () => {} });
const clearShared = () => pool.query("TRUNCATE feed_sources, feed_source_versions, feed_runs, feed_claims, feed_stories, feed_offers CASCADE");
const count = async (sql: string, values: unknown[] = []) => Number((await pool.query<{ n: string }>(sql, values)).rows[0].n);

describe("Feed", () => {
  beforeAll(async () => {
    db = await new PostgreSqlContainer("postgres:16-alpine").start();
    const databaseUrl = db.getConnectionUri();
    await runner({
      databaseUrl, dir: fileURLToPath(new URL("../../db/migrations/", import.meta.url)), migrationsTable: "pgmigrations",
      direction: "up", singleTransaction: true, checkOrder: true, log: () => {},
    });
    pool = new Pool({ connectionString: databaseUrl });
    app = await createApi({ pool, origin, now: () => new Date(now.getTime()), sendCode: async (email, code) => { codeInbox.set(email, code); } });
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
  beforeEach(async () => {
    now = new Date("2026-12-21T23:05:00Z");
    await clearShared();
  });

  describe("daily run", () => {
    it("row 29: a repeated and an overlapping run read each page once and keep one row per key", async () => {
      let calls = 0;
      const extractor = new FixtureExtractor(() => now);
      const counting = { modelId: "fixture", extract: (input: Parameters<typeof extractor.extract>[0]) => { calls += 1; return extractor.extract(input); } };
      const [first, second] = await Promise.all([discover({ extractor: counting }), discover({ extractor: counting })]);
      const again = await discover({ extractor: counting });
      expect(calls).toBe(6);
      expect(first.modelCalls + second.modelCalls).toBe(6);
      expect(again.services.every((s) => s.status === "skipped")).toBe(true);
      const { rows } = await pool.query(`SELECT run_date::text AS date, market, service_key AS service, status, attempts FROM feed_runs ORDER BY service_key`);
      expect(rows).toEqual([
        { date: "2026-12-22", market: "TH", service: "streambox", status: "succeeded", attempts: 1 },
        { date: "2026-12-22", market: "TH", service: "tunely", status: "succeeded", attempts: 1 },
      ]);
    });

    it("skips the model on the next day when a page has not changed, and confirms what it supports", async () => {
      await discover();
      now = new Date("2026-12-22T23:05:00Z");
      const next = await discover();
      expect(next.modelCalls).toBe(0);
      expect(next.services.every((s) => s.status === "succeeded")).toBe(true);
      expect(await count("SELECT count(*) AS n FROM feed_offers WHERE last_verified_at = $1", [now])).toBe(await count("SELECT count(*) AS n FROM feed_offers"));
    });

    it("row 30: a malformed answer is tried three times, publishes nothing and lets the other service run", async () => {
      let broken = 0;
      const good = new FixtureExtractor(() => now);
      const summary = await discover({
        extractor: { modelId: "broken", extract: async (input) => {
          if (input.serviceName !== "Tunely") return good.extract(input);
          broken += 1;
          return { items: [{ nonsense: true }], inputTokens: 1, outputTokens: 1 };
        } },
      });
      expect(broken).toBe(6); // two pages, three tries each
      expect(summary.services).toMatchObject([{ service: "streambox", status: "succeeded" }, { service: "tunely", status: "failed", published: 0 }]);
      expect(await count("SELECT count(*) AS n FROM feed_offers WHERE service_key = 'tunely'")).toBe(0);
      // The failed service can be tried again the same day, up to the limit.
      expect((await discover()).services).toMatchObject([{ status: "skipped" }, { service: "tunely", status: "succeeded" }]);
    });

    it("keeps to the daily limits", async () => {
      const summary = await discover({}, { maxModelCalls: 1, maxFetches: 3 });
      expect(summary.modelCalls).toBe(1);
      expect(summary.fetches).toBe(3);
    });

    it("stops calling a model that refuses the request, and logs why without page or provider text", async () => {
      let calls = 0;
      const logs: Record<string, unknown>[] = [];
      const refusing = new OpenRouterFeedExtractor("synthetic-key", "synthetic-model", async () => {
        calls += 1;
        return Response.json({ error: { code: 404, message: "No endpoints found for synthetic-key" } }, { status: 404 });
      });
      const summary = await runFeedDiscovery(pool, providers({ extractor: refusing }), config, { now, wait: async () => {}, logger: (record) => logs.push(record) });
      expect(calls).toBe(1);
      expect(summary.modelCalls).toBe(1);
      expect(summary.services.map((s) => s.status)).toEqual(["failed", "failed"]);
      expect(logs.filter((l) => l.event === "feed_model_failed")).toEqual([
        { event: "feed_model_failed", service: "streambox", reason: "http_error", status: 404, code: 404, detail: "No endpoints found" },
      ]);
      expect(JSON.stringify(logs)).not.toMatch(/synthetic-key|baht|https:/);
    });

    it("leaves every service its share of the model calls", async () => {
      const summary = await discover({ extractor: { modelId: "down", extract: async () => { throw new Error("secret page text"); } } }, { maxModelCalls: 6 });
      expect(summary.modelCalls).toBe(6);
      const { rows } = await pool.query("SELECT service_key AS service, model_calls AS calls FROM feed_runs ORDER BY service_key");
      expect(rows).toEqual([{ service: "streambox", calls: 3 }, { service: "tunely", calls: 3 }]);
    });

    it("row 32, 33: a price that is not on the page waits for a person, who can publish or reject it", async () => {
      const good = new FixtureExtractor(() => now);
      await discover({
        extractor: { modelId: "wrong", extract: async (input) => {
          const answer = await good.extract(input);
          return { ...answer, items: answer.items.map((item) => ({ ...(item as object), ...(input.url.endsWith("/plans") ? { ongoingAmount: "1" } : {}) })) };
        } },
      });
      expect(await count("SELECT count(*) AS n FROM feed_offers WHERE ongoing_minor = 100")).toBe(0);
      const queue = await listQueue(pool);
      expect(queue).toHaveLength(3);
      expect(queue[0].problems).toContain("value_not_in_quote:ongoingAmount");
      expect(await decideClaim(pool, queue[0].id, "reject", { now })).toBe(true);
      expect(await decideClaim(pool, queue[0].id, "approve", { now })).toBe(false);
      expect(await decideClaim(pool, queue[1].id, "approve", { now, retainExample: true })).toBe(true);
      expect(await count("SELECT count(*) AS n FROM feed_offers WHERE ongoing_minor = 100")).toBe(1);
      expect(await count("SELECT count(*) AS n FROM feed_source_versions WHERE retain_example")).toBe(1);
    });

    it("holds back a second source that disagrees, and turns a new official price into one story", async () => {
      await discover();
      const cheaper = new FixtureFetcher(() => now);
      const content = "Streambox plans in Thailand\nStandard: 499 baht per month. 4 screens, 4K, no ads. " + "All plans renew monthly. ".repeat(10);
      const item = { kind: "offer", offerType: "direct", headline: "Streambox Standard", summary: "Four screens in 4K.", plan: "Standard", seller: "Streambox", currency: "THB", period: "monthly", ongoingAmount: "499", newSubscribersOnly: null, studentOnly: false, evidence: [{ field: "ongoingAmount", quote: "Standard: 499 baht per month" }] };
      const changed = (url: string) => ({
        fetcher: { fetch: async (u: string) => (u === url ? { ok: true as const, finalUrl: u, content } : cheaper.fetch(u)) },
        extractor: { modelId: "t", extract: async () => ({ items: [item], inputTokens: 0, outputTokens: 0 }) },
      });
      now = new Date("2026-12-22T23:05:00Z");
      const conflict = await discover(changed("https://nimbus.example/streambox"));
      expect(conflict.services[0]).toMatchObject({ published: 0, queued: 1 });
      expect((await listQueue(pool))[0].problems).toEqual(["conflicting_sources"]);
      now = new Date("2026-12-23T23:05:00Z");
      await discover(changed("https://streambox.example/plans"));
      const { rows } = await pool.query("SELECT headline, what_changed, affected_plans FROM feed_stories WHERE kind = 'price_change'");
      expect(rows).toEqual([{ headline: "Streambox Standard is now listed at 499.00 THB", what_changed: "The listed price went from 459.00 THB to 499.00 THB.", affected_plans: ["Standard"] }]);
    });

    it("row 34: searches and prompts name the service only, never an account, a bill or an answer", async () => {
      const cookie = await signup("private.person@example.test");
      await addBill(cookie, { name: "Streambox for Grandma", amountInMinorUnits: 123400 });
      await settings(cookie, { internetProvider: "nimbus", internetPlan: "Secret plan" });
      const sent: string[] = [];
      const good = new FixtureExtractor(() => now);
      await discover({
        search: { search: async (query) => { sent.push(query); return [{ url: "https://news.example/streambox", title: "News" }]; } },
        extractor: { modelId: "t", extract: (input) => { sent.push(JSON.stringify(input)); return good.extract(input); } },
      });
      expect(sent.length).toBeGreaterThan(6);
      expect(sent.join("\n")).not.toMatch(/private|grandma|1234|secret|@example\.test/i);
      expect((await pool.query("SELECT kind, origin FROM feed_sources WHERE origin = 'search' AND service_key = 'streambox'")).rows).toEqual([{ kind: "news", origin: "search" }]);
    });
  });

  describe("for an account", () => {
    it("rows 1, 5–7, 27: an increase leads to a preview that writes nothing", async () => {
      await discover();
      const cookie = await signup("increase@example.test");
      const bill = await addBill(cookie, { nextBillingDate: "2026-11-05", amountInMinorUnits: 41900 });
      await pay(cookie, bill, 41900, "2026-11-05");
      const { payment, subscription } = await pay(cookie, bill, 45900, "2026-12-05");
      await json(await call(`/subscriptions/${bill.id}`, "PATCH", { amountInMinorUnits: 45900 }, { cookie, "if-match": `"${subscription.version}"` }));

      const mine = await feed(cookie);
      expect(mine.items[0]).toMatchObject({ id: `increase-${payment.id}`, type: "bill_increase", headline: "Your Streambox bill increased" });
      const increase = await detail(cookie, `increase-${payment.id}`);
      expect(increase.increase).toMatchObject({ oldMinor: 41900, newMinor: 45900, deltaMinor: 4000, announcement: null });
      expect(increase.impact).toBe("This compares your own records. It does not show why the amount changed.");

      const snapshot = async () => (await pool.query(
        `SELECT (SELECT json_agg(s ORDER BY id) FROM subscriptions s WHERE account_id = a.id) AS bills,
                (SELECT json_agg(p ORDER BY id) FROM payments p WHERE account_id = a.id) AS payments,
                (SELECT json_agg(r ORDER BY id) FROM reminder_jobs r WHERE account_id = a.id) AS reminders
         FROM accounts a WHERE email = 'increase@example.test'`)).rows[0];
      const before = await snapshot();
      expect(before.reminders?.length ?? 0).toBeGreaterThan(0);
      const preview = await json<ScenarioResponse>(await call("/feed/scenarios/preview", "POST", { subscriptionId: bill.id, target: { amountInMinorUnits: 39900, period: "monthly" } }, { cookie }));
      expect(preview.keep.next12Months?.amountInMinorUnits).toBe(550800);
      expect(preview.switch).toMatchObject({ savings12Months: 72000, savingsFrom: "2027-01-05" });
      expect(preview.switch?.next12Months?.amountInMinorUnits).toBe(478800);
      expect(preview.stop.savings12Months).toBe(550800);
      expect(await snapshot()).toEqual(before);

      // Undoing the last payment removes the comparison.
      await json(await call(`/subscriptions/${bill.id}/payments/undo`, "POST", undefined, { cookie }));
      expect((await feed(cookie)).items.some((i) => i.type === "bill_increase")).toBe(false);
    });

    it("rows 10, 16, 23: a bundle asks for the provider first, then saves 69 a month", async () => {
      await discover();
      const cookie = await signup("bundle@example.test");
      const bill = await addBill(cookie, { amountInMinorUnits: 16900 });
      const card = (page: FeedPage) => page.items.find((i) => i.headline === "Nimbus Home 500 with Streambox Lite");
      const asked = card(await feed(cookie))!;
      expect(asked).toMatchObject({ match: "check", question: "internet_provider" });
      expect((await feed(cookie)).estimatedSavings).toBeNull();
      expect((await detail(cookie, asked.id)).comparison).toMatchObject({ monthlyDifference: null, difference12Months: null });

      await settings(cookie, { internetProvider: "nimbus" });
      expect(card(await feed(cookie))).toMatchObject({ question: "internet_plan" });
      await settings(cookie, { internetPlan: "Home 500" });
      expect(card(await feed(cookie))).toMatchObject({ match: "eligible", question: "internet_price" });
      await settings(cookie, { internetMonthlyMinor: 69900 });
      expect((await call(`/feed/plans/${bill.id}`, "PUT", { planName: "Lite" }, { cookie })).status).toBe(204);
      const answered = await detail(cookie, asked.id);
      expect(answered).toMatchObject({ match: "eligible", questions: [], impact: "Estimated ฿69.00 less a month before any extra fees." });
      expect(answered.comparison).toMatchObject({ currentMonthly: 86800, monthlyEquivalent: 79900, monthlyDifference: 6900, difference12Months: 82800, missing: ["upfront_fees"] });
      expect((await feed(cookie)).estimatedSavings).toEqual({ currency: "THB", next12Months: 82800, itemIds: [asked.id] });

      // Another provider clears the old plan and price and takes the bundle out of For You.
      expect(await settings(cookie, { internetProvider: "trueonline" })).toMatchObject({ internetPlan: null, internetMonthlyMinor: null });
      expect(card(await feed(cookie))).toBeUndefined();
      expect(card(await feed(cookie, "?tab=explore"))).toMatchObject({ match: null, conditions: ["Nimbus Fibre customers (Home 500)", "12-month contract"] });
    });

    it("shows a possible overlap until the plan is confirmed", async () => {
      await discover();
      const cookie = await signup("overlap@example.test");
      await addBill(cookie, { amountInMinorUnits: 16900 });
      await settings(cookie, { internetProvider: "larkline" });
      const overlap = (page: FeedPage) => page.items.find((i) => i.type === "included_benefit");
      expect(overlap(await feed(cookie))).toMatchObject({ match: "possible_overlap", question: "internet_plan" });
      expect((await feed(cookie)).estimatedSavings).toBeNull();
      await settings(cookie, { internetPlan: "Home 1000" });
      expect(overlap(await feed(cookie))).toMatchObject({ match: "eligible", question: null });
      expect((await feed(cookie)).estimatedSavings?.next12Months).toBe(202800);
      await settings(cookie, { internetPlan: "Home 300" });
      expect(overlap(await feed(cookie))).toBeUndefined();
    });

    it("rows 15, 22, 24: a member never sees the first-time offer, and fewer screens is news, not a price", async () => {
      await discover();
      const cookie = await signup("member@example.test");
      await addBill(cookie, { name: "Tunely Premium", amountInMinorUnits: 14900 });
      const stream = await addBill(cookie);
      const intro = (await feed(cookie, "?tab=explore&limit=50")).items.find((i) => i.conditions.includes("New members only"))!;
      expect(intro).toBeDefined();
      expect((await feed(cookie, "?limit=50")).items.some((i) => i.id === intro.id)).toBe(false);
      const introDetail = await detail(cookie, intro.id);
      expect(introDetail).toMatchObject({ match: "ineligible", reasons: ["This offer is for new members, and you already track this service."], impact: null });
      expect(introDetail.comparison).toMatchObject({ offer12Months: 142000, introLabel: "79.00 THB total for 3 months" });

      await call(`/feed/plans/${stream.id}`, "PUT", { planName: "Standard" }, { cookie });
      const change = (await feed(cookie)).items[0];
      expect(change).toMatchObject({ type: "plan_change", date: { kind: "effective", value: "2027-01-01" }, question: null });
      const story = await detail(cookie, change.id);
      expect(story).toMatchObject({ affectedPlans: ["Standard"], publishedOn: "2026-12-01", effectiveOn: "2027-01-01", impact: "Your Standard plan is affected from 1 January 2027.", comparison: null, increase: null });
      expect(story.benefits).toMatchObject({ downgrade: true, differences: [{ key: "screens", from: "4", to: "2", worse: true }] });
      // Same benefits at 399 instead of 459; the cheaper Lite plan is never called equal.
      const cheaper = (await feed(cookie, "?filter=deals")).items.find((i) => i.headline === "Streambox Standard Saver")!;
      expect((await detail(cookie, cheaper.id)).benefits).toEqual({ downgrade: false, equivalent: true, differences: [] });
      const lite = (await feed(cookie, "?tab=explore&limit=50")).items.find((i) => i.headline === "Streambox Lite")!;
      expect(await detail(cookie, lite.id)).toMatchObject({ benefits: { downgrade: true }, impact: "This costs about ฿290.00 less a month, and you would give something up." });
      // Another plan is not affected.
      await call(`/feed/plans/${stream.id}`, "PUT", { planName: "Lite" }, { cookie });
      expect((await feed(cookie)).items.some((i) => i.type === "plan_change")).toBe(false);
    });

    it("row 26: accounts are kept apart", async () => {
      await discover();
      const [a, b] = [await signup("feed-a@example.test"), await signup("feed-b@example.test")];
      const bill = await addBill(a, { nextBillingDate: "2026-11-05" });
      await pay(a, bill, 41900, "2026-11-05");
      const { payment } = await pay(a, bill, 45900, "2026-12-05");
      const story = (await feed(a, "?tab=explore")).items[0];
      for (const id of [story.id, `increase-${payment.id}`]) expect((await call(`/feed/items/${id}/saved`, "PUT", undefined, { cookie: a })).status).toBe(204);
      await settings(a, { student: true });
      await call(`/feed/plans/${bill.id}`, "PUT", { planName: "Standard" }, { cookie: a });
      expect((await feed(a, "?tab=saved")).items).toHaveLength(2);

      expect((await feed(b, "?tab=saved")).items).toEqual([]);
      expect((await json<{ preferences: FeedPreferences }>(await call("/feed/preferences", "GET", undefined, { cookie: b }))).preferences).toMatchObject({ student: null, answered: false });
      for (const [path, method, body] of [
        [`/feed/items/increase-${payment.id}`, "GET"], [`/feed/items/increase-${payment.id}/saved`, "PUT"], [`/feed/items/whatif-${bill.id}/hidden`, "PUT"],
        [`/feed/plans/${bill.id}`, "PUT", { planName: "Lite" }], ["/feed/scenarios/preview", "POST", { subscriptionId: bill.id }],
      ] as [string, string, object?][]) expect((await call(path, method, body, { cookie: b })).status, `${method} ${path}`).toBe(404);
      expect((await call("/feed")).status).toBe(401);
    });

    it("rows 28, 35, 41: Explore has no private amount, and opening Feed never searches or calls a model", async () => {
      await discover();
      const cookie = await signup("explore@example.test");
      const empty = await feed(cookie);
      expect(empty).toMatchObject({ fallback: "no_bills", lastCheckedAt: now.toISOString(), stale: false });
      expect(empty.items.length).toBeGreaterThan(5);
      await addBill(cookie, { amountInMinorUnits: 7654321, name: "Streambox" });
      const runs = await count("SELECT count(*) AS n FROM feed_runs");
      const realFetch = globalThis.fetch;
      const outside: string[] = [];
      globalThis.fetch = (input, init) => { const url = String(input); if (!url.startsWith(base)) outside.push(url); return realFetch(input, init); };
      try {
        const explore = JSON.stringify(await feed(cookie, "?tab=explore&limit=50"));
        expect(explore).not.toMatch(/7654321|76,543|estimatedSavings":\{/);
        await feed(cookie);
      } finally {
        globalThis.fetch = realFetch;
      }
      expect(outside).toEqual([]);
      expect(await count("SELECT count(*) AS n FROM feed_runs")).toBe(runs);
    });

    it("rows 19, 31, 43: an ended offer stays in Saved without a link, and unread sources are marked stale", async () => {
      await discover();
      const cookie = await signup("saved@example.test");
      const bundle = (await feed(cookie, "?tab=explore&limit=50")).items.find((i) => i.headline.startsWith("Nimbus"))!;
      expect(bundle.date).toEqual({ kind: "until", value: "2027-02-28" });
      await call(`/feed/items/${bundle.id}/saved`, "PUT", undefined, { cookie });
      expect((await detail(cookie, bundle.id)).offer?.url).toBe("https://nimbus.example/streambox");

      now = new Date("2026-12-25T23:05:00Z");
      await discover({ fetcher: { fetch: async () => ({ ok: false, reason: "http_error" }) } });
      const stale = await feed(cookie, "?tab=explore&limit=50");
      expect(stale.stale).toBe(true);
      expect(stale.items.length).toBeGreaterThan(5);
      expect(stale.items.every((i) => i.stale)).toBe(true);

      now = new Date("2027-03-01T01:00:00Z");
      await pool.query("UPDATE sessions SET expires_at = '2027-04-01T00:00:00Z'");
      expect((await feed(cookie, "?tab=explore&limit=50")).items.some((i) => i.id === bundle.id)).toBe(false);
      expect((await feed(cookie, "?tab=saved")).items).toMatchObject([{ id: bundle.id, status: "expired", saved: true }]);
      expect((await detail(cookie, bundle.id)).offer?.url).toBeNull();
    });

    it("saves, hides and brings back cards, and pages without repeating one", async () => {
      await discover();
      const cookie = await signup("states@example.test");
      const all = (await feed(cookie, "?tab=explore&limit=50")).items.map((i) => i.id);
      const paged: string[] = [];
      let cursor: string | null = null;
      do {
        const page: FeedPage = await feed(cookie, `?tab=explore&limit=4${cursor ? `&cursor=${cursor}` : ""}`);
        paged.push(...page.items.map((i) => i.id));
        cursor = page.nextCursor;
      } while (cursor);
      expect(paged).toEqual(all);
      const [first] = all;
      await call(`/feed/items/${first}/hidden`, "PUT", undefined, { cookie });
      await call(`/feed/items/${first}/hidden`, "PUT", undefined, { cookie });
      expect((await feed(cookie, "?tab=explore&limit=50")).items.map((i) => i.id)).toEqual(all.slice(1));
      await call("/feed/hidden", "DELETE", undefined, { cookie });
      expect((await feed(cookie, "?tab=explore&limit=50")).items.map((i) => i.id)).toEqual(all);
      expect((await feed(cookie, "?tab=explore&filter=tips")).items.every((i) => i.category === "tips")).toBe(true);
      for (const query of ["?tab=x", "?filter=x", "?limit=0", "?cursor=%00"]) expect((await call(`/feed${query}`, "GET", undefined, { cookie })).status, query).toBe(400);
      expect((await call(`/feed/items/${first}/saved`, "PUT", undefined, { cookie, origin: "https://other.example.test" })).status).toBe(403);
    });

    it("row 36: deleting account data clears answers, plans and saved items and leaves public stories", async () => {
      await discover();
      const cookie = await signup("delete-feed@example.test");
      const bill = await addBill(cookie);
      const { id } = await json<{ id: string }>(await call("/me", "GET", undefined, { cookie }));
      await settings(cookie, { student: false, priorServices: { tunely: true } });
      await call(`/feed/plans/${bill.id}`, "PUT", { planName: "Standard" }, { cookie });
      await call(`/feed/items/whatif-${bill.id}/saved`, "PUT", undefined, { cookie });
      const mine = async () => Promise.all(["feed_preferences", "feed_plan_matches", "feed_item_states"].map((t) => count(`SELECT count(*) AS n FROM ${t} WHERE account_id = $1`, [id])));
      expect(await mine()).toEqual([1, 1, 1]);
      const stories = await count("SELECT count(*) AS n FROM feed_stories");
      expect((await call("/me/data", "DELETE", undefined, { cookie })).status).toBeLessThan(300);
      expect(await mine()).toEqual([0, 0, 0]);
      expect(await count("SELECT count(*) AS n FROM feed_stories")).toBe(stories);
    });

    it("refuses invalid answers and scenarios", async () => {
      await discover();
      const cookie = await signup("invalid-feed@example.test");
      const bill = await addBill(cookie);
      const rent = await addBill(cookie, { name: "Rent" });
      for (const body of [{ country: "XX" }, { mobileProvider: "nope" }, { internetMonthlyMinor: 1.5 }, { memberships: ["x"] }, { student: "yes" }, { priorServices: { "Bad Key": true } }, { studentCard: "1" }, {}])
        expect((await call("/feed/preferences", "PATCH", body, { cookie })).status, JSON.stringify(body)).toBe(400);
      expect((await call(`/feed/plans/${rent.id}`, "PUT", { planName: "Any" }, { cookie })).status).toBe(400);
      for (const body of [{ subscriptionId: "x" }, { subscriptionId: bill.id, target: { amountInMinorUnits: 0, period: "monthly" } }, { subscriptionId: bill.id, terms: { noticeDays: -1 } }, { subscriptionId: bill.id, terms: { contractEndDate: "2027-02-30" } }])
        expect((await call("/feed/scenarios/preview", "POST", body, { cookie })).status, JSON.stringify(body)).toBe(400);
      const bundle = (await feed(cookie, "?tab=explore&limit=50")).items.find((i) => i.headline.startsWith("Nimbus"))!;
      expect((await call("/feed/scenarios/preview", "POST", { subscriptionId: bill.id, offerId: bundle.id }, { cookie })).status).toBe(400);
    });

    it("writes Feed API sentences in Thai when account locale is th while keeping source article text untouched and old English clients working", async () => {
      await discover();
      const cookie = await signup("thai-feed@example.test");
      const bill = await addBill(cookie, { name: "Streambox", amountInMinorUnits: 34900, currency: "THB" });
      await call(`/feed/plans/${bill.id}`, "PUT", { planName: "Standard" }, { cookie });
      await call(
        "/feed/preferences",
        "PATCH",
        { internetProvider: "nimbus", internetMonthlyMinor: 59900 },
        { cookie },
      );

      // Old web client with no locale set still gets English
      const enPage = await feed(cookie, "?tab=for_you&limit=50");
      const enStory = enPage.items.find((i) => i.id.startsWith("story-"))!;
      const enOffer = enPage.items.find((i) => i.id.startsWith("offer-"))!;
      const enWhatIf = enPage.items.find((i) => i.type === "what_if")!;
      expect(enStory.why).toContain("You track Streambox");
      expect(enWhatIf.headline).toContain("What if you changed");

      // Set account locale to Thai (works for both new web and old web with Thai account)
      expect((await call("/me", "PATCH", { locale: "th" }, { cookie })).status).toBe(200);
      const thPage = await feed(cookie, "?tab=for_you&limit=50");
      const thStory = thPage.items.find((i) => i.id === enStory.id)!;
      const thOffer = thPage.items.find((i) => i.id === enOffer.id)!;
      const thWhatIf = thPage.items.find((i) => i.type === "what_if")!;

      // Source article headline/summary stay untouched in their original English
      expect(thStory.headline).toBe(enStory.headline);
      expect(thStory.summary).toBe(enStory.summary);
      // Every API-written sentence is in Thai
      expect(thStory.why).toContain("คุณติดตาม Streambox");
      expect(thOffer.why).toContain("คุณติดตาม Streambox");
      expect(thOffer.conditions.some((c) => /[\u0E00-\u0E7F]/.test(c))).toBe(true);
      expect(thWhatIf.headline).toContain("ถ้าเปลี่ยนแพ็กเกจ Streambox");
      expect(thWhatIf.why).toContain("บิลสมาชิก");

      const storyDetail = await json<FeedItemDetail>(
        await call(`/feed/items/${thStory.id}`, "GET", undefined, { cookie }),
      );
      expect(storyDetail.impact).toBeTruthy();
      expect(storyDetail.impact).toMatch(/[\u0E00-\u0E7F]/);
      expect(storyDetail.impact).not.toMatch(/Your .* plan|You track/i);

      const offerDetail = await json<FeedItemDetail>(
        await call(`/feed/items/${thOffer.id}`, "GET", undefined, { cookie }),
      );
      expect(offerDetail.impact).toBeTruthy();
      expect(offerDetail.impact).toMatch(/[\u0E00-\u0E7F]/);
      expect(offerDetail.impact).not.toMatch(/Estimated .* less a month|This costs about/i);
      expect(offerDetail.comparison?.items.some((it) => it.label.includes("อินเทอร์เน็ตบ้าน"))).toBe(true);

      // X-WhatSubb-Locale header overrides immediately when switching back to English
      const backToEn = await json<FeedItemDetail>(
        await call(`/feed/items/${thOffer.id}`, "GET", undefined, { cookie, "x-whatsubb-locale": "en" }),
      );
      expect(backToEn.why).toContain("You track Streambox");
    });
  });

  describe("reading public pages", () => {
    it("respects robots.txt and keeps visible text only", async () => {
      const robots = "User-agent: *\nDisallow: /private\nAllow: /private/plans\n\nUser-agent: otherbot\nDisallow: /";
      expect([robotsAllow(robots, "/plans"), robotsAllow(robots, "/private/x"), robotsAllow(robots, "/private/plans"), robotsAllow("User-agent: *\nDisallow: /*?hl=", "/a?hl=th"), robotsAllow("", "/a")])
        .toEqual([true, false, true, false, true]);
      expect(pageText("<head><title>x</title></head><script>var a=1</script><p>Plan &amp; price</p><div>149&nbsp;baht</div>")).toBe("Plan & price\n149 baht");
      const asked: string[] = [];
      const page = "<p>" + "Plans and prices for everyone. ".repeat(20) + "</p>";
      const fetcher = new PublicPageFetcher(async (url) => {
        asked.push(url);
        return url.endsWith("/robots.txt")
          ? { statusCode: 200, finalUrl: url, contentType: "text/plain", body: Buffer.from("User-agent: *\nDisallow: /no") }
          : { statusCode: 200, finalUrl: url, contentType: "text/html; charset=utf-8", body: Buffer.from(page) };
      });
      expect(await fetcher.fetch("https://shop.example/no/x")).toEqual({ ok: false, reason: "robots" });
      expect(await fetcher.fetch("https://shop.example/plans")).toMatchObject({ ok: true });
      expect(asked).toEqual(["https://shop.example/robots.txt", "https://shop.example/plans"]);
      const down = new PublicPageFetcher(async (url) => ({ statusCode: 503, finalUrl: url, contentType: undefined, body: Buffer.alloc(0) }));
      expect(await down.fetch("https://shop.example/plans")).toEqual({ ok: false, reason: "robots" });
    });

    it("refuses fixtures in production, live services in tests, and unusable settings", () => {
      expect(() => feedProvidersFromEnv({ NODE_ENV: "production", FEED_PROVIDER: "fixture" })).toThrow("not allowed in production");
      expect(() => feedProvidersFromEnv({ NODE_ENV: "test", FEED_PROVIDER: "live" })).toThrow("cannot run in tests");
      expect(() => feedProvidersFromEnv({ NODE_ENV: "production", FEED_PROVIDER: "live", TAVILY_API_KEY: "x" })).toThrow("Missing OPENROUTER_API_KEY");
      expect(() => feedConfigFromEnv({ NODE_ENV: "test", FEED_RUN_AT: "25:00" })).toThrow("Invalid FEED_RUN_AT");
      expect(feedConfigFromEnv({ NODE_ENV: "test", FEED_MAX_SEARCHES: "4" })).toMatchObject({ runAt: "06:00", timeZone: "Asia/Bangkok", maxSearches: 4 });
    });

    it("never serves a fixture story in production", async () => {
      await discover();
      const cookie = await signup("prod-feed@example.test");
      const item = (await feed(cookie)).items[0];
      expect(item.sample).toBe(true);
      const before = process.env.RENDER;
      process.env.RENDER = "true";
      try {
        expect((await feed(cookie)).items).toEqual([]);
        expect((await call(`/feed/items/${item.id}`, "GET", undefined, { cookie })).status).toBe(404);
        expect((await call(`/feed/items/${item.id}/saved`, "PUT", undefined, { cookie })).status).toBe(404);
      } finally {
        if (before === undefined) delete process.env.RENDER;
        else process.env.RENDER = before;
      }
    });
  });
});
