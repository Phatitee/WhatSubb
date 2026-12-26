import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { formatMinorUnits } from "../../../../lib/cycles";
import {
  eventKey,
  FEED_PROMPT_VERSION,
  validateItem,
  type ExtractedItem,
  type SourceKind,
} from "../../../../lib/feed-extract";
import type { CatalogEntry } from "../../../../lib/feed-catalog";
import { transaction } from "../shared";
import { FeedModelError, type FeedModelFailure, type FeedProviders, type FetchedPage } from "./adapters";
import { feedRunDate, type FeedConfig } from "./config";
import { classifyLink } from "./sources";

// The daily discovery run. It reads public pages only: no account, bill or answer is loaded here,
// so none can reach a search query or a model prompt.

export type FeedLogger = (record: Record<string, unknown>) => void;

export type FeedRunSummary = {
  runDate: string;
  services: { service: string; status: "succeeded" | "partial" | "failed" | "skipped"; published: number; queued: number }[];
  searches: number;
  fetches: number;
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
};

type SourceRow = {
  id: string;
  kind: SourceKind;
  url: string;
  publisher: string;
};

type Counters = { searches: number; fetches: number; modelCalls: number; inputTokens: number; outputTokens: number; published: number; queued: number };
const noCounters = (): Counters => ({ searches: 0, fetches: 0, modelCalls: 0, inputTokens: 0, outputTokens: 0, published: 0, queued: 0 });

/** Shared by every service of one run: set once the provider refuses the model request. */
type ModelState = { refused: boolean };

const failureOf = (error: unknown): FeedModelFailure =>
  error instanceof FeedModelError ? error.safe
    : { reason: error instanceof Error && error.name === "TimeoutError" ? "timeout" : "request_failed" };

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/**
 * Takes the run of one local date, market and service. A finished run, a run another process
 * still holds and a run that used up its attempts are all left alone.
 */
