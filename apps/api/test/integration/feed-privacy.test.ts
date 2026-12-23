import { fileURLToPath } from "node:url";
import type { INestApplication } from "@nestjs/common";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { runner } from "node-pg-migrate";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FeedPage } from "../../../../lib/feed-view";
import { FIXTURE_SERVICES } from "../../../../lib/feed-catalog";
import type { ShareQr, SplitView } from "../../../../lib/splits-api";
import { createApi } from "../../src/api";
import { OpenRouterFeedExtractor, TavilySearch } from "../../src/feed/adapters";
import { FEED_DEFAULTS } from "../../src/feed/config";
import { runFeedDiscovery } from "../../src/feed/discovery";
import { FixtureFetcher, fixturePages, FIXTURE_REGISTRY } from "../../src/feed/fixtures";

// A split bill holds a PromptPay number, friends' names and their shares. None of it may reach
// Feed: not its searches, page reads, model prompts, logs, stored tables or answers. All synthetic.
let db: StartedPostgreSqlContainer;
let pool: Pool;
let app: INestApplication;
let base: string;
const origin = "https://whatsubb.example.test";
const codeInbox = new Map<string, string>();
const now = new Date("2026-12-21T23:05:00Z");

const PHONE = "0899137462";
const FRIENDS = ["Zyxwanna", "Qorvex"];
const PAYEE = "Vantablack Payee";
const SHARES = [11111, 22222];
const OWNER_SHARE = 65432;
const SPLIT_ONLY = [
  PHONE, PHONE.slice(1), "66" + PHONE.slice(1), PHONE.slice(-4), ...FRIENDS, "Vantablack",
  ...[...SHARES, OWNER_SHARE].flatMap((minor) => [String(minor), (minor / 100).toFixed(2)]),
];

