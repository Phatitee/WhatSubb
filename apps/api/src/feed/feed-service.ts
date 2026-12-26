import { BadRequestException, HttpException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { Pool } from "pg";
import {
  isActiveBill,
  isValidBillingDate,
  isValidMinorAmount,
  money,
  monthlyAverageMinorUnits,
  type Bill,
} from "../../../../lib/bills";
import { getNextDueDate, shiftCalendarDays, shiftCalendarMonths } from "../../../../lib/cycles";
import { rangeEntries } from "../../../../lib/dashboard";
import { normalizeMerchantKey } from "../../../../lib/discovery";
import {
  combineSavings,
  compareBenefits,
  detectPriceIncrease,
  evaluateEligibility,
  FEED_PRIORITY,
  matchServiceKey,
  offerStatus,
  rankFeed,
  type ConfirmedCharge,
  type Eligibility,
  type FeedFilter,
  type FeedProfile,
  type FeedTab,
  type PlanBenefits,
  type PriceIncrease,
  type ProviderKind,
} from "../../../../lib/feed";
import {
  FEED_COUNTRIES,
  FEED_SERVICES,
  FIXTURE_INTERNET_PROVIDERS,
  FIXTURE_SERVICES,
  INTERNET_PROVIDERS,
  MEMBERSHIPS,
  MOBILE_PROVIDERS,
} from "../../../../lib/feed-catalog";
import type { OfferType, SourceKind } from "../../../../lib/feed-extract";
import type {
  FeedItem,
  FeedItemDetail,
  FeedPage,
  FeedPreferenceOptions,
  FeedPreferences,
  FeedQuestion,
  ScenarioRequest,
  ScenarioResponse,
} from "../../../../lib/feed-view";
import { compareOffer, previewScenario, type OfferComparison, type OfferTerms } from "../../../../lib/scenario";
import { formatDate as formatLocaleDate, formatMoney as formatLocaleMoney, isLocale, type Locale } from "../../../../lib/i18n";
import { accountBill, type TrackerBill } from "../../../../lib/tracker-api";
import { todayInTimeZone } from "../reminders";
import { API_OPTIONS, type ApiOptions, transaction } from "../shared";
import { listOwnedSubscriptions, loadOwnedSubscription, type SubscriptionRow } from "../tracker";
import { FEED_DEFAULTS, isProduction } from "./config";

// Reads stored stories and offers and works out what they mean for one account. It never searches
// the web or calls a model, and account data never leaves the response of its own account.

type StoryRow = {
  id: string; serviceKey: string; serviceName: string; kind: "news" | "plan_change" | "price_change";
  headline: string; summary: string; whatChanged: string | null; affectedPlans: string[];
  benefitsBefore: PlanBenefits | null; benefitsAfter: PlanBenefits | null; publishedOn: string | null; effectiveOn: string | null;
  sourceName: string; sourceKind: SourceKind; sourceUrl: string; isFixture: boolean; withdrawn: boolean;
  firstPublishedAt: Date; lastVerifiedAt: Date; lastCheckedAt: Date | null;
};

type OfferRow = {
  id: string; serviceKey: string; serviceName: string; offerType: OfferType; headline: string; summary: string;
  planName: string | null; seller: string; currency: Bill["currency"]; ongoingMinor: number | null; period: "monthly" | "annual" | null;
  promoMinor: number | null; promoBasis: "total" | "per_month" | null; promoMonths: number | null; upfrontMinor: number | null;
  contractMonths: number | null; taxIncluded: boolean | null; country: string | null; newSubscribersOnly: boolean | null; studentOnly: boolean;
  providerKind: ProviderKind | null; providerKey: string | null; providerPlans: string[]; termsNote: string | null; benefits: PlanBenefits;
  validFrom: string | null; validUntil: string | null; sourceName: string; sourceKind: SourceKind; sourceUrl: string; isFixture: boolean;
  withdrawn: boolean; firstPublishedAt: Date; lastVerifiedAt: Date; lastCheckedAt: Date | null;
};

type Tracked = { bill: TrackerBill; serviceKey: string | null; plan: string | null; planChangedAt: string | null };
type Ranked = { item: FeedItem; id: string; priority: number; date: string | null; publishedOn: string | null };

type Context = {
  now: Date;
  today: string;
  marketToday: string;
  locale: Locale;
  profile: FeedProfile;
  tracked: Tracked[];
  charges: Map<string, ConfirmedCharge[]>;
  states: Map<string, { savedAt: Date | null; hiddenAt: Date | null }>;
  stories: StoryRow[];
  offers: OfferRow[];
};

export type FeedAccount = { id: string; timezone: string; locale?: Locale | null };

const HOUR = 3_600_000;
const STALE_AFTER = 48 * HOUR;
/** An offer nobody could confirm for a week is no longer recommended or linked. */
const WITHHOLD_AFTER = 7 * 24 * HOUR;
const NEWS_DAYS = 120;
const CHANGE_DAYS = 60;

const longDate = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" });
const spoken = (iso: string, locale: Locale = "en") =>
  locale === "th"
    ? formatLocaleDate(iso, "th", { day: "numeric", month: "long", year: "numeric" })
    : longDate.format(new Date(iso + "T00:00:00Z"));
const isoDate = (value: Date) => value.toISOString().slice(0, 10);
const price = (minor: number, currency: string, locale: Locale = "en") =>
  locale === "th" && (currency === "THB" || currency === "USD")
    ? formatLocaleMoney(minor, currency, "th")
    : money(minor / 100, currency);
const same = (a: string, b: string) => normalizeMerchantKey(a) === normalizeMerchantKey(b);

const PROVIDERS = [...MOBILE_PROVIDERS, ...INTERNET_PROVIDERS, ...MEMBERSHIPS, ...FIXTURE_INTERNET_PROVIDERS];
const providerName = (key: string) => PROVIDERS.find((p) => p.key === key)?.name ?? key;

const COUNTRY_NAMES_TH: Record<string, string> = {
  TH: "ประเทศไทย",
  JP: "ญี่ปุ่น",
  MY: "มาเลเซีย",
  SG: "สิงคโปร์",
  US: "สหรัฐอเมริกา",
};

const perCycle = (bill: Bill, locale: Locale = "en") => {
  if (locale === "th") {
    return bill.cycle === "monthly"
      ? "ต่อเดือน"
      : bill.cycle === "annual"
        ? "ต่อปี"
        : bill.cycle === "weekly"
          ? "ต่อสัปดาห์"
          : "ต่อรอบ";
  }
  return bill.cycle === "monthly" ? "a month" : bill.cycle === "annual" ? "a year" : bill.cycle === "weekly" ? "a week" : "each time";
};

const offerTerms = (o: OfferRow): OfferTerms => ({
  currency: o.currency,
  ongoingMinor: o.ongoingMinor,
  period: o.period,
  promo: o.promoMinor !== null && o.promoBasis && o.promoMonths ? { amountMinor: o.promoMinor, basis: o.promoBasis, months: o.promoMonths } : null,
  upfrontMinor: o.upfrontMinor,
  contractMonths: o.contractMonths,
  taxIncluded: o.taxIncluded,
});

/** A service that comes at no extra cost with a plan the customer already pays for. */
const isIncludedBenefit = (o: OfferRow) => o.offerType === "bundle" && o.providerKey !== null && o.ongoingMinor === 0;

function conditionsOf(o: OfferRow, locale: Locale = "en"): string[] {
  const conditions: string[] = [];
  if (locale === "th") {
    if (o.newSubscribersOnly) conditions.push("สมาชิกใหม่เท่านั้น");
    if (o.studentOnly) conditions.push("สำหรับนักศึกษาเท่านั้น");
    if (o.providerKey) {
      conditions.push(
        `ลูกค้า ${providerName(o.providerKey)}${o.providerPlans.length ? ` (${o.providerPlans.join(" หรือ ")})` : ""}`,
      );
    }
    if (o.contractMonths) conditions.push(`สัญญา ${o.contractMonths} เดือน`);
    return conditions;
  }
  if (o.newSubscribersOnly) conditions.push("New members only");
  if (o.studentOnly) conditions.push("Students only");
  if (o.providerKey) conditions.push(`${providerName(o.providerKey)} customers${o.providerPlans.length ? ` (${o.providerPlans.join(" or ")})` : ""}`);
  if (o.contractMonths) conditions.push(`${o.contractMonths}-month contract`);
  return conditions;
}

const REASONS: Record<Locale, Record<Eligibility["reasons"][number], string>> = {
  en: {
    country: "This offer is for another country.",
    current_subscriber: "This offer is for new members, and you already track this service.",
    past_subscriber: "This offer is for new members, and you said you were a member before.",
    provider: "This offer is for customers of another provider.",
    plan: "This offer needs another plan from your provider.",
    not_student: "This offer is for students.",
  },
  th: {
    country: "ข้อเสนอนี้สำหรับประเทศอื่น",
    current_subscriber: "ข้อเสนอนี้สำหรับสมาชิกใหม่ แต่คุณติดตามบริการนี้อยู่แล้ว",
    past_subscriber: "ข้อเสนอนี้สำหรับสมาชิกใหม่ และคุณระบุว่าเคยเป็นสมาชิกมาก่อน",
    provider: "ข้อเสนอนี้สำหรับลูกค้าของผู้ให้บริการรายอื่น",
    plan: "ข้อเสนอนี้ต้องใช้แพ็กเกจอื่นของผู้ให้บริการของคุณ",
    not_student: "ข้อเสนอนี้สำหรับนักเรียน/นักศึกษาเท่านั้น",
  },
};

@Injectable()
export class FeedService {
  constructor(@Inject(API_OPTIONS) private readonly options: ApiOptions) {}

  private get pool(): Pool {
    return this.options.pool;
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  private get samples(): boolean {
    return !isProduction();
  }

  async preferences(accountId: string): Promise<FeedPreferences> {
    const { rows: [row] } = await this.pool.query<Omit<FeedPreferences, "answered">>(
      `SELECT country, mobile_provider AS "mobileProvider", internet_provider AS "internetProvider", internet_plan AS "internetPlan",
              internet_monthly_minor::float8 AS "internetMonthlyMinor", memberships, student, prior_services AS "priorServices"
       FROM feed_preferences WHERE account_id = $1`,
      [accountId],
    );
    if (row) return { ...row, answered: true };
    return {
      country: FEED_DEFAULTS.market, mobileProvider: null, internetProvider: null, internetPlan: null, internetMonthlyMinor: null,
      memberships: [], student: null, priorServices: {}, answered: false,
    };
  }

  preferenceOptions(): FeedPreferenceOptions {
    return {
      countries: FEED_COUNTRIES,
      mobile: MOBILE_PROVIDERS,
      internet: this.samples ? [...INTERNET_PROVIDERS, ...FIXTURE_INTERNET_PROVIDERS] : INTERNET_PROVIDERS,
      memberships: MEMBERSHIPS,
    };
  }

  async updatePreferences(accountId: string, body: Record<string, unknown>): Promise<FeedPreferences> {
    const options = this.preferenceOptions();
    const bad = (name: string) => new BadRequestException(`Invalid ${name}`);
    const choice = (name: string, allowed: readonly { key: string }[], value: unknown): string | null => {
      if (value === null) return null;
      if (typeof value !== "string" || (value !== "none" && value !== "other" && !allowed.some((o) => o.key === value))) throw bad(name);
      return value;
    };
    return transaction(this.pool, async (db) => {
      await db.query("INSERT INTO feed_preferences (account_id) VALUES ($1) ON CONFLICT DO NOTHING", [accountId]);
      const { rows: [current] } = await db.query<Omit<FeedPreferences, "answered">>(
        `SELECT country, mobile_provider AS "mobileProvider", internet_provider AS "internetProvider", internet_plan AS "internetPlan",
                internet_monthly_minor::float8 AS "internetMonthlyMinor", memberships, student, prior_services AS "priorServices"
         FROM feed_preferences WHERE account_id = $1 FOR UPDATE`,
        [accountId],
      );
      const next = { ...current };
      if (body.country !== undefined) {
        if (!options.countries.some((c) => c.key === body.country)) throw bad("country");
        next.country = body.country as string;
      }
      if (body.mobileProvider !== undefined) next.mobileProvider = choice("mobileProvider", options.mobile, body.mobileProvider);
      if (body.internetProvider !== undefined) {
        const provider = choice("internetProvider", options.internet, body.internetProvider);
        // The plan and its price belong to one provider.
        if (provider !== next.internetProvider) Object.assign(next, { internetPlan: null, internetMonthlyMinor: null });
        next.internetProvider = provider;
      }
      if (body.internetPlan !== undefined) {
        const plan = typeof body.internetPlan === "string" ? body.internetPlan.normalize("NFC").replace(/\s+/g, " ").trim() : body.internetPlan;
        if (plan !== null && (typeof plan !== "string" || !plan || plan.length > 120 || plan.includes("\0"))) throw bad("internetPlan");
        next.internetPlan = plan;
      }
      if (body.internetMonthlyMinor !== undefined) {
        if (body.internetMonthlyMinor !== null && !isValidMinorAmount(body.internetMonthlyMinor)) throw bad("internetMonthlyMinor");
        next.internetMonthlyMinor = body.internetMonthlyMinor as number | null;
      }
      if (body.memberships !== undefined) {
        const list = body.memberships;
        if (!Array.isArray(list) || !list.every((m) => options.memberships.some((o) => o.key === m))) throw bad("memberships");
        next.memberships = [...new Set(list as string[])];
      }
      if (body.student !== undefined) {
        if (body.student !== null && typeof body.student !== "boolean") throw bad("student");
        next.student = body.student as boolean | null;
      }
      if (body.priorServices !== undefined) {
        const answers = body.priorServices;
        if (!answers || typeof answers !== "object" || Array.isArray(answers) || Object.keys(answers).length > 50) throw bad("priorServices");
        next.priorServices = { ...next.priorServices };
        for (const [key, value] of Object.entries(answers)) {
          if (!/^[a-z0-9]{1,60}$/.test(key) || (value !== null && typeof value !== "boolean")) throw bad("priorServices");
          if (value === null) delete next.priorServices[key];
          else next.priorServices[key] = value;
        }
      }
      await db.query(
        `UPDATE feed_preferences SET country = $2, mobile_provider = $3, internet_provider = $4, internet_plan = $5,
           internet_monthly_minor = $6, memberships = $7, student = $8, prior_services = $9, updated_at = $10 WHERE account_id = $1`,
        [accountId, next.country, next.mobileProvider, next.internetProvider, next.internetPlan, next.internetMonthlyMinor,
          next.memberships, next.student, JSON.stringify(next.priorServices), this.now()],
      );
      return { ...next, answered: true };
    });
  }

  private serviceKeys(rows: readonly { serviceKey: string }[] = []): string[] {
    return [...new Set([...FEED_SERVICES, ...(this.samples ? FIXTURE_SERVICES : [])].map((s) => s.key).concat(rows.map((r) => r.serviceKey)))];
  }

  /** Saves the plan the user confirmed for a bill. It never touches the bill itself. */
  async confirmPlan(accountId: string, subscriptionId: string, planName: string | null) {
    await transaction(this.pool, async (db) => {
      const bill = await loadOwnedSubscription(db, accountId, subscriptionId, true);
      if (planName === null) {
        await db.query("DELETE FROM feed_plan_matches WHERE account_id = $1 AND subscription_id = $2", [accountId, subscriptionId]);
        return;
      }
      const serviceKey = matchServiceKey(bill, this.serviceKeys());
      if (!serviceKey) throw new BadRequestException({ error: "unknown_service", message: "Feed does not follow this service." });
      const { rows: [previous] } = await db.query<{ planName: string }>(
        `SELECT plan_name AS "planName" FROM feed_plan_matches WHERE account_id = $1 AND subscription_id = $2`,
        [accountId, subscriptionId],
      );
      const changed = previous !== undefined && !same(previous.planName, planName);
      await db.query(
        `INSERT INTO feed_plan_matches AS m (account_id, subscription_id, service_key, plan_name, confirmed_at)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (account_id, subscription_id) DO UPDATE SET service_key = $3, plan_name = $4, confirmed_at = $5,
           plan_changed_at = CASE WHEN $6 THEN $5 ELSE m.plan_changed_at END`,
        [accountId, subscriptionId, serviceKey, planName, this.now(), changed],
      );
    });
  }

  async setItemState(accountId: string, itemId: string, field: "saved_at" | "hidden_at", on: boolean) {
    if (on) {
      // Only an item this account can see may be saved or hidden.
      await this.requireItem(accountId, itemId);
      await this.pool.query(
        `INSERT INTO feed_item_states AS s (account_id, item_id, ${field}) VALUES ($1,$2,$3)
         ON CONFLICT (account_id, item_id) DO UPDATE SET ${field} = COALESCE(s.${field}, $3)`,
        [accountId, itemId, this.now()],
      );
      return;
    }
    const other = field === "saved_at" ? "hidden_at" : "saved_at";
    await transaction(this.pool, async (db) => {
      await db.query(`DELETE FROM feed_item_states WHERE account_id = $1 AND item_id = $2 AND ${other} IS NULL`, [accountId, itemId]);
      await db.query(`UPDATE feed_item_states SET ${field} = NULL WHERE account_id = $1 AND item_id = $2`, [accountId, itemId]);
    });
  }

  async showHiddenAgain(accountId: string) {
    await transaction(this.pool, async (db) => {
      await db.query("DELETE FROM feed_item_states WHERE account_id = $1 AND saved_at IS NULL", [accountId]);
      await db.query("UPDATE feed_item_states SET hidden_at = NULL WHERE account_id = $1", [accountId]);
    });
  }

  private async requireItem(accountId: string, itemId: string) {
    const [, kind, id] = itemId.match(/^(story|offer|increase|whatif)-([0-9a-f-]{36})$/) ?? [];
    const sql: Record<string, [string, unknown[]]> = {
      story: ["SELECT 1 FROM feed_stories WHERE id = $1 AND (NOT is_fixture OR $2)", [id, this.samples]],
      offer: ["SELECT 1 FROM feed_offers WHERE id = $1 AND (NOT is_fixture OR $2)", [id, this.samples]],
      increase: ["SELECT 1 FROM payments WHERE id = $1 AND account_id = $2", [id, accountId]],
      whatif: ["SELECT 1 FROM subscriptions WHERE id = $1 AND account_id = $2", [id, accountId]],
    };
    if (!kind || !(await this.pool.query(...sql[kind])).rowCount) throw new NotFoundException();
  }

  private async context(account: FeedAccount): Promise<Context> {
    const now = this.now();
    const preferences = await this.preferences(account.id);
    const market = preferences.country;
    const [subscriptions, plans, states, stories, offers, payments, refunds] = await Promise.all([
      listOwnedSubscriptions(this.pool, account.id),
      this.pool.query<{ subscriptionId: string; planName: string; planChangedAt: Date | null }>(
        `SELECT subscription_id AS "subscriptionId", plan_name AS "planName", plan_changed_at AS "planChangedAt" FROM feed_plan_matches WHERE account_id = $1`,
        [account.id],
      ),
      this.pool.query<{ itemId: string; savedAt: Date | null; hiddenAt: Date | null }>(
        `SELECT item_id AS "itemId", saved_at AS "savedAt", hidden_at AS "hiddenAt" FROM feed_item_states WHERE account_id = $1`,
        [account.id],
      ),
      this.pool.query<StoryRow>(
        `SELECT t.id, t.service_key AS "serviceKey", t.service_name AS "serviceName", t.kind, t.headline, t.summary, t.what_changed AS "whatChanged",
                t.affected_plans AS "affectedPlans", t.benefits_before AS "benefitsBefore", t.benefits_after AS "benefitsAfter",
                t.published_on::text AS "publishedOn", t.effective_on::text AS "effectiveOn", s.publisher AS "sourceName", s.kind AS "sourceKind",
                t.source_url AS "sourceUrl", t.is_fixture AS "isFixture", t.withdrawn_at IS NOT NULL AS withdrawn,
                t.first_published_at AS "firstPublishedAt", t.last_verified_at AS "lastVerifiedAt", s.last_checked_at AS "lastCheckedAt"
         FROM feed_stories t JOIN feed_sources s ON s.id = t.source_id
         WHERE (NOT t.is_fixture OR $2) AND (t.market = $1 OR 'story-' || t.id IN (SELECT item_id FROM feed_item_states WHERE account_id = $3 AND saved_at IS NOT NULL))
         ORDER BY t.first_published_at DESC, t.id LIMIT 500`,
        [market, this.samples, account.id],
      ),
      this.pool.query<OfferRow>(
        `SELECT o.id, o.service_key AS "serviceKey", o.service_name AS "serviceName", o.offer_type AS "offerType", o.headline, o.summary,
                o.plan_name AS "planName", o.seller, o.currency, o.ongoing_minor::float8 AS "ongoingMinor", o.period, o.promo_minor::float8 AS "promoMinor",
                o.promo_basis AS "promoBasis", o.promo_months AS "promoMonths", o.upfront_minor::float8 AS "upfrontMinor", o.contract_months AS "contractMonths",
                o.tax_included AS "taxIncluded", o.country, o.new_subscribers_only AS "newSubscribersOnly", o.student_only AS "studentOnly",
                o.provider_kind AS "providerKind", o.provider_key AS "providerKey", o.provider_plans AS "providerPlans", o.terms_note AS "termsNote", o.benefits,
                o.valid_from::text AS "validFrom", o.valid_until::text AS "validUntil", s.publisher AS "sourceName", s.kind AS "sourceKind",
                o.source_url AS "sourceUrl", o.is_fixture AS "isFixture", o.withdrawn_at IS NOT NULL AS withdrawn,
                o.first_published_at AS "firstPublishedAt", o.last_verified_at AS "lastVerifiedAt", s.last_checked_at AS "lastCheckedAt"
         FROM feed_offers o JOIN feed_sources s ON s.id = o.source_id
         WHERE (NOT o.is_fixture OR $2) AND (o.market = $1 OR 'offer-' || o.id IN (SELECT item_id FROM feed_item_states WHERE account_id = $3 AND saved_at IS NOT NULL))
         ORDER BY o.last_verified_at DESC, o.id LIMIT 500`,
        [market, this.samples, account.id],
      ),
      this.pool.query<{ id: string; subscriptionId: string; dueDate: string | null; paidOn: string; amountInMinorUnits: number; currency: Bill["currency"]; createdAt: Date }>(
        `SELECT id, subscription_id AS "subscriptionId", scheduled_due_date::text AS "dueDate", paid_on::text AS "paidOn",
                amount_in_minor_units::float8 AS "amountInMinorUnits", currency, created_at AS "createdAt"
         FROM (SELECT p.*, row_number() OVER (PARTITION BY subscription_id ORDER BY created_at DESC, id DESC) AS n FROM payments p WHERE account_id = $1) latest
         WHERE n <= 2 ORDER BY created_at DESC, id DESC`,
        [account.id],
      ),
      this.pool.query<{ subscriptionId: string | null; paymentId: string | null; merchantKey: string; occurredOn: string | null }>(
        `SELECT subscription_id AS "subscriptionId", payment_id AS "paymentId", merchant_key AS "merchantKey", occurred_on::text AS "occurredOn"
         FROM detection_sources WHERE account_id = $1 AND event_kind = 'refund'`,
        [account.id],
      ),
    ]);

    const keys = this.serviceKeys([...stories.rows, ...offers.rows]);
    const planByBill = new Map(plans.rows.map((p) => [p.subscriptionId, p]));
    const bills = subscriptions.map((row: SubscriptionRow) => accountBill(row));
    const priorServices = { ...preferences.priorServices };
    const tracked: Tracked[] = [];
    for (const bill of bills) {
      const serviceKey = matchServiceKey(bill, keys);
      if (!isActiveBill(bill)) {
        // A cancelled or expired bill is the user's own record of a past membership.
        if (serviceKey && (bill.status === "cancelled" || bill.status === "expired")) priorServices[serviceKey] = true;
        continue;
      }
      const plan = planByBill.get(bill.id);
      tracked.push({ bill, serviceKey, plan: plan?.planName ?? null, planChangedAt: plan?.planChangedAt?.toISOString() ?? null });
    }

    const charges = new Map<string, ConfirmedCharge[]>();
    for (const p of payments.rows) {
      const bill = bills.find((b) => b.id === p.subscriptionId);
      const merchant = bill && normalizeMerchantKey(bill.name);
      const refunded = refunds.rows.some((r) =>
        r.paymentId === p.id
        || ((r.subscriptionId === p.subscriptionId || (r.subscriptionId === null && r.merchantKey === merchant)) && (r.occurredOn === null || r.occurredOn >= p.paidOn)));
      const list = charges.get(p.subscriptionId) ?? [];
      list.push({ id: p.id, amountInMinorUnits: p.amountInMinorUnits, currency: p.currency, dueDate: p.dueDate, paidOn: p.paidOn, recordedAt: p.createdAt.toISOString(), refunded });
      charges.set(p.subscriptionId, list);
    }

    return {
      now,
      today: todayInTimeZone(now, account.timezone),
      marketToday: todayInTimeZone(now, FEED_DEFAULTS.timeZone),
      locale: isLocale(account.locale) ? account.locale : "en",
      profile: { ...preferences, priorServices },
      tracked,
      charges,
      states: new Map(states.rows.map((s) => [s.itemId, s])),
      stories: stories.rows,
      offers: offers.rows,
    };
  }

  private base(ctx: Context, id: string, row: { serviceKey: string; serviceName: string; isFixture: boolean; lastVerifiedAt: Date }) {
    const state = ctx.states.get(id);
    return {
      id,
      service: { key: row.serviceKey, name: row.serviceName, logo: null },
      stale: ctx.now.getTime() - row.lastVerifiedAt.getTime() > STALE_AFTER,
      sample: row.isFixture,
      saved: Boolean(state?.savedAt),
      hidden: Boolean(state?.hiddenAt),
    };
  }

  private trackedFor(ctx: Context, serviceKey: string): Tracked | null {
    return ctx.tracked.find((t) => t.serviceKey === serviceKey) ?? null;
  }

  private storyItem(ctx: Context, story: StoryRow, personal: boolean): FeedItem {
    const bill = personal ? this.trackedFor(ctx, story.serviceKey) : null;
    const needsPlan = Boolean(bill && !bill.plan && story.affectedPlans.length);
    return {
      ...this.base(ctx, `story-${story.id}`, story),
      service: { key: story.serviceKey, name: story.serviceName, logo: bill?.bill.logo ?? null },
      type: story.kind === "price_change" ? "official_price" : story.kind,
      category: "news",
      headline: story.headline,
      summary: story.summary,
      conditions: [],
      date: story.effectiveOn
        ? { kind: "effective", value: story.effectiveOn }
        : { kind: "published", value: story.publishedOn ?? isoDate(story.firstPublishedAt) },
      why: ctx.locale === "th"
        ? bill
          ? `คุณติดตาม ${bill.bill.name}${bill.plan ? ` และยืนยันแพ็กเกจ ${bill.plan} แล้ว` : ""}`
          : `${story.serviceName} เป็นบริการที่ฟีดติดตามใน${this.countryName(ctx)}`
        : bill
          ? `You track ${bill.bill.name}${bill.plan ? ` and confirmed the ${bill.plan} plan` : ""}.`
          : `${story.serviceName} is a service Feed follows in ${this.countryName(ctx)}.`,
      match: null,
      status: null,
      billId: bill?.bill.id ?? null,
      question: needsPlan ? "plan" : null,
    };
  }

  private countryName(ctx: Context) {
    if (ctx.locale === "th") {
      return COUNTRY_NAMES_TH[ctx.profile.country] ?? ctx.profile.country;
    }
    return FEED_COUNTRIES.find((c) => c.key === ctx.profile.country)?.name ?? ctx.profile.country;
  }

  /** The benefits of the plan the user confirmed, from the provider's own price list. */
  private planBenefits(ctx: Context, bill: Tracked): PlanBenefits | null {
    if (!bill.plan || !bill.serviceKey) return null;
    return ctx.offers.find((o) => o.serviceKey === bill.serviceKey && o.offerType === "direct" && o.planName && same(o.planName, bill.plan!))?.benefits ?? null;
  }

  /** Everything known about one offer for this account: who can take it, what it costs, what changes. */
  private assess(ctx: Context, offer: OfferRow) {
    const bill = this.trackedFor(ctx, offer.serviceKey);
    const included = isIncludedBenefit(offer);
    const eligibility = evaluateEligibility(
      {
        country: offer.country,
        newSubscribersOnly: offer.newSubscribersOnly,
        studentOnly: offer.studentOnly,
        provider: offer.providerKind && offer.providerKey ? { kind: offer.providerKind, key: offer.providerKey, plans: offer.providerPlans } : null,
      },
      ctx.profile,
      { serviceKey: offer.serviceKey, tracked: bill !== null },
    );
    const samePlan = Boolean(bill?.plan && offer.planName && same(bill.plan, offer.planName));
    const from = bill && this.planBenefits(ctx, bill);
    const benefits = from && !samePlan ? compareBenefits(from, offer.benefits, ctx.locale) : null;

    const items: { label: string; amountInMinorUnits: number; currency: Bill["currency"]; next12MonthsMinor?: number }[] = [];
    if (bill) items.push(this.currentCost(ctx, bill.bill));
    const replacesProvider = Boolean(offer.providerKind && !included);
    const providerCost = offer.providerKind === "internet" ? ctx.profile.internetMonthlyMinor : null;
    if (replacesProvider && providerCost !== null) {
      const label =
        ctx.locale === "th"
          ? `อินเทอร์เน็ตบ้าน ${providerName(offer.providerKey!)}`
          : `${providerName(offer.providerKey!)} home internet`;
      items.push({ label, amountInMinorUnits: providerCost, currency: "THB" });
    }
    let comparison: OfferComparison = compareOffer({ current: items, offer: offerTerms(offer), start: ctx.today }, ctx.locale);
    // Without the price of the plan a bundle replaces, a difference would be wrong, so none is shown.
    if (!bill || (replacesProvider && providerCost === null)) comparison = { ...comparison, monthlyDifference: null, difference12Months: null };

    const questions: FeedQuestion[] = eligibility.outcome === "ineligible" ? [] : eligibility.missing.filter((m) => m !== "offer_terms");
    if (eligibility.outcome !== "ineligible" && bill && replacesProvider && offer.providerKind === "internet" && providerCost === null
      && ctx.profile.internetProvider === offer.providerKey) questions.push("internet_price");
    if (eligibility.outcome !== "ineligible" && bill && !bill.plan && !included && offer.offerType !== "intro") questions.push("plan");
    const comparable = included || samePlan || Boolean(benefits?.equivalent);
    return {
      bill, included, eligibility, samePlan, benefits, items, comparison, questions,
      replaces: bill ? [bill.bill.id, ...(replacesProvider ? [offer.providerKind!] : [])] : [],
      /** An estimate that may be added up: eligible, comparable, and actually cheaper. */
      savings: eligibility.outcome === "eligible" && comparable && !benefits?.downgrade && (comparison.difference12Months ?? 0) > 0
        ? comparison.difference12Months!
        : null,
    };
  }

  private currentCost(ctx: Context, bill: TrackerBill) {
    const end = shiftCalendarMonths(ctx.today, 12);
    const entries = rangeEntries([bill], ctx.today, end);
    return {
      label: bill.name,
      amountInMinorUnits: monthlyAverageMinorUnits(bill),
      currency: bill.currency,
      // Without a due date there is no schedule, so the monthly average stands in for it.
      ...(getNextDueDate(bill, ctx.today) ? { next12MonthsMinor: entries.reduce((sum, e) => sum + (e.amountInMinorUnits ?? 0), 0) } : {}),
    };
  }

  private offerItem(ctx: Context, offer: OfferRow, personal: boolean): FeedItem {
    const a = personal ? this.assess(ctx, offer) : null;
    const status = offer.withdrawn ? "expired" : offerStatus(offer, ctx.marketToday);
    const included = isIncludedBenefit(offer);
    const held = offer.providerKind === "internet" && ctx.profile.internetProvider === offer.providerKey;
    const outcome = a?.eligibility.outcome ?? null;
    return {
      ...this.base(ctx, `offer-${offer.id}`, offer),
      service: { key: offer.serviceKey, name: offer.serviceName, logo: a?.bill?.bill.logo ?? null },
      type: included ? "included_benefit" : offer.offerType === "annual" ? "tip" : "offer",
      category: offer.offerType === "annual" ? "tips" : "deals",
      headline: offer.headline,
      summary: offer.summary,
      conditions: conditionsOf(offer, ctx.locale),
      date: offer.validUntil ? { kind: "until", value: offer.validUntil } : null,
      why: ctx.locale === "th"
        ? a?.bill
          ? included && held
            ? `คุณติดตาม ${a.bill.bill.name} และใช้ ${providerName(offer.providerKey!)} ซึ่งระบุว่ารวมบริการนี้ไว้ในแพ็กเกจ`
            : `คุณติดตาม ${a.bill.bill.name}`
          : personal && offer.providerKey && held
            ? `คุณใช้งาน ${providerName(offer.providerKey)}`
            : `${offer.serviceName} เป็นบริการที่ฟีดติดตามใน${this.countryName(ctx)}`
        : a?.bill
          ? included && held
            ? `You track ${a.bill.bill.name} and use ${providerName(offer.providerKey!)}, which lists it as included.`
            : `You track ${a.bill.bill.name}.`
          : personal && offer.providerKey && held
            ? `You use ${providerName(offer.providerKey)}.`
            : `${offer.serviceName} is a service Feed follows in ${this.countryName(ctx)}.`,
      match: outcome === "check" ? (included && held && a?.bill ? "possible_overlap" : "check") : outcome,
      status,
      billId: a?.bill?.bill.id ?? null,
      question: a?.questions[0] ?? null,
    };
  }

  private increases(ctx: Context): { tracked: Tracked; increase: PriceIncrease }[] {
    return ctx.tracked.flatMap((tracked) => {
      const increase = detectPriceIncrease(tracked.bill, ctx.charges.get(tracked.bill.id) ?? [], { planChangedAt: tracked.planChangedAt });
      return increase ? [{ tracked, increase }] : [];
    });
  }

  private billItem(ctx: Context, tracked: Tracked, id: string, rest: Pick<FeedItem, "type" | "headline" | "summary" | "date" | "why">): FeedItem {
    const { bill, serviceKey } = tracked;
    const state = ctx.states.get(id);
    return {
      id, ...rest, category: "insights", conditions: [],
      service: { key: serviceKey ?? "", name: bill.name, logo: bill.logo ?? null },
      match: null, status: null, stale: false, sample: false, saved: Boolean(state?.savedAt), hidden: Boolean(state?.hiddenAt),
      billId: bill.id, question: null,
    };
  }

  private increaseItem(ctx: Context, { tracked, increase }: { tracked: Tracked; increase: PriceIncrease }): FeedItem {
    const [was, is, more] = [increase.oldMinor, increase.newMinor, increase.deltaMinor].map((m) =>
      price(m, increase.currency, ctx.locale),
    );
    if (ctx.locale === "th") {
      return this.billItem(ctx, tracked, `increase-${increase.paymentId}`, {
        type: "bill_increase",
        headline: `บิล ${tracked.bill.name} ของคุณปรับราคาขึ้น`,
        summary: `คุณบันทึกยอดเดิม ${was} และยอดล่าสุด ${is} เพิ่มขึ้น ${more} ${perCycle(tracked.bill, "th")}`,
        date: { kind: "charged", value: increase.newDate },
        why: "รายการจ่าย 2 รอบติดกันที่คุณบันทึกไว้มีจำนวนเงินต่างกัน",
      });
    }
    return this.billItem(ctx, tracked, `increase-${increase.paymentId}`, {
      type: "bill_increase",
      headline: `Your ${tracked.bill.name} bill increased`,
      summary: `You recorded ${was}, then ${is}. That is ${more} more ${perCycle(tracked.bill, "en")}.`,
      date: { kind: "charged", value: increase.newDate },
      why: "Two payments you recorded, one billing period apart, have different amounts.",
    });
  }

  private whatIfItem(ctx: Context, tracked: Tracked): FeedItem {
    const due = getNextDueDate(tracked.bill, ctx.today);
    if (ctx.locale === "th") {
      return this.billItem(ctx, tracked, `whatif-${tracked.bill.id}`, {
        type: "what_if",
        headline: `ถ้าเปลี่ยนแพ็กเกจ ${tracked.bill.name} จะต่างกันแค่ไหน?`,
        summary: "เปรียบเทียบระหว่างใช้แพ็กเกจเดิม เปลี่ยนแพ็กเกจ หรือไม่ต่ออายุ บิลจริงของคุณจะไม่เปลี่ยนแปลง",
        date: due ? { kind: "due", value: due } : null,
        why: "นี่คือบิลสมาชิกที่ใกล้ถึงรอบต่ออายุถัดไปของคุณ",
      });
    }
    return this.billItem(ctx, tracked, `whatif-${tracked.bill.id}`, {
      type: "what_if",
      headline: `What if you changed ${tracked.bill.name}?`,
      summary: "Compare keeping it, switching plan and not renewing. Your real bill stays as it is.",
      date: due ? { kind: "due", value: due } : null,
      why: "This is your next subscription to renew.",
    });
  }

  private storyIsCurrent(ctx: Context, story: StoryRow): boolean {
    if (story.withdrawn) return false;
    const date = story.effectiveOn ?? story.publishedOn ?? isoDate(story.firstPublishedAt);
    return date >= shiftCalendarDays(ctx.marketToday, -NEWS_DAYS);
  }

  private offerIsCurrent(ctx: Context, offer: OfferRow): boolean {
    return !offer.withdrawn && offerStatus(offer, ctx.marketToday) !== "expired" && ctx.now.getTime() - offer.lastVerifiedAt.getTime() <= WITHHOLD_AFTER;
  }

  private explore(ctx: Context): Ranked[] {
    return [
      ...ctx.stories.filter((s) => this.storyIsCurrent(ctx, s)).map((s): Ranked => ({
        item: this.storyItem(ctx, s, false), id: s.id,
        priority: s.kind !== "news" ? FEED_PRIORITY.change : FEED_PRIORITY.news,
        date: s.kind !== "news" ? s.effectiveOn : null, publishedOn: s.publishedOn ?? isoDate(s.firstPublishedAt),
      })),
      ...ctx.offers.filter((o) => this.offerIsCurrent(ctx, o)).map((o): Ranked => ({
        item: this.offerItem(ctx, o, false), id: o.id, priority: FEED_PRIORITY.offer, date: o.validUntil, publishedOn: isoDate(o.firstPublishedAt),
      })),
    ];
  }

  private forYou(ctx: Context): { ranked: Ranked[]; savings: FeedPage["estimatedSavings"] } {
    const ranked: Ranked[] = [];
    const cutoff = shiftCalendarDays(ctx.today, -NEWS_DAYS);
    for (const entry of this.increases(ctx)) {
      if (entry.increase.newDate < cutoff) continue;
      ranked.push({ item: this.increaseItem(ctx, entry), id: entry.increase.paymentId, priority: FEED_PRIORITY.change, date: entry.increase.newDate, publishedOn: entry.increase.newDate });
    }
    for (const story of ctx.stories) {
      const tracked = this.trackedFor(ctx, story.serviceKey);
      if (!tracked || !this.storyIsCurrent(ctx, story)) continue;
      if (tracked.plan && story.affectedPlans.length && !story.affectedPlans.some((p) => same(p, tracked.plan!))) continue;
      const day = story.effectiveOn ?? story.publishedOn ?? isoDate(story.firstPublishedAt);
      const recentChange = story.kind !== "news" && day >= shiftCalendarDays(ctx.marketToday, -CHANGE_DAYS);
      ranked.push({
        item: this.storyItem(ctx, story, true), id: story.id, priority: recentChange ? FEED_PRIORITY.change : FEED_PRIORITY.news,
        date: recentChange ? story.effectiveOn : null, publishedOn: story.publishedOn ?? isoDate(story.firstPublishedAt),
      });
    }

    const cheaperPlans = new Map<string, { offer: OfferRow; rank: number }>();
    const savings: { id: string; savesMinor: number; replaces: string[]; currency: Bill["currency"] }[] = [];
    const push = (offer: OfferRow, priority: number) =>
      ranked.push({ item: this.offerItem(ctx, offer, true), id: offer.id, priority, date: offer.validUntil, publishedOn: isoDate(offer.firstPublishedAt) });
    for (const offer of ctx.offers) {
      if (!this.offerIsCurrent(ctx, offer)) continue;
      const a = this.assess(ctx, offer);
      if (a.eligibility.outcome === "ineligible") continue;
      if (a.savings) savings.push({ id: `offer-${offer.id}`, savesMinor: a.savings, replaces: a.replaces, currency: offer.currency });
      const saves = a.comparison.difference12Months;
      if (offer.offerType === "bundle") {
        const held = offer.providerKind === "mobile" ? ctx.profile.mobileProvider === offer.providerKey : ctx.profile.internetProvider === offer.providerKey;
        if (a.bill && a.included && held) push(offer, FEED_PRIORITY.overlap);
        else if (a.bill && (saves === null || saves > 0)) push(offer, a.savings ? FEED_PRIORITY.savings : FEED_PRIORITY.offer);
        else if (!a.bill && held && a.eligibility.outcome === "eligible") push(offer, FEED_PRIORITY.offer);
        continue;
      }
      if (!a.bill || a.samePlan && offer.offerType === "direct") continue;
      if (offer.offerType === "annual") {
        if (a.bill.bill.cycle === "monthly" && (saves ?? 0) > 0 && (a.samePlan || !a.bill.plan)) push(offer, a.savings ? FEED_PRIORITY.savings : FEED_PRIORITY.offer);
      } else if (offer.offerType === "student") {
        if ((saves ?? 0) > 0) push(offer, FEED_PRIORITY.offer);
      } else if ((saves ?? 0) > 0) {
        // One lower price per service: an equal plan first, otherwise the closest price.
        const rank = (a.benefits?.equivalent ? 0 : a.benefits?.downgrade ? 2e12 : 1e12) + (a.benefits?.equivalent ? -saves! : saves!);
        const best = cheaperPlans.get(offer.serviceKey);
        if (!best || rank < best.rank) cheaperPlans.set(offer.serviceKey, { offer, rank });
      }
    }
    for (const { offer } of cheaperPlans.values()) push(offer, savings.some((s) => s.id === `offer-${offer.id}`) ? FEED_PRIORITY.savings : FEED_PRIORITY.offer);

    const soon = shiftCalendarDays(ctx.today, 30);
    const next = ctx.tracked
      .filter((t) => (t.serviceKey || t.bill.category === "subscription") && !["one_time", "installments"].includes(t.bill.cycle))
      .map((t) => ({ t, due: getNextDueDate(t.bill, ctx.today) }))
      .filter((x): x is { t: Tracked; due: string } => x.due !== null && x.due >= ctx.today && x.due <= soon)
      .sort((a, b) => a.due.localeCompare(b.due) || a.t.bill.name.localeCompare(b.t.bill.name))[0];
    if (next) ranked.push({ item: this.whatIfItem(ctx, next.t), id: next.t.bill.id, priority: FEED_PRIORITY.offer, date: next.due, publishedOn: null });

    const visible = savings.filter((s) => !ctx.states.get(s.id)?.hiddenAt);
    const currency = visible[0]?.currency;
    const best = combineSavings(visible.filter((s) => s.currency === currency));
    return { ranked, savings: currency && best.totalMinor > 0 ? { currency, next12Months: best.totalMinor, itemIds: best.ids } : null };
  }

  private savedItems(ctx: Context): FeedItem[] {
    const saved = [...ctx.states].filter(([, s]) => s.savedAt).sort((a, b) => b[1].savedAt!.getTime() - a[1].savedAt!.getTime());
    return saved.flatMap(([id]) => this.itemById(ctx, id) ?? []);
  }

  private itemById(ctx: Context, id: string): FeedItem | null {
    const [kind, key] = [id.slice(0, id.indexOf("-")), id.slice(id.indexOf("-") + 1)];
    if (kind === "story") {
      const story = ctx.stories.find((s) => s.id === key);
      return story ? this.storyItem(ctx, story, true) : null;
    }
    if (kind === "offer") {
      const offer = ctx.offers.find((o) => o.id === key);
      return offer ? this.offerItem(ctx, offer, true) : null;
    }
    if (kind === "increase") {
      const entry = this.increases(ctx).find((e) => e.increase.paymentId === key);
      return entry ? this.increaseItem(ctx, entry) : null;
    }
    const tracked = kind === "whatif" ? ctx.tracked.find((t) => t.bill.id === key) : undefined;
    return tracked ? this.whatIfItem(ctx, tracked) : null;
  }

  async page(account: FeedAccount, query: { tab: FeedTab; filter: FeedFilter; cursor: string | null; limit: number }): Promise<FeedPage> {
    const ctx = await this.context(account);
    const { rows: [checks] } = await this.pool.query<{ checked: Date | null; ok: Date | null; sources: number }>(
      `SELECT max(last_checked_at) AS checked, max(last_ok_at) AS ok, count(*)::int AS sources
       FROM feed_sources WHERE market = $1 AND active AND (NOT is_fixture OR $2)`,
      [ctx.profile.country, this.samples],
    );
    let fallback: FeedPage["fallback"] = null;
    let savings: FeedPage["estimatedSavings"] = null;
    const inFilter = (item: FeedItem) => query.filter === "all" || item.category === query.filter;
    const visible = (ranked: Ranked[]) => rankFeed(ranked).map((r) => r.item).filter((item) => !item.hidden);
    let items: FeedItem[];
    if (query.tab === "saved") items = this.savedItems(ctx);
    else if (query.tab === "explore") items = visible(this.explore(ctx));
    else {
      const mine = this.forYou(ctx);
      items = visible(mine.ranked);
      savings = mine.savings;
      if (!items.length) {
        fallback = ctx.tracked.length ? "no_matches" : "no_bills";
        items = visible(this.explore(ctx));
      }
    }
    items = items.filter(inFilter);

    let start = 0;
    if (query.cursor) {
      const [offset, id] = Buffer.from(query.cursor, "base64url").toString("utf8").split("|");
      const index = items.findIndex((item) => item.id === id);
      // The list can change between pages. Go on after the last item seen, or from its old place.
      start = index >= 0 ? index + 1 : Number(offset);
      if (!Number.isSafeInteger(start) || start < 0 || !id) throw new BadRequestException("Invalid cursor");
    }
    const slice = items.slice(start, start + query.limit);
    const end = start + slice.length;
    return {
      tab: query.tab,
      fallback,
      items: slice,
      nextCursor: slice.length && end < items.length ? Buffer.from(`${end}|${slice[slice.length - 1].id}`).toString("base64url") : null,
      lastCheckedAt: checks.checked?.toISOString() ?? null,
      stale: checks.checked !== null && (checks.ok === null || ctx.now.getTime() - checks.ok.getTime() > STALE_AFTER),
      market: { key: ctx.profile.country, name: this.countryName(ctx), covered: ctx.profile.country === FEED_DEFAULTS.market || checks.sources > 0 },
      estimatedSavings: savings,
    };
  }

  async detail(account: FeedAccount, itemId: string): Promise<FeedItemDetail> {
    const ctx = await this.context(account);
    const item = this.itemById(ctx, itemId);
    if (!item) throw new NotFoundException();
    const tracked = item.billId ? ctx.tracked.find((t) => t.bill.id === item.billId) ?? null : null;
    const empty: FeedItemDetail = {
      ...item, whatChanged: null, affectedPlans: [], publishedOn: null, effectiveOn: null, source: null, lastCheckedAt: null, benefits: null,
      offer: null, comparison: null, increase: null, impact: null,
      bill: tracked && { id: tracked.bill.id, name: tracked.bill.name, plan: tracked.plan },
      questions: item.question ? [item.question] : [], reasons: [],
      planOptions: this.planOptions(ctx, item.service.key),
    };
    const key = itemId.slice(itemId.indexOf("-") + 1);

    const story = itemId.startsWith("story-") ? ctx.stories.find((s) => s.id === key) : undefined;
    if (story) {
      return {
        ...empty,
        whatChanged: story.whatChanged, affectedPlans: story.affectedPlans, publishedOn: story.publishedOn, effectiveOn: story.effectiveOn,
        source: { name: story.sourceName, url: story.sourceUrl, kind: story.sourceKind },
        lastCheckedAt: (story.lastCheckedAt ?? story.lastVerifiedAt).toISOString(),
        benefits: story.benefitsBefore && story.benefitsAfter ? compareBenefits(story.benefitsBefore, story.benefitsAfter, ctx.locale) : null,
        impact: this.storyImpact(ctx, story, tracked),
      };
    }

    const offer = itemId.startsWith("offer-") ? ctx.offers.find((o) => o.id === key) : undefined;
    if (offer) {
      const a = this.assess(ctx, offer);
      const open = item.status !== "expired" && ctx.now.getTime() - offer.lastVerifiedAt.getTime() <= WITHHOLD_AFTER;
      return {
        ...empty,
        source: { name: offer.sourceName, url: offer.sourceUrl, kind: offer.sourceKind },
        lastCheckedAt: (offer.lastCheckedAt ?? offer.lastVerifiedAt).toISOString(),
        benefits: a.benefits,
        offer: {
          ...offerTerms(offer), offerType: offer.offerType, plan: offer.planName, seller: offer.seller,
          newSubscribersOnly: offer.newSubscribersOnly, studentOnly: offer.studentOnly,
          provider: offer.providerKey ? { name: providerName(offer.providerKey), plans: offer.providerPlans } : null,
          termsNote: offer.termsNote, validFrom: offer.validFrom, validUntil: offer.validUntil,
          url: open ? offer.sourceUrl : null,
        },
        comparison: { ...a.comparison, items: a.items.map(({ label, amountInMinorUnits, currency }) => ({ label, amountInMinorUnits, currency })) },
        impact: this.offerImpact(ctx, offer, a),
        questions: a.questions,
        reasons: a.eligibility.reasons.map((r) => REASONS[ctx.locale][r]),
      };
    }

    const entry = itemId.startsWith("increase-") ? this.increases(ctx).find((e) => e.increase.paymentId === key) : undefined;
    if (entry) {
      const announcement = ctx.stories.find((s) =>
        !s.withdrawn && s.serviceKey === entry.tracked.serviceKey && s.kind === "price_change" && s.sourceKind === "official"
        && (!s.effectiveOn || s.effectiveOn <= entry.increase.newDate)
        && (!s.affectedPlans.length || (entry.tracked.plan !== null && s.affectedPlans.some((p) => same(p, entry.tracked.plan!)))));
      return {
        ...empty,
        increase: { ...entry.increase, announcement: announcement ? { id: `story-${announcement.id}`, headline: announcement.headline } : null },
        impact: ctx.locale === "th"
          ? announcement
            ? `${announcement.sourceName} ประกาศปรับราคาซึ่งอาจเป็นสาเหตุของยอดนี้`
            : "เปรียบเทียบจากประวัติการจ่ายที่คุณบันทึกไว้เอง ไม่ได้ระบุสาเหตุที่ยอดเปลี่ยน"
          : announcement
            ? `${announcement.sourceName} announced a price change that may explain this.`
            : "This compares your own records. It does not show why the amount changed.",
      };
    }
    return empty;
  }

  private planOptions(ctx: Context, serviceKey: string): string[] {
    const names = ctx.offers.filter((o) => o.serviceKey === serviceKey && !o.withdrawn).flatMap((o) => o.planName ?? [])
      .concat(ctx.stories.filter((s) => s.serviceKey === serviceKey).flatMap((s) => s.affectedPlans));
    return names.filter((name, index) => names.findIndex((other) => same(other, name)) === index).sort().slice(0, 12);
  }

  private storyImpact(ctx: Context, story: StoryRow, tracked: Tracked | null): string | null {
    if (!tracked) return null;
    if (ctx.locale === "th") {
      if (!story.affectedPlans.length) return `คุณติดตาม ${tracked.bill.name} อยู่ แต่แหล่งข้อมูลไม่ได้ระบุชื่อแพ็กเกจที่ได้รับผลกระทบ`;
      if (!tracked.plan) return `มีผลกับแพ็กเกจ ${story.affectedPlans.join(", ")} ยืนยันแพ็กเกจของคุณเพื่อดูว่ากระทบกับคุณหรือไม่`;
      if (!story.affectedPlans.some((p) => same(p, tracked.plan!))) return `คุณยืนยันแพ็กเกจ ${tracked.plan} ซึ่งไม่อยู่ในรายการที่ได้รับผลกระทบ`;
      if (!story.effectiveOn) return `แพ็กเกจ ${tracked.plan} ของคุณได้รับผลกระทบ แต่แหล่งข้อมูลไม่ได้ระบุวันที่มีผล`;
      return story.effectiveOn > ctx.today
        ? `แพ็กเกจ ${tracked.plan} ของคุณจะได้รับผลกระทบตั้งแต่วันที่ ${spoken(story.effectiveOn, "th")}`
        : `แพ็กเกจ ${tracked.plan} ของคุณได้รับผลกระทบมาตั้งแต่วันที่ ${spoken(story.effectiveOn, "th")}`;
    }
    if (!story.affectedPlans.length) return `You track ${tracked.bill.name}. The source does not name the plans it affects.`;
    if (!tracked.plan) return `It affects ${story.affectedPlans.join(", ")}. Confirm your plan to see whether that includes you.`;
    if (!story.affectedPlans.some((p) => same(p, tracked.plan!))) return `You confirmed the ${tracked.plan} plan, which is not listed as affected.`;
    if (!story.effectiveOn) return `Your ${tracked.plan} plan is affected. The source does not give a date.`;
    return story.effectiveOn > ctx.today
      ? `Your ${tracked.plan} plan is affected from ${spoken(story.effectiveOn, "en")}.`
      : `Your ${tracked.plan} plan has been affected since ${spoken(story.effectiveOn, "en")}.`;
  }

  private offerImpact(ctx: Context, offer: OfferRow, a: ReturnType<FeedService["assess"]>): string | null {
    if (a.eligibility.outcome === "ineligible" || !a.bill) return null;
    const { monthlyDifference: monthly, missing } = a.comparison;
    if (ctx.locale === "th") {
      if (a.included) {
        return a.eligibility.outcome === "eligible"
          ? `คุณอาจกำลังจ่ายค่า ${a.bill.bill.name} ซ้ำซ้อน เพราะ ${providerName(offer.providerKey!)} ระบุว่ารวมอยู่ในแพ็กเกจของคุณแล้ว`
          : `หากแพ็กเกจ ${providerName(offer.providerKey!)} ของคุณรวมบริการนี้อยู่ คุณอาจกำลังจ่ายค่า ${a.bill.bill.name} ซ้ำซ้อน`;
      }
      if (monthly === null) return null;
      const amount = price(Math.abs(monthly), offer.currency, "th");
      const fees = missing.includes("upfront_fees") ? " (ยังไม่รวมค่าธรรมเนียมเพิ่มเติม)" : "";
      if (monthly === 0) return "ค่าใช้จ่ายเฉลี่ยต่อเดือนเท่าเดิม";
      if (monthly < 0) return `แพงกว่าที่จ่ายอยู่ตอนนี้ประมาณ ${amount} ต่อเดือน${fees}`;
      if (a.benefits?.downgrade) return `ถูกกว่าประมาณ ${amount} ต่อเดือน${fees} แต่สิทธิ์บางอย่างจะลดลง`;
      if (!a.samePlan && !a.benefits) return `ถูกกว่าบิลปัจจุบันของคุณประมาณ ${amount} ต่อเดือน${fees} ยืนยันแพ็กเกจของคุณเพื่อเทียบสิทธิ์ที่ได้รับ`;
      return `ประหยัดได้ประมาณ ${amount} ต่อเดือน${fees}`;
    }
    if (a.included) {
      return a.eligibility.outcome === "eligible"
        ? `You may be paying for ${a.bill.bill.name} twice: ${providerName(offer.providerKey!)} lists it as included in your plan.`
        : `If your ${providerName(offer.providerKey!)} plan includes it, you could be paying for ${a.bill.bill.name} twice.`;
    }
    if (monthly === null) return null;
    const amount = price(Math.abs(monthly), offer.currency, "en");
    const fees = missing.includes("upfront_fees") ? " before any extra fees" : "";
    if (monthly === 0) return "The monthly cost is the same.";
    if (monthly < 0) return `This costs about ${amount} more a month than you pay now${fees}.`;
    if (a.benefits?.downgrade) return `This costs about ${amount} less a month${fees}, and you would give something up.`;
    if (!a.samePlan && !a.benefits) return `This costs about ${amount} less a month than your bill${fees}. Confirm your plan to compare what you get.`;
    return `Estimated ${amount} less a month${fees}.`;
  }

  /** Reads one bill and answers what each choice would cost. Nothing is written. */
  async preview(account: FeedAccount, request: ScenarioRequest): Promise<ScenarioResponse> {
    const ctx = await this.context(account);
    const tracked = ctx.tracked.find((t) => t.bill.id === request.subscriptionId);
    if (!tracked) throw new NotFoundException();
    if (!getNextDueDate(tracked.bill, ctx.today) && tracked.bill.cycle !== "custom_dates")
      throw new HttpException({ error: "no_due_date", message: "Add a due date to this bill first." }, 409);
    let target: OfferTerms | undefined;
    let chosen: ScenarioResponse["offer"] = null;
    if (request.offerId) {
      const offer = ctx.offers.find((o) => `offer-${o.id}` === request.offerId);
      if (!offer) throw new NotFoundException();
      // A bundle also replaces another plan, which one bill cannot show. Its own comparison does.
      if (offer.providerKind && !isIncludedBenefit(offer)) throw new BadRequestException({ error: "compare_only", message: "Compare this bundle from its card." });
      const a = this.assess(ctx, offer);
      target = offerTerms(offer);
      chosen = { id: `offer-${offer.id}`, headline: offer.headline, downgrade: Boolean(a.benefits?.downgrade), equivalent: a.samePlan || Boolean(a.benefits?.equivalent) };
    } else if (request.target) {
      target = { currency: tracked.bill.currency, ongoingMinor: request.target.amountInMinorUnits, period: request.target.period, promo: null, upfrontMinor: null, contractMonths: null, taxIncluded: null };
    }
    const { bill, plan } = tracked;
    return {
      ...previewScenario({ bill, today: ctx.today, terms: request.terms, target }),
      bill: { id: bill.id, name: bill.name, plan, logo: bill.logo ?? null, currency: bill.currency },
      offer: chosen,
    };
  }
}

/** Validates the body of POST /feed/scenarios/preview. */
export function parseScenario(body: Record<string, unknown>): ScenarioRequest {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const bad = (name: string) => new BadRequestException(`Invalid ${name}`);
  const only = (value: unknown, keys: string[], name: string): Record<string, unknown> => {
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((k) => !keys.includes(k))) throw bad(name);
    return value as Record<string, unknown>;
  };
  if (typeof body.subscriptionId !== "string" || !uuid.test(body.subscriptionId)) throw bad("subscriptionId");
  const request: ScenarioRequest = { subscriptionId: body.subscriptionId };
  if (body.offerId !== undefined) {
    if (typeof body.offerId !== "string" || !uuid.test(body.offerId.replace(/^offer-/, ""))) throw bad("offerId");
    request.offerId = body.offerId;
  }
  if (body.target !== undefined) {
    if (request.offerId) throw bad("target");
    const target = only(body.target, ["amountInMinorUnits", "period"], "target");
    if (!isValidMinorAmount(target.amountInMinorUnits) || (target.period !== "monthly" && target.period !== "annual")) throw bad("target");
    request.target = { amountInMinorUnits: target.amountInMinorUnits as number, period: target.period };
  }
  if (body.terms !== undefined) {
    const terms = only(body.terms, ["noticeDays", "contractEndDate", "exitFeeMinor"], "terms");
    const { noticeDays, contractEndDate, exitFeeMinor } = terms;
    if (noticeDays !== undefined && (typeof noticeDays !== "number" || !Number.isInteger(noticeDays) || noticeDays < 0 || noticeDays > 365)) throw bad("noticeDays");
    if (contractEndDate !== undefined && (typeof contractEndDate !== "string" || !contractEndDate || !isValidBillingDate(contractEndDate))) throw bad("contractEndDate");
    if (exitFeeMinor !== undefined && exitFeeMinor !== 0 && !isValidMinorAmount(exitFeeMinor)) throw bad("exitFeeMinor");
    request.terms = { noticeDays, contractEndDate, exitFeeMinor } as ScenarioRequest["terms"];
  }
  return request;
}