async function claimRun(pool: Pool, key: { date: string; market: string; service: string }, config: FeedConfig, now: Date) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO feed_runs AS r (run_date, market, service_key, started_at, lease_until)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (run_date, market, service_key) DO UPDATE
       SET status = 'running', attempts = r.attempts + 1, started_at = $4, lease_until = $5, finished_at = NULL, error_code = NULL
       WHERE r.attempts < $6
         AND (r.status IN ('failed', 'partial') OR (r.status = 'running' AND r.lease_until <= $4))
     RETURNING id`,
    [key.date, key.market, key.service, now, new Date(now.getTime() + config.leaseSeconds * 1000), config.maxAttempts],
  );
  return rows[0]?.id ?? null;
}

async function syncRegistry(pool: Pool, providers: FeedProviders, market: string) {
  for (const source of providers.registry) {
    if (source.market !== market) continue;
    await pool.query(
      `INSERT INTO feed_sources (market, service_key, kind, url, publisher, is_fixture)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (market, service_key, url) DO UPDATE SET kind = $3, publisher = $5, origin = 'registry'`,
      [market, source.serviceKey, source.kind, source.url, source.publisher, providers.isFixture],
    );
  }
}

class Run {
  readonly used = noCounters();
  constructor(
    private readonly pool: Pool,
    private readonly providers: FeedProviders,
    private readonly config: FeedConfig,
    private readonly budget: Counters,
    private readonly pages: Map<string, FetchedPage>,
    private readonly now: Date,
    private readonly wait: (ms: number) => Promise<void>,
    private readonly model: ModelState,
    /** This service's share of the model calls left today. */
    private readonly modelShare: number,
    private readonly failed: (failure: FeedModelFailure) => void,
  ) {}

  private spend(kind: "searches" | "fetches" | "modelCalls", max: number): boolean {
    if (this.budget[kind] >= max) return false;
    this.budget[kind] += 1;
    this.used[kind] += 1;
    return true;
  }

  /** Tries one step a few times. Returns null when it keeps failing or the daily limit is reached. */
  private async attempt<T>(kind: "searches" | "modelCalls", max: number, step: () => Promise<T>): Promise<T | null> {
    for (let attempt = 1; attempt <= this.config.maxAttempts; attempt += 1) {
      const isModel = kind === "modelCalls";
      if (isModel && (this.model.refused || this.used.modelCalls >= this.modelShare)) return null;
      if (!this.spend(kind, max)) return null;
      try {
        return await step();
      } catch (error) {
        if (isModel) {
          this.failed(failureOf(error));
          if (error instanceof FeedModelError && error.permanent) {
            this.model.refused = true;
            return null;
          }
        }
        if (attempt < this.config.maxAttempts) await this.wait(500 * 2 ** attempt);
      }
    }
    return null;
  }

  private async read(url: string): Promise<FetchedPage | null> {
    const known = this.pages.get(url);
    if (known) return known;
    let page: FetchedPage | null = null;
    for (let attempt = 1; attempt <= this.config.maxAttempts; attempt += 1) {
      if (!this.spend("fetches", this.config.maxFetches)) return page;
      page = await this.providers.fetcher.fetch(url);
      // A refusal is an answer. Only a passing fault is worth another try.
      if (page.ok || (page.reason !== "timeout" && page.reason !== "http_error")) break;
      if (attempt < this.config.maxAttempts) await this.wait(500 * 2 ** attempt);
    }
    if (page) this.pages.set(url, page);
    return page;
  }

  /** Looks for new pages about a service. Search text names the service and market only. */
  private async discover(service: CatalogEntry) {
    const search = this.providers.search;
    if (!search) return true;
    const year = this.now.getUTCFullYear();
    let complete = true;
    for (const query of [`${service.name} Thailand price change ${year}`, `${service.name} โปรโมชั่น แพ็กเกจ ราคา ${year}`]) {
      const results = await this.attempt("searches", this.config.maxSearches, () => search.search(query));
      if (!results) {
        complete = false;
        continue;
      }
      for (const { url } of results.slice(0, 3)) {
        const link = classifyLink(service.key, url);
        if (!link) continue;
        await this.pool.query(
          `INSERT INTO feed_sources (market, service_key, kind, url, publisher, origin, is_fixture)
           VALUES ($1,$2,$3,$4,$5,'search',$6)
           ON CONFLICT (market, service_key, url) DO NOTHING`,
          [this.config.market, service.key, link.kind, url, link.publisher.slice(0, 120), this.providers.isFixture],
        );
      }
    }
    return complete;
  }

  async service(service: CatalogEntry): Promise<"succeeded" | "partial" | "failed"> {
    const searched = await this.discover(service);
    // Registry pages every day, then the newest pages a search found.
    const { rows: sources } = await this.pool.query<SourceRow>(
      `(SELECT id, kind, url, publisher FROM feed_sources
         WHERE market = $1 AND service_key = $2 AND active AND is_fixture = $3 AND origin = 'registry' ORDER BY kind, url)
       UNION ALL
       (SELECT id, kind, url, publisher FROM feed_sources
         WHERE market = $1 AND service_key = $2 AND active AND is_fixture = $3 AND origin = 'search'
         ORDER BY created_at DESC, url LIMIT 4)`,
      [this.config.market, service.key, this.providers.isFixture],
    );
    let done = 0;
    for (const source of sources) if (await this.source(service, source)) done += 1;
    if (done === 0) return "failed";
    return done === sources.length && searched ? "succeeded" : "partial";
  }

  private async source(service: CatalogEntry, source: SourceRow): Promise<boolean> {
    const page = await this.read(source.url);
    if (!page) return false; // Out of today's limit: nothing was learned about this page.
    await this.pool.query(
      `UPDATE feed_sources SET last_checked_at = $2, last_ok_at = CASE WHEN $3 THEN $2 ELSE last_ok_at END, last_error = $4 WHERE id = $1`,
      [source.id, this.now, page.ok, page.ok ? null : page.reason],
    );
    if (!page.ok) return false;

    const { rows: [version] } = await this.pool.query<{ id: string; extracted: boolean }>(
      `INSERT INTO feed_source_versions (source_id, content_sha256, final_url, content, first_seen_at, last_seen_at)
       VALUES ($1,$2,$3,$4,$5,$5)
       ON CONFLICT (source_id, content_sha256) DO UPDATE SET last_seen_at = $5
       RETURNING id, extracted_at IS NOT NULL AS extracted`,
      [source.id, sha256(page.content), page.finalUrl, page.content, this.now],
    );
    if (version.extracted) {
      // The page says what it said before, so what it supports is confirmed without a model call.
      await this.reconfirm(source.id, version.id);
      return true;
    }

    const result = await this.attempt("modelCalls", this.config.maxModelCalls, async () => {
      const answer = await this.providers.extractor.extract({
        serviceName: service.name, market: this.config.market, sourceKind: source.kind, url: source.url, content: page.content,
      });
      this.used.inputTokens += answer.inputTokens;
      this.used.outputTokens += answer.outputTokens;
      const checked = answer.items.map((raw) =>
        validateItem(raw, { content: page.content, kind: source.kind, publisher: source.publisher, country: this.config.market }));
      if (answer.items.length > 0 && checked.every((entry) => entry === null)) throw new FeedModelError({ reason: "invalid_items" });
      return checked.filter((entry) => entry !== null);
    });
    if (!result) return false;

    await transaction(this.pool, async (db) => {
      for (const { item, problems } of result) {
        const outcome = await recordClaim(db, {
          service, source, versionId: version.id, finalUrl: page.finalUrl, item, problems, market: this.config.market,
          modelId: this.providers.extractor.modelId, isFixture: this.providers.isFixture, now: this.now,
        });
        if (outcome === "published") this.used.published += 1;
        if (outcome === "needs_review") this.used.queued += 1;
      }
      await db.query("UPDATE feed_source_versions SET extracted_at = $2 WHERE id = $1", [version.id, this.now]);
    });
    return true;
  }

  private async reconfirm(sourceId: string, versionId: string) {
    for (const table of ["feed_stories", "feed_offers"]) {
      await this.pool.query(
        `UPDATE ${table} SET last_verified_at = $3
         WHERE source_id = $1 AND withdrawn_at IS NULL
           AND event_key IN (SELECT event_key FROM feed_claims WHERE source_version_id = $2 AND status = 'published')`,
        [sourceId, versionId, this.now],
      );
    }
    await this.pool.query(
      "UPDATE feed_stories SET last_verified_at = $2 WHERE source_id = $1 AND kind = 'price_change' AND withdrawn_at IS NULL",
      [sourceId, this.now],
    );
  }
}

export type ClaimInput = {
  service: CatalogEntry;
  source: SourceRow;
  versionId: string;
  finalUrl: string;
  item: ExtractedItem;
  problems: string[];
  market: string;
  modelId: string | null;
  isFixture: boolean;
  now: Date;
};

/** Stores what was read, and publishes it when nothing speaks against it. */
async function recordClaim(db: PoolClient, input: ClaimInput): Promise<"published" | "needs_review"> {
  const key = eventKey(input.service.key, input.item);
  const problems = [...input.problems];
  if (!problems.length && (await conflicts(db, input, key))) problems.push("conflicting_sources");
  const status = problems.length ? "needs_review" : "published";
  await db.query(
    `INSERT INTO feed_claims (source_version_id, event_key, item, status, problems, model_id, prompt_version, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (source_version_id, event_key) DO NOTHING`,
    [input.versionId, key, JSON.stringify(input.item), status, problems, input.modelId, FEED_PROMPT_VERSION, input.now],
  );
  if (status === "published") await publishItem(db, input, key);
  return status;
}

type OfferPriceRow = { source_id: string; ongoing_minor: string | null; promo_minor: string | null; currency: string; plan_name: string | null };

/** Another source confirmed other terms for the same offer in the last two days. */
async function conflicts(db: PoolClient, input: ClaimInput, key: string): Promise<boolean> {
  const offer = input.item.offer;
  if (!offer) return false;
  const { rows } = await db.query<OfferPriceRow>(
    `SELECT source_id, ongoing_minor, promo_minor, currency, plan_name FROM feed_offers
     WHERE market = $1 AND event_key = $2 AND withdrawn_at IS NULL AND source_id <> $3
       AND last_verified_at > $4::timestamptz - interval '48 hours'`,
    [input.market, key, input.source.id, input.now],
  );
  return rows.some((row) =>
    row.currency !== offer.currency
    || (row.ongoing_minor === null ? null : Number(row.ongoing_minor)) !== offer.ongoingMinor
    || (row.promo_minor === null ? null : Number(row.promo_minor)) !== (offer.promo?.amountMinor ?? null));
}

/** Writes a checked item to the shared tables. One row per event, however often it is reported. */
export async function publishItem(db: PoolClient, input: ClaimInput, key: string) {
  const { item, service, source, market, now, isFixture, finalUrl } = input;
  const offer = item.offer;
  if (!offer) {
    await db.query(
      `INSERT INTO feed_stories AS s (market, service_key, service_name, kind, event_key, headline, summary, what_changed, affected_plans,
         benefits_before, benefits_after, published_on, effective_on, source_id, source_url, is_fixture, first_published_at, last_verified_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$17)
       ON CONFLICT (market, event_key) DO UPDATE SET
         coverage = s.coverage + CASE WHEN s.source_id = $14 THEN 0 ELSE 1 END,
         last_verified_at = $17, withdrawn_at = NULL`,
      [market, service.key, service.name, item.kind, key, item.headline, item.summary, item.whatChanged, item.affectedPlans,
        item.benefitsBefore && JSON.stringify(item.benefitsBefore), item.benefitsAfter && JSON.stringify(item.benefitsAfter),
        item.publishedOn, item.effectiveOn, source.id, finalUrl, isFixture, now],
    );
    return;
  }

  const { rows: [previous] } = await db.query<OfferPriceRow>(
    "SELECT source_id, ongoing_minor, promo_minor, currency, plan_name FROM feed_offers WHERE market = $1 AND event_key = $2 FOR UPDATE",
    [market, key],
  );
  await db.query(
    `INSERT INTO feed_offers (market, service_key, service_name, offer_type, event_key, headline, summary, plan_name, seller, currency,
       ongoing_minor, period, promo_minor, promo_basis, promo_months, upfront_minor, contract_months, tax_included, country,
       new_subscribers_only, student_only, provider_kind, provider_key, provider_plans, terms_note, benefits, valid_from, valid_until,
       source_id, source_url, is_fixture, first_published_at, last_verified_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$32)
     ON CONFLICT (market, event_key) DO UPDATE SET
       headline = $6, summary = $7, plan_name = $8, seller = $9, currency = $10, ongoing_minor = $11, period = $12, promo_minor = $13,
       promo_basis = $14, promo_months = $15, upfront_minor = $16, contract_months = $17, tax_included = $18, country = $19,
       new_subscribers_only = $20, student_only = $21, provider_plans = $24, terms_note = $25, benefits = $26, valid_from = $27,
       valid_until = $28, source_id = $29, source_url = $30, last_verified_at = $32, withdrawn_at = NULL`,
    [market, service.key, service.name, offer.offerType, key, item.headline, item.summary, offer.plan, offer.seller, offer.currency,
      offer.ongoingMinor, offer.period, offer.promo?.amountMinor ?? null, offer.promo?.basis ?? null, offer.promo?.months ?? null,
      offer.upfrontMinor, offer.contractMonths, offer.taxIncluded, offer.country, offer.newSubscribersOnly, offer.studentOnly,
      offer.provider?.kind ?? null, offer.provider?.key ?? null, offer.provider?.plans ?? [], offer.termsNote, JSON.stringify(offer.benefits),
      offer.validFrom, offer.validUntil, source.id, finalUrl, isFixture, now],
  );

  // The provider's own page now shows another regular price: that is an official price change.
  const before = previous?.ongoing_minor == null ? null : Number(previous.ongoing_minor);
  if (source.kind === "official" && offer.offerType === "direct" && offer.ongoingMinor && before && before !== offer.ongoingMinor && previous.currency === offer.currency) {
    const plan = [service.name, offer.plan].filter(Boolean).join(" ");
    const changeKey = `price|${key}|${before}|${offer.ongoingMinor}`.slice(0, 300);
    // Only the latest listed price stands.
    await db.query(
      "UPDATE feed_stories SET withdrawn_at = $4 WHERE market = $1 AND kind = 'price_change' AND starts_with(event_key, $2) AND event_key <> $3 AND withdrawn_at IS NULL",
      [market, `price|${key}|`, changeKey, now],
    );
    const [was, is] = [before, offer.ongoingMinor].map((minor) => formatMinorUnits(minor, offer.currency));
    await db.query(
      `INSERT INTO feed_stories (market, service_key, service_name, kind, event_key, headline, summary, what_changed, affected_plans,
         effective_on, source_id, source_url, is_fixture, first_published_at, last_verified_at)
       VALUES ($1,$2,$3,'price_change',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13)
       ON CONFLICT (market, event_key) DO UPDATE SET last_verified_at = $13, withdrawn_at = NULL`,
      [market, service.key, service.name, changeKey,
        `${plan} is now listed at ${is}`.slice(0, 160),
        `The provider's page listed ${was} before. It does not say when existing members move to the new price.`,
        `The listed price went from ${was} to ${is}.`, offer.plan ? [offer.plan] : [], item.effectiveOn, source.id, finalUrl, isFixture, now],
    );
  }
}