function call(path: string, method = "GET", body?: object, headers: Record<string, string> = {}) {
  return fetch(base + path, {
    method, headers: { origin, "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** Random ids and page hashes can contain any digits by chance. */
const withoutIds = (text: string) =>
  text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b[0-9a-f]{64}\b/gi, "");

function expectNoSplitData(where: string, seen: string[], extra: string[]) {
  const text = withoutIds(seen.join("\n")).toLowerCase();
  for (const value of [...SPLIT_ONLY, ...extra]) expect(text, `${where} holds ${value}`).not.toContain(value.toLowerCase());
}

describe("Feed never receives split-bill data", () => {
  beforeAll(async () => {
    db = await new PostgreSqlContainer("postgres:16-alpine").start();
    const databaseUrl = db.getConnectionUri();
    await runner({
      databaseUrl, dir: fileURLToPath(new URL("../../db/migrations/", import.meta.url)), migrationsTable: "pgmigrations",
      direction: "up", singleTransaction: true, checkOrder: true, log: () => {},
    });
    pool = new Pool({ connectionString: databaseUrl });
    app = await createApi({
      pool, origin, now: () => new Date(now.getTime()), sendCode: async (email, code) => { codeInbox.set(email, code); },
      promptPayEncryptionKey: Buffer.alloc(32, 5).toString("base64"),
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

  it("keeps the PromptPay number, friends' names and shares out of Feed, and deletes both features' data", async () => {
    const logs: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args) => { logs.push(args.map((a) => String(a)).join(" ")); }));
    try {
      const email = "owner@example.test";
      const signup = await call("/auth/signup", "POST", { name: "Tester", email, password: "privacy-password-1", consent: true });
      const verify = await call("/auth/verify-email", "POST", { email, code: codeInbox.get(email) }, { cookie: signup.headers.get("set-cookie")!.split(";")[0] });
      expect(verify.status).toBe(204);
      const cookie = verify.headers.get("set-cookie")!.split(";")[0];
      const ok = async (path: string, method = "GET", body?: object) => {
        const res = await call(path, method, body, { cookie });
        const text = await res.text();
        expect(res.status, `${method} ${path}: ${text}`).toBeLessThan(300);
        return text;
      };

      const bill = JSON.parse(await ok("/subscriptions", "POST", {
        name: "Streambox", amountInMinorUnits: SHARES[0] + SHARES[1] + OWNER_SHARE, currency: "THB", cycle: "monthly",
        category: "subscription", nextBillingDate: "2026-12-24", nextBillingDateSource: "user-confirmed",
      })) as { id: string };
      await ok("/promptpay", "PUT", { kind: "phone", id: PHONE, displayName: PAYEE });
      const view = JSON.parse(await ok(`/subscriptions/${bill.id}/split`, "PUT", {
        mode: "custom", leadDays: 3, ownerAmountInMinorUnits: OWNER_SHARE,
        members: FRIENDS.map((name, i) => ({ name, amountInMinorUnits: SHARES[i] })),
      })) as SplitView;
      // The split really holds these values, so their absence below means something.
      expect(view.collections[0].shares.map((s) => [s.name, s.amountInMinorUnits])).toEqual(FRIENDS.map((name, i) => [name, SHARES[i]]));
      const qr = JSON.parse(await ok(`/subscriptions/${bill.id}/split/shares/${view.collections[0].shares[0].id}/qr`)) as ShareQr;
      expect(qr.payload).toContain(PHONE.slice(1));
      const { rows: [{ id_ciphertext: ciphertext }] } = await pool.query<{ id_ciphertext: string }>("SELECT id_ciphertext FROM promptpay_profiles");

      // Discovery with the real search and model clients; only the network under them is replaced.
      const outbound: string[] = [];
      const network: typeof fetch = async (input, init) => {
        outbound.push(`${String(input)} ${JSON.stringify(init?.headers)} ${String(init?.body)}`);
        if (String(input).includes("tavily")) return Response.json({ results: [{ url: "https://news.example/streambox", title: "News" }] });
        const prompt = (JSON.parse(String(init?.body)) as { messages: { content: string }[] }).messages[1].content;
        const page = fixturePages(now)[/^Page: (.*)$/m.exec(prompt)![1]];
        return Response.json({ choices: [{ message: { content: JSON.stringify({ items: page?.items ?? [] }) } }] });
      };
      const pages = new FixtureFetcher(() => now);
      await runFeedDiscovery(pool, {
        search: new TavilySearch("synthetic-key", network),
        extractor: new OpenRouterFeedExtractor("synthetic-key", "synthetic-model", network),
        fetcher: { fetch: (url) => { outbound.push(url); return pages.fetch(url); } },
        registry: FIXTURE_REGISTRY, services: FIXTURE_SERVICES, isFixture: true,
      }, FEED_DEFAULTS, { now, wait: async () => {}, logger: (record) => logs.push(JSON.stringify(record)) });
      expect(outbound.filter((entry) => entry.includes("tavily")).length).toBeGreaterThan(0);
      expect(outbound.filter((entry) => entry.includes("openrouter")).length).toBeGreaterThan(0);

      // Every Feed route, for the account that owns the split.
      const answers: string[] = [];
      await ok(`/feed/plans/${bill.id}`, "PUT", { planName: "Standard" });
      await ok(`/feed/items/whatif-${bill.id}/saved`, "PUT");
      const ids = new Set<string>();
      for (const tab of ["for_you", "explore", "saved"]) {
        const text = await ok(`/feed?tab=${tab}&limit=50`);
        answers.push(text);
        for (const item of (JSON.parse(text) as FeedPage).items) ids.add(item.id);
      }
      expect(answers.join()).toContain("You track Streambox");
      for (const id of ids) answers.push(await ok(`/feed/items/${id}`));
      answers.push(await ok("/feed/preferences"));
      answers.push(await ok("/feed/preferences", "PATCH", { student: false }));
      answers.push(await ok("/feed/scenarios/preview", "POST", { subscriptionId: bill.id, target: { amountInMinorUnits: 39900, period: "monthly" } }));

      const stored: string[] = [];
      const { rows: tables } = await pool.query<{ name: string }>(
        "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'feed\\_%'",
      );
      expect(tables).toHaveLength(9);
      for (const { name } of tables) stored.push(JSON.stringify((await pool.query(`SELECT * FROM ${name}`)).rows));

      expectNoSplitData("an outbound search, page read or prompt", outbound, [ciphertext]);
      expectNoSplitData("a Feed answer", answers, [ciphertext]);
      expectNoSplitData("a Feed table", stored, [ciphertext]);
      expectNoSplitData("a log", logs, [ciphertext]);

      // Deleting the account's data clears both features.
      const count = async (table: string) => Number((await pool.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`)).rows[0].n);
      const mine = ["promptpay_profiles", "bill_splits", "bill_split_members", "bill_collections", "bill_collection_shares",
        "feed_preferences", "feed_plan_matches", "feed_item_states"];
      for (const table of mine) expect(await count(table), table).toBeGreaterThan(0);
      const stories = await count("feed_stories");
      await ok("/me/data", "DELETE");
      for (const table of mine) expect(await count(table), table).toBe(0);
      expect(await count("feed_stories")).toBe(stories);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  }, 60_000);
});