/** Runs today's discovery for every service. Safe to repeat and to start twice. */
export async function runFeedDiscovery(
  pool: Pool,
  providers: FeedProviders,
  config: FeedConfig,
  options: { now?: Date; logger?: FeedLogger; wait?: (ms: number) => Promise<void> } = {},
): Promise<FeedRunSummary> {
  const now = options.now ?? new Date();
  const wait = options.wait ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const { date } = feedRunDate(now, config);
  await syncRegistry(pool, providers, config.market);

  // Limits are per day, so work already done by an earlier attempt today counts.
  const { rows: [spent] } = await pool.query<{ searches: number; fetches: number; modelCalls: number }>(
    `SELECT COALESCE(sum(searches),0)::int AS searches, COALESCE(sum(fetches),0)::int AS fetches, COALESCE(sum(model_calls),0)::int AS "modelCalls"
     FROM feed_runs WHERE run_date = $1 AND market = $2`,
    [date, config.market],
  );
  const budget = { ...noCounters(), ...spent };
  const pages = new Map<string, FetchedPage>();
  const summary: FeedRunSummary = { runDate: date, services: [], searches: 0, fetches: 0, modelCalls: 0, inputTokens: 0, outputTokens: 0 };

  const model: ModelState = { refused: false };
  for (const [index, service] of providers.services.entries()) {
    const runId = await claimRun(pool, { date, market: config.market, service: service.key }, config, now);
    if (!runId) {
      summary.services.push({ service: service.key, status: "skipped", published: 0, queued: 0 });
      continue;
    }
    // What one service does not use stays for the ones after it.
    const share = Math.ceil((config.maxModelCalls - budget.modelCalls) / (providers.services.length - index));
    const run = new Run(pool, providers, config, budget, pages, now, wait, model, share,
      (failure) => options.logger?.({ event: "feed_model_failed", service: service.key, ...failure }));
    let status: "succeeded" | "partial" | "failed" = "failed";
    let errorCode: string | null = null;
    try {
      status = await run.service(service);
      if (status !== "succeeded") errorCode = status === "failed" ? "no_source_read" : "some_steps_failed";
    } catch (error) {
      errorCode = error instanceof Error ? error.name.slice(0, 64) : "unknown";
    }
    const { used } = run;
    await pool.query(
      `UPDATE feed_runs SET status = $2, searches = searches + $3, fetches = fetches + $4, model_calls = model_calls + $5,
         input_tokens = input_tokens + $6, output_tokens = output_tokens + $7, published = published + $8, queued = queued + $9,
         error_code = $10, lease_until = NULL, finished_at = now()
       WHERE id = $1`,
      [runId, status, used.searches, used.fetches, used.modelCalls, used.inputTokens, used.outputTokens, used.published, used.queued, errorCode],
    );
    summary.services.push({ service: service.key, status, published: used.published, queued: used.queued });
    for (const kind of ["searches", "fetches", "modelCalls", "inputTokens", "outputTokens"] as const) summary[kind] += used[kind];
    options.logger?.({ event: "feed_service_run", service: service.key, status, errorCode, ...used });
  }
  return summary;
}
