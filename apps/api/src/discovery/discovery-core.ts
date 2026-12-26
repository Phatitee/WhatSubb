// Evidence ingestion and review decisions for subscription discovery. Every function runs
// inside the caller's transaction and only ever reads or writes the given owner's rows.
import { createHash } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import type { Pool, PoolClient } from "pg";
import { isUuid, isVehicleRenewalType } from "../../../../lib/vehicles";
import { formatDate as formatLocaleDate, formatMoney as formatLocaleMoney, formatMonthYear as formatLocaleMonthYear, isLocale, type Locale } from "../../../../lib/i18n";
import { vehicleUnavailable } from "../vehicles";
import { advanceDueDate, monthlyAverageMinorUnits, type BillingCycle } from "../../../../lib/cycles";
import {
  candidateGroupKey,
  detectRecurringPattern,
  estimateRenewalDate,
  inferCycleFromDates,
  isDismissReason,
  maskAccount,
  matchEvidenceToSubscriptions,
  missingCandidateFields,
  normalizeAccountKey,
  normalizeMerchantKey,
  paymentEvidenceKey,
  renewalAfterPayment,
  validateConfirmationFields,
  type Currency,
  type DiscoveryCycle,
  type DismissReason,
  type EventKind,
  type MatchableSubscription,
} from "../../../../lib/discovery";

export const GMAIL_RULES_VERSION = 2;
import {
  DEFAULT_REMINDER_OFFSETS,
  replaceReminderOffsets,
  syncSubscriptionReminders,
  todayInTimeZone,
} from "../reminders";

type Db = Pool | PoolClient;

export interface EvidenceInput {
  sourceKind: "ocr" | "gmail";
  documentId?: string;
  fileSha256?: string;
  emailAccountId?: string;
  externalMessageId?: string;
  lineItemKey?: string;
  eventKind: EventKind;
  merchantName: string | null;
  plan?: string | null;
  /** Raw billing account text. Only a hash and a masked label are stored. */
  billingAccount: string | null;
  amountInMinorUnits: number | null;
  currency: Currency | null;
  cycle: DiscoveryCycle | null;
  cycleInterval: number | null;
  paidOn: string | null;
  renewalDate: string | null;
  trialEndDate: string | null;
  invoiceRef: string | null;
  recurringSignal?: boolean;
  documentType?: string | null;
  fieldsMeta?: Record<string, unknown>;
}

export type IngestResult =
  | "skipped_event"
  | "duplicate"
  | "suppressed"
  | "evidence_stored"
  | "renewal_recorded"
  | "price_change"
  | "candidate_created"
  | "candidate_updated"
  | "attached_to_subscription";

export interface IngestOutcome {
  result: IngestResult;
  sourceId: string | null;
  candidateId: string | null;
  subscriptionId: string | null;
}

const NON_PAYMENT_EVENTS: readonly EventKind[] = ["promotion", "failed_charge", "refund", "cancellation"];

/** Billing accounts are matched by a one-way key so the raw address is never stored. */
export function hashAccountKey(raw: string | null | undefined): string {
  const normalized = normalizeAccountKey(raw);
  if (!normalized) return "";
  return "h:" + createHash("sha256").update(normalized).digest("hex").slice(0, 40);
}

function evidenceAccountKey(input: EvidenceInput): string {
  if (input.billingAccount) return hashAccountKey(input.billingAccount);
  if (input.sourceKind === "gmail" && input.emailAccountId) return `mailbox:${input.emailAccountId}`;
  return "";
}

async function lockAccount(db: PoolClient, accountId: string) {
  // Serialises discovery writes per owner so grouping and duplicate checks never race.
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", ["discovery:" + accountId]);
}

export async function accountToday(db: Db, accountId: string, now: Date): Promise<string> {
  const { rows } = await db.query<{ timezone: string }>("SELECT timezone FROM accounts WHERE id = $1", [accountId]);
  return todayInTimeZone(now, rows[0]?.timezone ?? "Asia/Bangkok");
}

interface SubscriptionForPayment {
  id: string;
  cycle: BillingCycle;
  next_billing_date: string | null;
  next_billing_date_source: string | null;
  billing_anchor_day: number | null;
  cycle_interval: number | null;
  installments_total: number | null;
  installments_paid: number | null;
}

/**
 * Appends one verified payment to a subscription's history. The evidence key makes a retry
 * or a second source of the same charge a no-op. Older receipts never move the renewal date
 * backward; a payment on or after it advances the date by the cycle.
 */
export async function recordEvidencePayment(
  db: PoolClient,
  accountId: string,
  subscriptionId: string,
  payment: { paidOn: string; amountInMinorUnits: number; currency: Currency; evidenceKey: string },
  now: Date,
  options: { advanceRenewal: boolean },
): Promise<{ paymentId: string; created: boolean }> {
  const subRes = await db.query<SubscriptionForPayment>(
    `SELECT id, cycle, next_billing_date::text AS next_billing_date, next_billing_date_source,
            billing_anchor_day, cycle_interval, installments_total, installments_paid
     FROM subscriptions WHERE account_id = $1 AND id = $2 FOR UPDATE`,
    [accountId, subscriptionId],
  );
  if (!subRes.rowCount) throw new NotFoundException();
  const sub = subRes.rows[0];
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO payments (
       account_id, subscription_id, scheduled_due_date, paid_on, amount_in_minor_units, currency,
       evidence_key, previous_next_billing_date, previous_next_billing_date_source,
       previous_installments_paid, created_at
     ) VALUES ($1,$2,NULL,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (account_id, subscription_id, evidence_key) WHERE evidence_key IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      accountId, subscriptionId, payment.paidOn, payment.amountInMinorUnits, payment.currency,
      payment.evidenceKey, sub.next_billing_date, sub.next_billing_date ? sub.next_billing_date_source : null,
      sub.installments_paid, now,
    ],
  );
  if (!inserted.rowCount) {
    const existing = await db.query<{ id: string }>(
      "SELECT id FROM payments WHERE account_id = $1 AND subscription_id = $2 AND evidence_key = $3",
      [accountId, subscriptionId, payment.evidenceKey],
    );
    return { paymentId: existing.rows[0].id, created: false };
  }
  if (options.advanceRenewal && sub.next_billing_date) {
    const next = renewalAfterPayment(sub.next_billing_date, payment.paidOn, (from) =>
      advanceDueDate(
        {
          cycle: sub.cycle,
          billingAnchorDay: sub.billing_anchor_day ?? undefined,
          cycleInterval: sub.cycle_interval ?? undefined,
          installmentsTotal: sub.installments_total ?? undefined,
          installmentsPaid: sub.installments_paid ?? undefined,
        },
        from,
      ),
    );
    if (next && next !== sub.next_billing_date) {
      await db.query(
        `UPDATE subscriptions SET next_billing_date = $3, version = version + 1, updated_at = $4
         WHERE account_id = $1 AND id = $2`,
        [accountId, subscriptionId, next, now],
      );
      await syncSubscriptionReminders(db, accountId, subscriptionId, now);
    }
  }
  return { paymentId: inserted.rows[0].id, created: true };
}

interface SourceRow {
  id: string;
  source_kind: "ocr" | "gmail";
  status: string;
  candidate_id: string | null;
  subscription_id: string | null;
  payment_id: string | null;
  payment_key: string | null;
  occurred_on: string | null;
  extracted: StoredExtraction;
  created_at: Date;
}

interface StoredExtraction {
  name?: string | null;
  amountInMinorUnits?: number | null;
  currency?: Currency | null;
  cycle?: DiscoveryCycle | null;
  cycleInterval?: number | null;
  paidOn?: string | null;
  renewalDate?: string | null;
  trialEndDate?: string | null;
  invoiceRef?: string | null;
  billingAccount?: string | null;
  plan?: string | null;
  recurringSignal?: boolean;
  documentType?: string | null;
  fieldsMeta?: Record<string, unknown>;
}

function deduplicatedPayments(sources: readonly SourceRow[]) {
  const byKey = new Map<string, { paidOn: string | null; amountInMinorUnits: number | null; currency: Currency | null }>();
  for (const s of sources) {
    const key = s.payment_key ?? s.id;
    if (!byKey.has(key)) {
      byKey.set(key, {
        paidOn: s.occurred_on,
        amountInMinorUnits: s.extracted.amountInMinorUnits ?? null,
        currency: s.extracted.currency ?? null,
      });
    }
  }
  return [...byKey.values()];
}

function hasExplicitRecurringSource(sources: readonly SourceRow[]): boolean {
  return sources.some(
    (s) =>
      s.extracted.recurringSignal === true ||
      Boolean(s.extracted.cycle) ||
      Boolean(s.extracted.renewalDate) ||
      Boolean(s.extracted.trialEndDate),
  );
}

/** Recomputes a candidate card from all of its active evidence. */
export async function recomputeCandidate(
  db: PoolClient,
  accountId: string,
  candidateId: string,
  today: string,
  now: Date,
): Promise<void> {
  const { rows: sources } = await db.query<SourceRow>(
    `SELECT id, source_kind, status, candidate_id, subscription_id, payment_id, payment_key,
            occurred_on::text AS occurred_on, extracted, created_at
     FROM detection_sources
     WHERE account_id = $1 AND candidate_id = $2 AND status = 'active'
     ORDER BY occurred_on ASC NULLS FIRST, created_at ASC`,
    [accountId, candidateId],
  );
  if (!sources.length) return;
  const latestFirst = [...sources].reverse();
  const pick = <K extends keyof StoredExtraction>(key: K): StoredExtraction[K] | null => {
    for (const source of latestFirst) {
      const value = source.extracted[key];
      if (value !== undefined && value !== null && value !== "") return value;
    }
    return null;
  };
  const dated = sources.filter((s) => s.occurred_on);
  const latestDated = dated[dated.length - 1] ?? latestFirst[0];
  const amount = latestDated.extracted.amountInMinorUnits ?? pick("amountInMinorUnits");
  const currency = latestDated.extracted.currency ?? pick("currency");
  const paidDates = [...new Set(dated.map((s) => s.occurred_on as string))];
  const latestPaidOn = paidDates.length ? paidDates[paidDates.length - 1] : null;

  let cycle = pick("cycle");
  let cycleInterval = cycle ? pick("cycleInterval") : null;
  let cycleSource: "extracted" | "inferred" | null = cycle ? "extracted" : null;
  if (!cycle) {
    const allGmail = sources.every((s) => s.source_kind === "gmail");
    const inferred = allGmail
      ? detectRecurringPattern(deduplicatedPayments(sources))
      : inferCycleFromDates(paidDates);
    if (inferred) {
      cycle = inferred.cycle;
      cycleInterval = inferred.cycleInterval;
      cycleSource = "inferred";
    }
  }
  if (cycle !== "every_n_months" && cycle !== "every_n_years") cycleInterval = null;

  let renewalDate: string | null = null;
  let renewalSource: "extracted" | "estimated" | null = null;
  const extractedRenewal = pick("renewalDate");
  if (extractedRenewal && (!latestPaidOn || extractedRenewal > latestPaidOn)) {
    renewalDate = extractedRenewal;
    renewalSource = "extracted";
  } else {
    const estimate = estimateRenewalDate(latestPaidOn, cycle ?? null, cycleInterval ?? null, today);
    if (estimate) {
      renewalDate = estimate;
      renewalSource = "estimated";
    }
  }

  await db.query(
    `UPDATE subscription_candidates
     SET service_name = COALESCE($3, service_name),
         billing_account = COALESCE($4, billing_account),
         amount_in_minor_units = $5,
         currency = $6,
         cycle = $7,
         cycle_interval = $8,
         cycle_source = $9,
         latest_paid_on = $10,
         renewal_date = $11,
         renewal_date_source = $12,
         trial_end_date = $13,
         version = version + 1,
         updated_at = $14
     WHERE account_id = $1 AND id = $2`,
    [
      accountId, candidateId, pick("name"), pick("billingAccount"), amount, currency,
      cycle, cycleInterval, cycleSource, latestPaidOn, renewalDate, renewalSource,
      pick("trialEndDate"), now,
    ],
  );
}

async function insertNotification(
  db: Db,
  accountId: string,
  input: { kind: string; title: string; body?: string | null; subscriptionId?: string | null; candidateId?: string | null; dedupeKey: string },
  now: Date,
): Promise<boolean> {
  const res = await db.query(
    `INSERT INTO notifications (account_id, kind, title, body, subscription_id, candidate_id, dedupe_key, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (account_id, dedupe_key) DO NOTHING`,
    [accountId, input.kind, input.title.slice(0, 160), input.body?.slice(0, 600) ?? null, input.subscriptionId ?? null, input.candidateId ?? null, input.dedupeKey.slice(0, 200), now],
  );
  return Boolean(res.rowCount);
}

export async function accountLocale(db: Db, accountId: string): Promise<Locale> {
  const res = await db.query<{ locale: string | null }>(
    "SELECT locale FROM accounts WHERE id = $1",
    [accountId],
  );
  const raw = res.rows[0]?.locale;
  return isLocale(raw) ? raw : "en";
}

export { insertNotification };

function formatMoney(minor: number, currency: string, locale: Locale = "en"): string {
  if (locale === "th" && (currency === "THB" || currency === "USD")) {
    return formatLocaleMoney(minor, currency, "th");
  }
  const major = (minor / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${currency} ${major}`;
}

/**
 * Processes one piece of evidence in the order the spec sets: classify, find duplicate
 * evidence, apply prior decisions, match pending and confirmed records, group new evidence,
 * and handle renewals and price changes. Nothing here ever creates an ACTIVE subscription.
 */
export async function ingestEvidence(
  db: PoolClient,
  accountId: string,
  input: EvidenceInput,
  now: Date,
): Promise<IngestOutcome> {
  const none = { sourceId: null, candidateId: null, subscriptionId: null };
  const isSkippedEvent =
    NON_PAYMENT_EVENTS.includes(input.eventKind) ||
    (input.sourceKind === "gmail" && input.eventKind !== "payment");

  // 1. Classify. Promotions, failed charges, refunds and cancellations are not payments.
  if (isSkippedEvent) {
    // If a legacy v1 Gmail source is now classified as a non-payment on rescan, detach it cleanly
    // when still undecided so stale wrong cards are cleaned up without touching user decisions.
    if (input.sourceKind === "gmail" && input.emailAccountId && input.externalMessageId) {
      await lockAccount(db, accountId);
      const existing = await db.query<{
        id: string;
        candidate_id: string | null;
        subscription_id: string | null;
        status: string;
        parser_version: number;
        candidate_state: string | null;
        candidate_kind: string | null;
      }>(
        `SELECT d.id, d.candidate_id, d.subscription_id, d.status, d.parser_version,
                c.state AS candidate_state, c.kind AS candidate_kind
         FROM detection_sources d
         LEFT JOIN subscription_candidates c
           ON c.account_id = d.account_id AND c.id = d.candidate_id
         WHERE d.account_id = $1 AND d.source_kind = 'gmail' AND d.email_account_id = $2
           AND d.external_message_id = $3 AND d.line_item_key = $4`,
        [accountId, input.emailAccountId, input.externalMessageId, input.lineItemKey ?? ""],
      );
      if (existing.rowCount && existing.rows[0].parser_version < GMAIL_RULES_VERSION) {
        const row = existing.rows[0];
        const canReevaluate =
          row.subscription_id === null &&
          row.status === "active" &&
          (row.candidate_id === null || (row.candidate_state === "pending" && row.candidate_kind === "new"));
        if (canReevaluate) {
          await db.query(
            `UPDATE detection_sources
             SET event_kind = $3, status = 'suppressed', candidate_id = NULL, parser_version = $4
             WHERE account_id = $1 AND id = $2`,
            [accountId, row.id, input.eventKind, GMAIL_RULES_VERSION],
          );
          if (row.candidate_id) {
            const today = await accountToday(db, accountId, now);
            await cleanupOrRecomputeCandidate(db, accountId, row.candidate_id, today, now);
          }
        } else {
          await db.query(
            "UPDATE detection_sources SET parser_version = $3 WHERE account_id = $1 AND id = $2",
            [accountId, row.id, GMAIL_RULES_VERSION],
          );
        }
      }
    }
    return { result: "skipped_event", ...none };
  }

  await lockAccount(db, accountId);
  const today = await accountToday(db, accountId, now);
  const merchantKey = normalizeMerchantKey(input.merchantName);
  const accountKey = evidenceAccountKey(input);
  const lineItemKey = input.lineItemKey ?? "";

  const isPayment = input.eventKind === "payment" && Boolean(input.paidOn) && input.amountInMinorUnits !== null && Boolean(input.currency);
  const paymentKey = isPayment
    ? paymentEvidenceKey({
        merchantKey,
        accountKey,
        invoiceRef: input.invoiceRef,
        paidOn: input.paidOn,
        amountInMinorUnits: input.amountInMinorUnits,
        currency: input.currency,
      })
    : null;
  const extracted: StoredExtraction = {
    name: input.merchantName?.slice(0, 120) ?? null,
    amountInMinorUnits: input.amountInMinorUnits,
    currency: input.currency,
    cycle: input.cycle,
    cycleInterval: input.cycleInterval,
    paidOn: input.paidOn,
    renewalDate: input.renewalDate,
    trialEndDate: input.trialEndDate,
    invoiceRef: input.invoiceRef?.slice(0, 120) ?? null,
    billingAccount: maskAccount(input.billingAccount),
    plan: input.plan?.slice(0, 120) ?? null,
    recurringSignal: input.recurringSignal === true ? true : undefined,
    documentType: input.documentType ?? null,
    fieldsMeta: input.fieldsMeta,
  };

  // 2. Duplicate evidence: the same email line item or the same scanned file.
  let sourceId: string;
  let reEvaluatedFromPending = false;
  if (input.sourceKind === "gmail") {
    const existing = await db.query<{
      id: string;
      candidate_id: string | null;
      subscription_id: string | null;
      status: string;
      parser_version: number;
      candidate_state: string | null;
      candidate_kind: string | null;
    }>(
      `SELECT d.id, d.candidate_id, d.subscription_id, d.status, d.parser_version,
              c.state AS candidate_state, c.kind AS candidate_kind
       FROM detection_sources d
       LEFT JOIN subscription_candidates c
         ON c.account_id = d.account_id AND c.id = d.candidate_id
       WHERE d.account_id = $1 AND d.source_kind = 'gmail' AND d.email_account_id = $2
         AND d.external_message_id = $3 AND d.line_item_key = $4`,
      [accountId, input.emailAccountId, input.externalMessageId, lineItemKey],
    );
    if (existing.rowCount) {
      const row = existing.rows[0];
      if (row.parser_version >= GMAIL_RULES_VERSION) {
        return { result: "duplicate", sourceId: row.id, candidateId: row.candidate_id, subscriptionId: row.subscription_id };
      }
      const canReevaluate =
        row.subscription_id === null &&
        row.status === "active" &&
        (row.candidate_id === null || (row.candidate_state === "pending" && row.candidate_kind === "new"));
      if (!canReevaluate) {
        await db.query(
          "UPDATE detection_sources SET parser_version = $3 WHERE account_id = $1 AND id = $2",
          [accountId, row.id, GMAIL_RULES_VERSION],
        );
        return { result: "duplicate", sourceId: row.id, candidateId: row.candidate_id, subscriptionId: row.subscription_id };
      }
      // Re-evaluate a legacy v1 undecided Gmail source with the v2 parser and rules.
      sourceId = row.id;
      reEvaluatedFromPending = row.candidate_id !== null;
      await db.query(
        `UPDATE detection_sources
         SET event_kind = $3, merchant_key = $4, account_key = $5, invoice_ref = $6,
             payment_key = $7, extracted = $8, occurred_on = $9, candidate_id = NULL,
             parser_version = $10
         WHERE account_id = $1 AND id = $2`,
        [
          accountId, sourceId, input.eventKind, merchantKey, accountKey, extracted.invoiceRef,
          paymentKey, JSON.stringify(extracted), isPayment ? input.paidOn : null, GMAIL_RULES_VERSION,
        ],
      );
      if (row.candidate_id) {
        await cleanupOrRecomputeCandidate(db, accountId, row.candidate_id, today, now);
      }
    } else {
      const inserted = await db.query<{ id: string }>(
        `INSERT INTO detection_sources (
           account_id, source_kind, document_id, email_account_id, external_message_id, line_item_key,
           file_sha256, event_kind, merchant_key, account_key, invoice_ref, payment_key, extracted,
           occurred_on, parser_version, created_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
         RETURNING id`,
        [
          accountId, input.sourceKind, input.documentId ?? null, input.emailAccountId ?? null,
          input.externalMessageId ?? null, lineItemKey, input.fileSha256 ?? null, input.eventKind,
          merchantKey, accountKey, extracted.invoiceRef, paymentKey, JSON.stringify(extracted),
          isPayment ? input.paidOn : null, GMAIL_RULES_VERSION, now,
        ],
      );
      sourceId = inserted.rows[0].id;
    }
  } else {
    const existing = await db.query<{ id: string; candidate_id: string | null; subscription_id: string | null }>(
      `SELECT id, candidate_id, subscription_id FROM detection_sources
       WHERE account_id = $1 AND source_kind = 'ocr' AND file_sha256 = $2`,
      [accountId, input.fileSha256],
    );
    if (existing.rowCount) {
      const row = existing.rows[0];
      return { result: "duplicate", sourceId: row.id, candidateId: row.candidate_id, subscriptionId: row.subscription_id };
    }
    const inserted = await db.query<{ id: string }>(
      `INSERT INTO detection_sources (
         account_id, source_kind, document_id, email_account_id, external_message_id, line_item_key,
         file_sha256, event_kind, merchant_key, account_key, invoice_ref, payment_key, extracted,
         occurred_on, parser_version, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       RETURNING id`,
      [
        accountId, input.sourceKind, input.documentId ?? null, input.emailAccountId ?? null,
        input.externalMessageId ?? null, lineItemKey, input.fileSha256 ?? null, input.eventKind,
        merchantKey, accountKey, extracted.invoiceRef, paymentKey, JSON.stringify(extracted),
        isPayment ? input.paidOn : null, GMAIL_RULES_VERSION, now,
      ],
    );
    sourceId = inserted.rows[0].id;
  }

  // The same charge proven by another source (a receipt scan and its email) counts once.
  let silentTwinId: string | null = null;
  if (paymentKey) {
    const same = await db.query<{ id: string; status: string; candidate_id: string | null; subscription_id: string | null; payment_id: string | null }>(
      `SELECT id, status, candidate_id, subscription_id, payment_id FROM detection_sources
       WHERE account_id = $1 AND merchant_key = $2 AND payment_key = $3 AND id <> $4
       ORDER BY created_at ASC LIMIT 1`,
      [accountId, merchantKey, paymentKey, sourceId],
    );
    if (same.rowCount) {
      const twin = same.rows[0];
      if (twin.status !== "active") {
        await db.query("UPDATE detection_sources SET status = $3 WHERE account_id = $1 AND id = $2", [accountId, sourceId, twin.status]);
        return { result: "suppressed", sourceId, candidateId: null, subscriptionId: null };
      }
      if (twin.candidate_id || twin.subscription_id) {
        await db.query(
          `UPDATE detection_sources SET candidate_id = $3, subscription_id = $4, payment_id = $5
           WHERE account_id = $1 AND id = $2`,
          [accountId, sourceId, twin.candidate_id, twin.subscription_id, twin.payment_id],
        );
        if (twin.candidate_id) {
          await recomputeCandidate(db, accountId, twin.candidate_id, today, now);
          return { result: "candidate_updated", sourceId, candidateId: twin.candidate_id, subscriptionId: twin.subscription_id };
        }
        return { result: "attached_to_subscription", sourceId, candidateId: null, subscriptionId: twin.subscription_id };
      }
      // Silent Gmail twin (not yet on a card or subscription):
      // - another Gmail copy of the same charge stays silent without double-counting,
      // - a user-submitted OCR scan still opens a card and links the silent twin to it.
      if (input.sourceKind === "gmail") {
        return { result: "evidence_stored", sourceId, candidateId: null, subscriptionId: null };
      }
      silentTwinId = twin.id;
    }
  }

  // 3. Prior decisions: "stop suggesting this service for this account".
  const rule = await db.query(
    `SELECT 1 FROM ignore_rules
     WHERE account_id = $1 AND merchant_key = $2 AND account_key = $3 AND status = 'active'`,
    [accountId, merchantKey, accountKey],
  );
  if (rule.rowCount) {
    await db.query("UPDATE detection_sources SET status = 'suppressed' WHERE account_id = $1 AND id = $2", [accountId, sourceId]);
    return { result: "suppressed", sourceId, candidateId: null, subscriptionId: null };
  }

  // 4–5. An open card for the same contract collects every billing period.
  const groupKey = candidateGroupKey({ merchantKey, accountKey, currency: input.currency });
  const pending = await db.query<{ id: string; amount_in_minor_units: number | null; cycle_source: string | null }>(
    `SELECT id, amount_in_minor_units::float8 AS amount_in_minor_units, cycle_source
     FROM subscription_candidates
     WHERE account_id = $1 AND group_key = $2 AND state = 'pending' AND kind = 'new'`,
    [accountId, groupKey],
  );
  if (pending.rowCount) {
    const candidate = pending.rows[0];
    let shouldAttachToPending = true;
    if (input.sourceKind === "gmail" && !input.recurringSignal && candidate.amount_in_minor_units !== null) {
      const { rows: existingSources } = await db.query<SourceRow>(
        `SELECT id, source_kind, status, candidate_id, subscription_id, payment_id, payment_key,
                occurred_on::text AS occurred_on, extracted, created_at
         FROM detection_sources
         WHERE account_id = $1 AND candidate_id = $2 AND status = 'active'`,
        [accountId, candidate.id],
      );
      if (hasExplicitRecurringSource(existingSources)) {
        const cardAmt = candidate.amount_in_minor_units;
        if (
          input.amountInMinorUnits === null ||
          Math.abs(input.amountInMinorUnits - cardAmt) / cardAmt > 0.25
        ) {
          shouldAttachToPending = false;
        }
      }
    }
    if (shouldAttachToPending) {
      await db.query("UPDATE detection_sources SET candidate_id = $3 WHERE account_id = $1 AND id = $2", [accountId, sourceId, candidate.id]);
      if (silentTwinId) {
        await db.query("UPDATE detection_sources SET candidate_id = $3 WHERE account_id = $1 AND id = $2", [accountId, silentTwinId, candidate.id]);
      }
      await recomputeCandidate(db, accountId, candidate.id, today, now);
      return { result: "candidate_updated", sourceId, candidateId: candidate.id, subscriptionId: null };
    }
  }

  const { rows: subs } = await db.query<MatchableSubscription & { amountInMinorUnits: number }>(
    `SELECT id, name, status, amount_in_minor_units::float8 AS "amountInMinorUnits", currency, cycle,
            account_key AS "accountKey"
     FROM subscriptions WHERE account_id = $1`,
    [accountId],
  );
  const locale = await accountLocale(db, accountId);
  const match = matchEvidenceToSubscriptions(
    { merchantKey, accountKey, amountInMinorUnits: input.amountInMinorUnits, currency: input.currency, cycle: input.cycle },
    subs,
    locale,
  );

  // 6. Renewals and price changes on an ACTIVE subscription (works even without recurring wording).
  if ((match.type === "renewal" || match.type === "price_change") && isPayment && paymentKey) {
    const { paymentId } = await recordEvidencePayment(
      db,
      accountId,
      match.subscriptionId,
      { paidOn: input.paidOn as string, amountInMinorUnits: input.amountInMinorUnits as number, currency: input.currency as Currency, evidenceKey: paymentKey },
      now,
      { advanceRenewal: true },
    );
    await db.query(
      `UPDATE detection_sources SET subscription_id = $3, payment_id = $4 WHERE account_id = $1 AND id = $2`,
      [accountId, sourceId, match.subscriptionId, paymentId],
    );
    if (silentTwinId) {
      await db.query(
        `UPDATE detection_sources SET subscription_id = $3, payment_id = $4 WHERE account_id = $1 AND id = $2`,
        [accountId, silentTwinId, match.subscriptionId, paymentId],
      );
    }
    if (match.type === "renewal") {
      return { result: "renewal_recorded", sourceId, candidateId: null, subscriptionId: match.subscriptionId };
    }
    // Only the newest payment can propose a new recurring price.
    const newer = await db.query(
      `SELECT 1 FROM payments
       WHERE account_id = $1 AND subscription_id = $2 AND paid_on > $3 LIMIT 1`,
      [accountId, match.subscriptionId, input.paidOn],
    );
    if (newer.rowCount) {
      return { result: "attached_to_subscription", sourceId, candidateId: null, subscriptionId: match.subscriptionId };
    }
    const priceGroup = `price:${match.subscriptionId}|${input.currency}|${input.amountInMinorUnits}`;
    const existingPrice = await db.query<{ id: string }>(
      `SELECT id FROM subscription_candidates WHERE account_id = $1 AND group_key = $2 AND state = 'pending'`,
      [accountId, priceGroup],
    );
    let candidateId: string;
    if (existingPrice.rowCount) {
      candidateId = existingPrice.rows[0].id;
    } else {
      // A newer price supersedes an older open price-change card for the same subscription.
      await db.query(
        `UPDATE subscription_candidates
         SET state = 'dismissed', decision = 'dismiss', dismiss_reason = 'evidence', decided_at = $3,
             version = version + 1, updated_at = $3
         WHERE account_id = $1 AND kind = 'price_change' AND match_subscription_id = $2 AND state = 'pending'`,
        [accountId, match.subscriptionId, now],
      );
      const created = await db.query<{ id: string }>(
        `INSERT INTO subscription_candidates (
           account_id, kind, group_key, merchant_key, account_key, previous_amount_in_minor_units,
           match_subscription_id, match_reason, rules_version, created_at, updated_at
         ) VALUES ($1,'price_change',$2,$3,$4,$5,$6,$7,$8,$9,$9) RETURNING id`,
        [accountId, priceGroup, merchantKey, accountKey, match.previousAmountInMinorUnits, match.subscriptionId,
          locale === "th"
            ? "มีการจ่ายรอบใหม่ของบิลนี้ในราคาที่เปลี่ยนไป"
            : "A new payment for this subscription was charged at a different price.", GMAIL_RULES_VERSION, now],
      );
      candidateId = created.rows[0].id;
    }
    await db.query("UPDATE detection_sources SET candidate_id = $3 WHERE account_id = $1 AND id = $2", [accountId, sourceId, candidateId]);
    await recomputeCandidate(db, accountId, candidateId, today, now);
    const sub = subs.find((s) => s.id === match.subscriptionId);
    const newAmt = formatMoney(input.amountInMinorUnits as number, input.currency as string, locale);
    const oldAmt = formatMoney(match.previousAmountInMinorUnits, input.currency as string, locale);
    await insertNotification(db, accountId, {
      kind: "price_change",
      title: locale === "th"
        ? `${sub?.name ?? "บิลสมาชิก"} มีการปรับราคาใหม่`
        : `${sub?.name ?? "A subscription"} charged a new price`,
      body: locale === "th"
        ? `ยอดที่จ่ายล่าสุดคือ ${newAmt} จากเดิม ${oldAmt} ระบบจะคงราคาเดิมในคาดการณ์ไว้จนกว่าคุณจะยืนยันราคาใหม่`
        : `The latest payment was ${newAmt} instead of ${oldAmt}. Your forecast keeps the old price until you accept the change.`,
      subscriptionId: match.subscriptionId,
      candidateId,
      dedupeKey: `price:${match.subscriptionId}:${input.currency}:${input.amountInMinorUnits}`,
    }, now);
    return { result: "price_change", sourceId, candidateId, subscriptionId: match.subscriptionId };
  }

  // 7. Gmail payments open a new review card only with recurring evidence (explicit wording
  // or a repeating regular payment pattern) or when matching an already-tracked subscription.
  // Receipts without enough evidence are kept silently so a later regular payment can promote them.
  let attachSourceIds: string[] = [sourceId];
  if (silentTwinId) attachSourceIds.push(silentTwinId);
  if (input.sourceKind === "gmail" && !input.recurringSignal && match.type === "none") {
    if (!isPayment || !input.currency) {
      return { result: "evidence_stored", sourceId, candidateId: null, subscriptionId: null };
    }
    const { rows: unlinked } = await db.query<SourceRow>(
      `SELECT id, source_kind, status, candidate_id, subscription_id, payment_id, payment_key,
              occurred_on::text AS occurred_on, extracted, created_at
       FROM detection_sources
       WHERE account_id = $1 AND source_kind = 'gmail' AND status = 'active'
         AND candidate_id IS NULL AND subscription_id IS NULL
         AND merchant_key = $2 AND account_key = $3
         AND extracted->>'currency' = $4
       ORDER BY occurred_on ASC NULLS FIRST, created_at ASC`,
      [accountId, merchantKey, accountKey, input.currency],
    );
    const pattern = detectRecurringPattern(deduplicatedPayments(unlinked));
    if (!pattern) {
      return { result: "evidence_stored", sourceId, candidateId: null, subscriptionId: null };
    }
    attachSourceIds = unlinked.map((s) => s.id);
  }

  // Anything else (user-submitted OCR scan, recurring Gmail payment, or ambiguous tracked match)
  // opens a new pending card. If a pending card for this group already exists (e.g. a non-recurring
  // receipt was skipped above while an explicit recurring card was open), leave it silent.
  if (pending.rowCount) {
    return { result: "evidence_stored", sourceId, candidateId: null, subscriptionId: null };
  }

  const created = await db.query<{ id: string }>(
    `INSERT INTO subscription_candidates (
       account_id, kind, group_key, merchant_key, account_key, match_subscription_id, match_reason,
       rules_version, created_at, updated_at
     ) VALUES ($1,'new',$2,$3,$4,$5,$6,$7,$8,$8) RETURNING id`,
    [
      accountId, groupKey, merchantKey, accountKey,
      match.type === "none" ? null : match.subscriptionId,
      match.type === "ambiguous"
        ? match.reason
        : match.type === "none"
          ? null
          : locale === "th"
            ? "รายการจ่ายนี้ตรงกับบิลที่คุณติดตามอยู่แล้ว"
            : "This payment matches an existing subscription.",
      GMAIL_RULES_VERSION,
      now,
    ],
  );
  const candidateId = created.rows[0].id;
  await db.query(
    `UPDATE detection_sources SET candidate_id = $3
     WHERE account_id = $1 AND id = ANY($2::uuid[])`,
    [accountId, attachSourceIds, candidateId],
  );
  await recomputeCandidate(db, accountId, candidateId, today, now);
  return {
    result: reEvaluatedFromPending ? "candidate_updated" : "candidate_created",
    sourceId,
    candidateId,
    subscriptionId: null,
  };
}

async function cleanupOrRecomputeCandidate(
  db: PoolClient,
  accountId: string,
  candidateId: string,
  today: string,
  now: Date,
): Promise<void> {
  const remaining = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM detection_sources
     WHERE account_id = $1 AND candidate_id = $2 AND status = 'active'`,
    [accountId, candidateId],
  );
  if (remaining.rows[0].n === 0) {
    await db.query(
      `DELETE FROM subscription_candidates
       WHERE account_id = $1 AND id = $2 AND state = 'pending' AND kind = 'new'`,
      [accountId, candidateId],
    );
  } else {
    await recomputeCandidate(db, accountId, candidateId, today, now);
  }
}

/**
 * Re-evaluates legacy undecided Gmail-only pending cards created under older rules.
 * Removes cards that have neither explicit recurring evidence nor a repeating pattern,
 * detaching their sources silently (preserving parser_version so the next sync re-reads them).
 * Never touches decided cards, OCR/forwarded receipt cards, price changes, matched cards,
 * or cards that already have recurring evidence.
 */
export async function reconcileLegacyGmailCandidates(
  db: PoolClient,
  accountId: string,
  now: Date,
): Promise<number> {
  await lockAccount(db, accountId);
  const { rows: candidates } = await db.query<{
    id: string;
    match_subscription_id: string | null;
  }>(
    `SELECT id, match_subscription_id
     FROM subscription_candidates
     WHERE account_id = $1 AND state = 'pending' AND kind = 'new' AND rules_version < $2`,
    [accountId, GMAIL_RULES_VERSION],
  );
  if (!candidates.length) return 0;

  let removed = 0;
  for (const cand of candidates) {
    const { rows: sources } = await db.query<SourceRow>(
      `SELECT id, source_kind, status, candidate_id, subscription_id, payment_id, payment_key,
              occurred_on::text AS occurred_on, extracted, created_at
       FROM detection_sources
       WHERE account_id = $1 AND candidate_id = $2 AND status = 'active'
       ORDER BY occurred_on ASC NULLS FIRST, created_at ASC`,
      [accountId, cand.id],
    );
    const hasOcr = sources.some((s) => s.source_kind === "ocr");
    const hasGmail = sources.some((s) => s.source_kind === "gmail");
    const keep =
      hasOcr ||
      !hasGmail ||
      cand.match_subscription_id !== null ||
      hasExplicitRecurringSource(sources) ||
      detectRecurringPattern(deduplicatedPayments(sources)) !== null;

    if (keep) {
      await db.query(
        `UPDATE subscription_candidates SET rules_version = $3
         WHERE account_id = $1 AND id = $2`,
        [accountId, cand.id, GMAIL_RULES_VERSION],
      );
    } else {
      await db.query(
        `UPDATE detection_sources SET candidate_id = NULL
         WHERE account_id = $1 AND candidate_id = $2`,
        [accountId, cand.id],
      );
      await db.query(
        `DELETE FROM subscription_candidates
         WHERE account_id = $1 AND id = $2 AND state = 'pending' AND kind = 'new'`,
        [accountId, cand.id],
      );
      removed += 1;
    }
  }

  if (removed > 0) {
    const remainingGmailPending = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n
       FROM subscription_candidates c
       WHERE c.account_id = $1 AND c.state = 'pending'
         AND EXISTS (
           SELECT 1 FROM detection_sources d
           WHERE d.account_id = c.account_id AND d.candidate_id = c.id
             AND d.source_kind = 'gmail' AND d.status = 'active'
         )`,
      [accountId],
    );
    if (remainingGmailPending.rows[0].n === 0) {
      await db.query(
        `DELETE FROM notifications
         WHERE account_id = $1 AND kind = 'sync_summary' AND read_at IS NULL`,
        [accountId],
      );
    }
  }
  void now;
  return removed;
}

// ---------------------------------------------------------------------------
// Review queue
// ---------------------------------------------------------------------------

export interface CandidateMatchView {
  subscriptionId: string;
  name: string;
  status: string;
  amountInMinorUnits: number;
  currency: Currency;
  cycle: string;
  cycleInterval: number | null;
  billingAccount: string | null;
  nextBillingDate: string | null;
  reason: string | null;
}

export interface EvidenceView {
  id: string;
  sourceKind: "ocr" | "gmail";
  label: string;
  documentId: string | null;
  emailMessageId: string | null;
  occurredOn: string | null;
  amountInMinorUnits: number | null;
  currency: Currency | null;
  invoiceRef: string | null;
  status: string;
  countedAsPaymentOf: string | null;
  /** Per-field confidence and the text each value was read from (scans only). */
  fieldsMeta: Record<string, unknown> | null;
}

export interface CandidateView {
  id: string;
  kind: "new" | "price_change";
  state: "pending" | "approved" | "linked" | "dismissed";
  serviceName: string | null;
  initials: string;
  billingAccount: string | null;
  sources: { ocr: number; gmail: number };
  evidenceCount: number;
  periodCount: number;
  amountInMinorUnits: number | null;
  previousAmountInMinorUnits: number | null;
  currency: Currency | null;
  cycle: DiscoveryCycle | null;
  cycleInterval: number | null;
  cycleSource: "extracted" | "inferred" | null;
  latestPaidOn: string | null;
  renewalDate: string | null;
  renewalDateSource: "extracted" | "estimated" | null;
  trialEndDate: string | null;
  missingFields: string[];
  /** Why this card cannot be confirmed together with others; empty when it can. */
  bulkBlockers: BulkBlocker[];
  match: CandidateMatchView | null;
  decision: string | null;
  dismissReason: string | null;
  targetSubscriptionId: string | null;
  decidedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  evidence?: EvidenceView[];
}

export type BulkBlocker = "price_change" | "missing_fields" | "needs_check" | "inferred_cycle" | "matches_existing";

interface CandidateRow {
  id: string;
  kind: "new" | "price_change";
  state: CandidateView["state"];
  service_name: string | null;
  billing_account: string | null;
  merchant_key: string;
  account_key: string;
  amount_in_minor_units: number | null;
  previous_amount_in_minor_units: number | null;
  currency: Currency | null;
  cycle: DiscoveryCycle | null;
  cycle_interval: number | null;
  cycle_source: CandidateView["cycleSource"];
  latest_paid_on: string | null;
  renewal_date: string | null;
  renewal_date_source: CandidateView["renewalDateSource"];
  trial_end_date: string | null;
  match_subscription_id: string | null;
  match_reason: string | null;
  decision: string | null;
  dismiss_reason: string | null;
  target_subscription_id: string | null;
  decided_at: Date | null;
  version: number;
  created_at: Date;
  updated_at: Date;
  ocr_count: number;
  gmail_count: number;
  period_count: number;
  uncertain_fields: boolean;
  m_name: string | null;
  m_status: string | null;
  m_amount: number | null;
  m_currency: Currency | null;
  m_cycle: string | null;
  m_cycle_interval: number | null;
  m_billing_account: string | null;
  m_next_billing_date: string | null;
}

const candidateSelect = `
  c.id, c.kind, c.state, c.service_name, c.billing_account, c.merchant_key, c.account_key,
  c.amount_in_minor_units::float8 AS amount_in_minor_units,
  c.previous_amount_in_minor_units::float8 AS previous_amount_in_minor_units,
  c.currency, c.cycle, c.cycle_interval, c.cycle_source,
  c.latest_paid_on::text AS latest_paid_on, c.renewal_date::text AS renewal_date,
  c.renewal_date_source, c.trial_end_date::text AS trial_end_date,
  c.match_subscription_id, c.match_reason, c.decision, c.dismiss_reason, c.target_subscription_id,
  c.decided_at, c.version, c.created_at, c.updated_at,
  COALESCE(ev.ocr_count, 0)::int AS ocr_count,
  COALESCE(ev.gmail_count, 0)::int AS gmail_count,
  COALESCE(ev.period_count, 0)::int AS period_count,
  COALESCE(ev.uncertain_fields, false) AS uncertain_fields,
  s.name AS m_name, s.status AS m_status, s.amount_in_minor_units::float8 AS m_amount,
  s.currency AS m_currency, s.cycle AS m_cycle, s.cycle_interval AS m_cycle_interval,
  s.billing_account AS m_billing_account, s.next_billing_date::text AS m_next_billing_date`;

const candidateFrom = `
  FROM subscription_candidates c
  LEFT JOIN LATERAL (
    SELECT count(*) FILTER (WHERE source_kind = 'ocr') AS ocr_count,
           count(*) FILTER (WHERE source_kind = 'gmail') AS gmail_count,
           count(DISTINCT COALESCE(payment_key, id::text)) FILTER (WHERE occurred_on IS NOT NULL) AS period_count,
           bool_or(
             source_kind = 'ocr' AND jsonb_typeof(extracted->'fieldsMeta') = 'object' AND EXISTS (
               SELECT 1 FROM jsonb_each(extracted->'fieldsMeta') f
               WHERE jsonb_typeof(f.value) = 'object' AND f.value->>'uncertain' = 'true'
             )
           ) AS uncertain_fields
    FROM detection_sources d
    WHERE d.account_id = c.account_id AND d.candidate_id = c.id AND d.status = 'active'
  ) ev ON true
  LEFT JOIN subscriptions s ON s.account_id = c.account_id AND s.id = c.match_subscription_id`;

function initialsFor(name: string | null): string {
  if (!name) return "?";
  const words = name.replace(/[^\p{L}\p{N}\s]+/gu, " ").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  const letters = words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words[1][0];
  return letters.toUpperCase();
}

function toCandidateView(row: CandidateRow): CandidateView {
  const fields = {
    name: row.service_name,
    amountInMinorUnits: row.amount_in_minor_units,
    currency: row.currency,
    cycle: row.cycle,
    renewalDate: row.renewal_date,
  };
  const missingFields = row.kind === "new" ? missingCandidateFields(fields) : [];
  const bulkBlockers: BulkBlocker[] = [];
  if (row.kind !== "new") bulkBlockers.push("price_change");
  if (missingFields.length) bulkBlockers.push("missing_fields");
  if (row.uncertain_fields) bulkBlockers.push("needs_check");
  if (row.cycle_source === "inferred") bulkBlockers.push("inferred_cycle");
  if (row.match_subscription_id) bulkBlockers.push("matches_existing");
  return {
    id: row.id,
    kind: row.kind,
    state: row.state,
    serviceName: row.service_name,
    initials: initialsFor(row.service_name),
    billingAccount: row.billing_account,
    sources: { ocr: row.ocr_count, gmail: row.gmail_count },
    evidenceCount: row.ocr_count + row.gmail_count,
    periodCount: row.period_count,
    amountInMinorUnits: row.amount_in_minor_units,
    previousAmountInMinorUnits: row.previous_amount_in_minor_units,
    currency: row.currency,
    cycle: row.cycle,
    cycleInterval: row.cycle_interval,
    cycleSource: row.cycle_source,
    latestPaidOn: row.latest_paid_on,
    renewalDate: row.renewal_date,
    renewalDateSource: row.renewal_date_source,
    trialEndDate: row.trial_end_date,
    missingFields,
    bulkBlockers: row.state === "pending" ? bulkBlockers : [],
    match: row.match_subscription_id && row.m_name
      ? {
          subscriptionId: row.match_subscription_id,
          name: row.m_name,
          status: row.m_status ?? "active",
          amountInMinorUnits: row.m_amount ?? 0,
          currency: (row.m_currency ?? "THB") as Currency,
          cycle: row.m_cycle ?? "monthly",
          cycleInterval: row.m_cycle_interval,
          billingAccount: row.m_billing_account,
          nextBillingDate: row.m_next_billing_date,
          reason: row.match_reason,
        }
      : null,
    decision: row.decision,
    dismissReason: row.dismiss_reason,
    targetSubscriptionId: row.target_subscription_id,
    decidedAt: row.decided_at ? row.decided_at.toISOString() : null,
    version: row.version,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function listCandidates(
  db: Db,
  accountId: string,
  state: CandidateView["state"] = "pending",
): Promise<CandidateView[]> {
  const { rows } = await db.query<CandidateRow>(
    `SELECT ${candidateSelect} ${candidateFrom}
     WHERE c.account_id = $1 AND c.state = $2
     ORDER BY c.updated_at DESC, c.id DESC
     LIMIT 200`,
    [accountId, state],
  );
  return rows.map(toCandidateView);
}

export async function getCandidate(db: Db, accountId: string, candidateId: string): Promise<CandidateView> {
  const { rows } = await db.query<CandidateRow>(
    `SELECT ${candidateSelect} ${candidateFrom} WHERE c.account_id = $1 AND c.id = $2`,
    [accountId, candidateId],
  );
  if (!rows.length) throw new NotFoundException();
  const view = toCandidateView(rows[0]);
  const { rows: evidence } = await db.query<{
    id: string;
    source_kind: "ocr" | "gmail";
    document_id: string | null;
    external_message_id: string | null;
    occurred_on: string | null;
    extracted: StoredExtraction;
    status: string;
    payment_key: string | null;
    original_filename: string | null;
    address_masked: string | null;
  }>(
    `SELECT d.id, d.source_kind, d.document_id, d.external_message_id, d.occurred_on::text AS occurred_on,
            d.extracted, d.status, d.payment_key, doc.original_filename, ea.address_masked
     FROM detection_sources d
     LEFT JOIN documents doc ON doc.account_id = d.account_id AND doc.id = d.document_id
     LEFT JOIN email_accounts ea ON ea.account_id = d.account_id AND ea.id = d.email_account_id
     WHERE d.account_id = $1 AND d.candidate_id = $2
     ORDER BY d.occurred_on DESC NULLS LAST, d.created_at DESC`,
    [accountId, candidateId],
  );
  const firstByPayment = new Map<string, string>();
  for (const row of [...evidence].reverse()) {
    if (row.payment_key && !firstByPayment.has(row.payment_key)) firstByPayment.set(row.payment_key, row.id);
  }
  view.evidence = evidence.map((row) => ({
    id: row.id,
    sourceKind: row.source_kind,
    label: row.source_kind === "ocr" ? (row.original_filename ?? "Scanned receipt") : `Email in ${row.address_masked ?? "Gmail"}`,
    documentId: row.document_id,
    emailMessageId: row.source_kind === "gmail" ? row.external_message_id : null,
    occurredOn: row.occurred_on,
    amountInMinorUnits: row.extracted.amountInMinorUnits ?? null,
    currency: row.extracted.currency ?? null,
    invoiceRef: row.extracted.invoiceRef ?? null,
    status: row.status,
    countedAsPaymentOf:
      row.payment_key && firstByPayment.get(row.payment_key) !== row.id ? firstByPayment.get(row.payment_key) ?? null : null,
    fieldsMeta: row.source_kind === "ocr" ? (row.extracted.fieldsMeta ?? null) : null,
  }));
  return view;
}

export interface ReviewSummary {
  pendingCount: number;
  unreadNotifications: number;
  unconfirmedMonthlyEstimates: { currency: Currency; amountInMinorUnits: number }[];
  processing: { ocrRunning: number; ocrFailed: number; emailSyncRunning: number; emailSyncFailed: number };
}

export async function reviewSummary(db: Db, accountId: string): Promise<ReviewSummary> {
  const { rows } = await db.query<{
    pending: number;
    unread: number;
    ocr_running: number;
    ocr_failed: number;
    sync_running: number;
    sync_failed: number;
  }>(
    `SELECT
       (SELECT count(*) FROM subscription_candidates WHERE account_id = $1 AND state = 'pending')::int AS pending,
       (SELECT count(*) FROM notifications WHERE account_id = $1 AND read_at IS NULL)::int AS unread,
       (SELECT count(*) FROM documents WHERE account_id = $1 AND ocr_status IN ('queued', 'reading'))::int AS ocr_running,
       (SELECT count(*) FROM documents WHERE account_id = $1 AND ocr_status = 'failed')::int AS ocr_failed,
       (SELECT count(*) FROM email_sync_jobs WHERE account_id = $1 AND state IN ('queued', 'running'))::int AS sync_running,
       (SELECT count(*) FROM email_accounts ea WHERE ea.account_id = $1 AND EXISTS (
          SELECT 1 FROM email_sync_jobs j WHERE j.account_id = ea.account_id AND j.email_account_id = ea.id
            AND j.state = 'failed' AND j.created_at >= ea.connected_at
            AND j.error_code IS DISTINCT FROM 'reconnected' AND j.seq = (
              SELECT max(seq) FROM email_sync_jobs k WHERE k.account_id = ea.account_id AND k.email_account_id = ea.id)
        ))::int AS sync_failed`,
    [accountId],
  );
  const { rows: estimateRows } = await db.query<{
    amount: number;
    currency: Currency;
    cycle: DiscoveryCycle;
    cycle_interval: number | null;
  }>(
    `SELECT amount_in_minor_units::float8 AS amount, currency, cycle, cycle_interval
     FROM subscription_candidates
     WHERE account_id = $1 AND state = 'pending' AND kind = 'new'
       AND amount_in_minor_units IS NOT NULL AND currency IS NOT NULL AND cycle IS NOT NULL`,
    [accountId],
  );
  const totals = new Map<Currency, number>();
  for (const row of estimateRows) {
    const monthly = monthlyAverageMinorUnits({
      amountInMinorUnits: row.amount,
      cycle: row.cycle,
      cycleInterval: row.cycle_interval ?? undefined,
      nextBillingDate: "",
    });
    totals.set(row.currency, (totals.get(row.currency) ?? 0) + monthly);
  }
  const r = rows[0];
  return {
    pendingCount: r.pending,
    unreadNotifications: r.unread,
    unconfirmedMonthlyEstimates: [...totals.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, amountInMinorUnits]) => ({ currency, amountInMinorUnits })),
    processing: {
      ocrRunning: r.ocr_running,
      ocrFailed: r.ocr_failed,
      emailSyncRunning: r.sync_running,
      emailSyncFailed: r.sync_failed,
    },
  };
}

// ---------------------------------------------------------------------------
// Decisions
// ---------------------------------------------------------------------------

export interface DecisionResult {
  candidate: CandidateView;
  /** True when another request had already resolved the candidate; nothing was changed. */
  alreadyResolved: boolean;
  subscriptionId: string | null;
}

async function lockCandidate(db: PoolClient, accountId: string, candidateId: string) {
  const { rows } = await db.query<{
    id: string;
    state: string;
    kind: "new" | "price_change";
    service_name: string | null;
    billing_account: string | null;
    merchant_key: string;
    account_key: string;
    amount_in_minor_units: number | null;
    currency: Currency | null;
    cycle: DiscoveryCycle | null;
    cycle_interval: number | null;
    renewal_date: string | null;
    renewal_date_source: string | null;
    trial_end_date: string | null;
    match_subscription_id: string | null;
    version: number;
  }>(
    `SELECT id, state, kind, service_name, billing_account, merchant_key, account_key,
            amount_in_minor_units::float8 AS amount_in_minor_units, currency, cycle, cycle_interval,
            renewal_date::text AS renewal_date, renewal_date_source, trial_end_date::text AS trial_end_date,
            match_subscription_id, version
     FROM subscription_candidates WHERE account_id = $1 AND id = $2 FOR UPDATE`,
    [accountId, candidateId],
  );
  if (!rows.length) throw new NotFoundException();
  return rows[0];
}

/** Attaches every active source of a candidate to a subscription, one payment per charge. */
async function attachCandidateEvidence(
  db: PoolClient,
  accountId: string,
  candidateId: string,
  subscriptionId: string,
  now: Date,
  advanceRenewal: boolean,
): Promise<void> {
  const { rows: sources } = await db.query<{
    id: string;
    payment_key: string | null;
    occurred_on: string | null;
    extracted: StoredExtraction;
  }>(
    `SELECT id, payment_key, occurred_on::text AS occurred_on, extracted
     FROM detection_sources
     WHERE account_id = $1 AND candidate_id = $2 AND status = 'active'
     ORDER BY occurred_on ASC NULLS FIRST, created_at ASC`,
    [accountId, candidateId],
  );
  for (const source of sources) {
    let paymentId: string | null = null;
    const amount = source.extracted.amountInMinorUnits;
    const currency = source.extracted.currency;
    if (source.payment_key && source.occurred_on && amount != null && currency) {
      ({ paymentId } = await recordEvidencePayment(
        db,
        accountId,
        subscriptionId,
        { paidOn: source.occurred_on, amountInMinorUnits: amount, currency, evidenceKey: source.payment_key },
        now,
        { advanceRenewal },
      ));
    }
    await db.query(
      `UPDATE detection_sources SET subscription_id = $3, payment_id = COALESCE($4, payment_id)
       WHERE account_id = $1 AND id = $2`,
      [accountId, source.id, subscriptionId, paymentId],
    );
  }
  await db.query(
    `UPDATE documents d SET subscription_id = $3
     FROM detection_sources s
     WHERE s.account_id = $1 AND s.candidate_id = $2 AND s.document_id = d.id AND d.account_id = $1
       AND d.subscription_id IS NULL`,
    [accountId, candidateId, subscriptionId],
  );
}

export interface PossibleDuplicate {
  subscriptionId: string;
  name: string;
  status: string;
  amountInMinorUnits: number;
  currency: Currency;
  cycle: string;
  billingAccount: string | null;
}

/** Confirmed subscriptions that may already track this service for this account. */
export async function findDuplicateSubscriptions(
  db: Db,
  accountId: string,
  input: { name: string; currency: Currency; accountKey: string; excludeId?: string; vehicleId?: string | null },
): Promise<PossibleDuplicate[]> {
  const merchantKey = normalizeMerchantKey(input.name);
  const { rows } = await db.query<PossibleDuplicate & { accountKey: string; vehicleId: string | null }>(
    `SELECT id AS "subscriptionId", name, status, amount_in_minor_units::float8 AS "amountInMinorUnits",
            currency, cycle, billing_account AS "billingAccount", account_key AS "accountKey",
            vehicle_id AS "vehicleId"
     FROM subscriptions WHERE account_id = $1 AND currency = $2 AND status IN ('active', 'paused')
       AND ($3::uuid IS NULL OR id <> $3::uuid)`,
    [accountId, input.currency, input.excludeId ?? null],
  );
  return rows
    .filter((row) => normalizeMerchantKey(row.name) === merchantKey)
    .filter((row) => !row.accountKey || !input.accountKey || row.accountKey === input.accountKey)
    // The same renewal on two different vehicles is two bills, not a duplicate.
    .filter((row) => !row.vehicleId || !input.vehicleId || row.vehicleId === input.vehicleId)
    .map(({ accountKey: _ignored, vehicleId: _vehicle, ...rest }) => rest);
}

/** Pending candidates a manual entry could resolve in the same step. */
export async function findMatchingPendingCandidates(
  db: Db,
  accountId: string,
  input: { name: string; currency: Currency },
): Promise<CandidateView[]> {
  const merchantKey = normalizeMerchantKey(input.name);
  const { rows } = await db.query<CandidateRow>(
    `SELECT ${candidateSelect} ${candidateFrom}
     WHERE c.account_id = $1 AND c.state = 'pending' AND c.kind = 'new'
       AND c.merchant_key = $2 AND (c.currency IS NULL OR c.currency = $3)
     ORDER BY c.updated_at DESC LIMIT 10`,
    [accountId, merchantKey, input.currency],
  );
  return rows.map(toCandidateView);
}

export async function confirmCandidate(
  db: PoolClient,
  accountId: string,
  candidateId: string,
  input: { fields?: unknown; allowDuplicate?: unknown },
  now: Date,
): Promise<DecisionResult> {
  await lockAccount(db, accountId);
  const cand = await lockCandidate(db, accountId, candidateId);
  if (cand.state !== "pending") {
    return { candidate: await getCandidate(db, accountId, candidateId), alreadyResolved: true, subscriptionId: null };
  }

  if (cand.kind === "price_change") {
    if (!cand.match_subscription_id || cand.amount_in_minor_units === null) {
      throw new ConflictException("The subscription for this price change no longer exists.");
    }
    const updated = await db.query(
      `UPDATE subscriptions SET amount_in_minor_units = $3, version = version + 1, updated_at = $4
       WHERE account_id = $1 AND id = $2 AND status = 'active'`,
      [accountId, cand.match_subscription_id, cand.amount_in_minor_units, now],
    );
    if (!updated.rowCount) throw new ConflictException("Only an active subscription can take a new price.");
    await syncSubscriptionReminders(db, accountId, cand.match_subscription_id, now);
    await db.query(
      `UPDATE subscription_candidates
       SET state = 'approved', decision = 'confirm', decided_at = $3, target_subscription_id = $4,
           confirmed_fields = $5, version = version + 1, updated_at = $3
       WHERE account_id = $1 AND id = $2`,
      [accountId, candidateId, now, cand.match_subscription_id, JSON.stringify({ amountInMinorUnits: cand.amount_in_minor_units })],
    );
    return { candidate: await getCandidate(db, accountId, candidateId), alreadyResolved: false, subscriptionId: cand.match_subscription_id };
  }

  if (!input.fields || typeof input.fields !== "object" || Array.isArray(input.fields)) {
    throw new BadRequestException("fields are required");
  }
  const validated = validateConfirmationFields(input.fields as Record<string, unknown>);
  if (!validated.ok) {
    throw new UnprocessableEntityException({ error: "invalid_fields", message: "Some details are missing.", errors: validated.errors });
  }
  const value = validated.value;
  const accountUnchanged = (value.billingAccount ?? null) === (cand.billing_account ?? null);
  const accountKey = accountUnchanged ? cand.account_key : hashAccountKey(value.billingAccount);
  const accountLabel = accountUnchanged ? cand.billing_account : maskAccount(value.billingAccount);

  if (value.vehicleId && !(await isLinkableVehicle(db, accountId, value.vehicleId))) {
    throw new UnprocessableEntityException({
      error: "invalid_fields",
      message: "Some details are missing.",
      errors: { vehicleId: "Choose one of your vehicles." },
    });
  }
  const duplicates = await findDuplicateSubscriptions(db, accountId, {
    name: value.name, currency: value.currency, accountKey, vehicleId: value.vehicleId,
  });
  if (duplicates.length && input.allowDuplicate !== true) {
    throw new ConflictException({
      error: "possible_duplicate",
      message: "You may already track this subscription. Link it instead, or confirm that it is a separate contract.",
      matches: duplicates,
    });
  }

  const renewalSource = value.renewalDate === null
    ? null
    : value.renewalDate === cand.renewal_date && cand.renewal_date_source === "estimated"
      ? "estimated"
      : "user-confirmed";
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO subscriptions (
       account_id, name, amount_in_minor_units, currency, cycle, cycle_interval, category, logo,
       reminders_enabled, next_billing_date, next_billing_date_source, trial_end_date, billing_anchor_day,
       status, billing_account, account_key, source_candidate_id, vehicle_id, vehicle_renewal_type
     ) VALUES ($1,$2,$3,$4,$5,$6,$14,NULL,true,$7,$8,$9,$10,'active',$11,$12,$13,$15,$16)
     ON CONFLICT (account_id, source_candidate_id) WHERE source_candidate_id IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      accountId, value.name, value.amountInMinorUnits, value.currency, value.cycle, value.cycleInterval,
      value.renewalDate, renewalSource,
      cand.trial_end_date && value.renewalDate && cand.trial_end_date <= value.renewalDate ? cand.trial_end_date : null,
      value.renewalDate ? Number(value.renewalDate.slice(8, 10)) : null,
      accountLabel, accountKey, candidateId,
      value.vehicleId ? "vehicle" : "subscription", value.vehicleId, value.vehicleRenewalType,
    ],
  );
  if (!inserted.rowCount) {
    return { candidate: await getCandidate(db, accountId, candidateId), alreadyResolved: true, subscriptionId: null };
  }
  const subscriptionId = inserted.rows[0].id;
  await replaceReminderOffsets(db, accountId, subscriptionId, [...DEFAULT_REMINDER_OFFSETS]);
  // The user set the renewal date, so evidence must not move it.
  await attachCandidateEvidence(db, accountId, candidateId, subscriptionId, now, false);
  await syncSubscriptionReminders(db, accountId, subscriptionId, now);

  const edited: string[] = [];
  if ((cand.service_name ?? "").trim() !== value.name) edited.push("name");
  if (cand.amount_in_minor_units !== value.amountInMinorUnits) edited.push("amountInMinorUnits");
  if (cand.currency !== value.currency) edited.push("currency");
  if (cand.cycle !== value.cycle || (cand.cycle_interval ?? null) !== value.cycleInterval) edited.push("cycle");
  if ((cand.renewal_date ?? null) !== value.renewalDate) edited.push("renewalDate");
  if (!accountUnchanged) edited.push("billingAccount");
  await db.query(
    `UPDATE subscription_candidates
     SET state = 'approved', decision = $3, decided_at = $4, target_subscription_id = $5,
         confirmed_fields = $6, edited_fields = $7, version = version + 1, updated_at = $4
     WHERE account_id = $1 AND id = $2`,
    [
      accountId, candidateId, edited.length ? "edit_confirm" : "confirm", now, subscriptionId,
      JSON.stringify({ ...value, billingAccount: accountLabel }), edited,
    ],
  );
  return { candidate: await getCandidate(db, accountId, candidateId), alreadyResolved: false, subscriptionId };
}

export type BulkOutcome =
  | { id: string; outcome: "approved"; subscriptionId: string; name: string }
  | { id: string; outcome: "already_resolved"; state: CandidateView["state"] }
  | { id: string; outcome: "skipped"; reason: BulkBlocker | "changed" | "possible_duplicate" | "not_found" };

/**
 * Confirms one card exactly as the user saw it in the bulk summary. Anything that changed since,
 * needs a decision, or looks like a subscription already tracked is skipped and left pending.
 */
export async function bulkConfirmOne(
  db: PoolClient,
  accountId: string,
  candidateId: string,
  expectedVersion: number,
  now: Date,
): Promise<BulkOutcome> {
  await lockAccount(db, accountId);
  const view = await getCandidate(db, accountId, candidateId);
  if (view.state !== "pending") return { id: candidateId, outcome: "already_resolved", state: view.state };
  if (view.version !== expectedVersion) return { id: candidateId, outcome: "skipped", reason: "changed" };
  if (view.bulkBlockers.length) return { id: candidateId, outcome: "skipped", reason: view.bulkBlockers[0] };
  const fields = {
    name: view.serviceName,
    amountInMinorUnits: view.amountInMinorUnits,
    currency: view.currency,
    cycle: view.cycle,
    cycleInterval: view.cycleInterval,
    renewalDate: view.renewalDate,
    billingAccount: view.billingAccount,
  };
  const result = await confirmCandidate(db, accountId, candidateId, { fields }, now);
  if (result.alreadyResolved || !result.subscriptionId) {
    return { id: candidateId, outcome: "already_resolved", state: result.candidate.state };
  }
  return { id: candidateId, outcome: "approved", subscriptionId: result.subscriptionId, name: view.serviceName ?? "" };
}

type BillPlaceRow = {
  account_key: string;
  vehicle_id: string | null;
  vehicle_renewal_type: string | null;
  space_id: string | null;
  built_in_space: string | null;
};

/** The name of where a bill is now; null for a General bill, which is nowhere to move from. */
async function currentPlaceName(db: PoolClient, accountId: string, bill: BillPlaceRow) {
  if (bill.built_in_space) return "Home";
  const [table, id] = bill.vehicle_id ? ["vehicles", bill.vehicle_id] : ["bill_spaces", bill.space_id];
  if (!id) return null;
  const { rows } = await db.query<{ name: string }>(
    `SELECT name FROM ${table} WHERE account_id = $1 AND id = $2`,
    [accountId, id],
  );
  return rows[0]?.name ?? null;
}

/** The user chose a vehicle for the bill while linking; set it, with its type, in the same step. */
async function putOnVehicle(
  db: PoolClient,
  accountId: string,
  subscriptionId: string,
  bill: BillPlaceRow,
  next: { vehicleId: string; renewalType: string | null; moveBill: boolean },
  now: Date,
) {
  const moving = next.vehicleId !== bill.vehicle_id;
  if (!moving && next.renewalType === bill.vehicle_renewal_type) return;
  if (moving && !(await isLinkableVehicle(db, accountId, next.vehicleId))) throw vehicleUnavailable();
  // A vehicle bill without a type cannot be edited until one is chosen.
  if (!next.renewalType) throw new BadRequestException("Choose a renewal type for this vehicle");
  if (moving && !next.moveBill) {
    const currentPlace = await currentPlaceName(db, accountId, bill);
    if (currentPlace !== null) {
      throw new ConflictException({
        error: "bill_would_move",
        message: "Linking with this vehicle would move the bill. Choose whether to move it.",
        currentPlace,
      });
    }
  }
  // A bill has one place, so it leaves Home or the space it was in.
  await db.query(
    `UPDATE subscriptions SET vehicle_id = $3, vehicle_renewal_type = $4, space_id = NULL,
            built_in_space = NULL, version = version + 1, updated_at = $5
     WHERE account_id = $1 AND id = $2`,
    [accountId, subscriptionId, next.vehicleId, next.renewalType, now],
  );
}

export async function linkCandidate(
  db: PoolClient,
  accountId: string,
  candidateId: string,
  subscriptionId: unknown,
  now: Date,
  place: { vehicleId?: unknown; vehicleRenewalType?: unknown; moveBill?: unknown } = {},
): Promise<DecisionResult> {
  const { vehicleId, vehicleRenewalType: renewalType } = place;
  if (vehicleId !== undefined && vehicleId !== null && !isUuid(vehicleId)) {
    throw new BadRequestException("Invalid vehicle");
  }
  if (renewalType !== undefined && renewalType !== null) {
    if (!isVehicleRenewalType(renewalType)) throw new BadRequestException("Invalid vehicleRenewalType");
    if (typeof vehicleId !== "string") throw new BadRequestException("A renewal type needs a vehicle");
  }
  if (typeof subscriptionId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(subscriptionId)) {
    throw new BadRequestException("subscriptionId is required");
  }
  await lockAccount(db, accountId);
  const cand = await lockCandidate(db, accountId, candidateId);
  if (cand.state !== "pending") {
    return { candidate: await getCandidate(db, accountId, candidateId), alreadyResolved: true, subscriptionId: null };
  }
  if (cand.kind !== "new") throw new BadRequestException("A price change is already linked to its subscription.");
  // Bill first, then vehicle: the lock order every write uses.
  const sub = await db.query<BillPlaceRow>(
    `SELECT account_key, vehicle_id, vehicle_renewal_type, space_id, built_in_space
     FROM subscriptions WHERE account_id = $1 AND id = $2 FOR UPDATE`,
    [accountId, subscriptionId],
  );
  // Another owner's subscription looks exactly like a missing one.
  if (!sub.rowCount) throw new NotFoundException();
  if (typeof vehicleId === "string") {
    await putOnVehicle(db, accountId, subscriptionId, sub.rows[0], {
      vehicleId,
      renewalType: (renewalType as string | null | undefined) ?? sub.rows[0].vehicle_renewal_type,
      moveBill: place.moveBill === true,
    }, now);
  }
  await attachCandidateEvidence(db, accountId, candidateId, subscriptionId, now, true);
  if (!sub.rows[0].account_key && cand.account_key && cand.account_key.startsWith("h:")) {
    // Linking confirms which billing account this subscription uses, so later renewals match.
    await db.query(
      `UPDATE subscriptions SET account_key = $3, billing_account = COALESCE(billing_account, $4),
              version = version + 1, updated_at = $5
       WHERE account_id = $1 AND id = $2`,
      [accountId, subscriptionId, cand.account_key, cand.billing_account, now],
    );
  }
  await db.query(
    `UPDATE subscription_candidates
     SET state = 'linked', decision = 'link', decided_at = $3, target_subscription_id = $4,
         version = version + 1, updated_at = $3
     WHERE account_id = $1 AND id = $2`,
    [accountId, candidateId, now, subscriptionId],
  );
  return { candidate: await getCandidate(db, accountId, candidateId), alreadyResolved: false, subscriptionId };
}

export async function dismissCandidate(
  db: PoolClient,
  accountId: string,
  candidateId: string,
  reason: unknown,
  now: Date,
): Promise<DecisionResult> {
  if (!isDismissReason(reason)) throw new BadRequestException("Choose why to dismiss this item.");
  await lockAccount(db, accountId);
  const cand = await lockCandidate(db, accountId, candidateId);
  if (cand.state !== "pending") {
    return { candidate: await getCandidate(db, accountId, candidateId), alreadyResolved: true, subscriptionId: null };
  }
  const effectiveReason: DismissReason = cand.kind === "price_change" ? "evidence" : reason;
  if (cand.kind === "new") {
    await db.query(
      `UPDATE detection_sources SET status = $3
       WHERE account_id = $1 AND candidate_id = $2 AND status = 'active'`,
      [accountId, candidateId, effectiveReason === "one_time" ? "one_time" : "ignored"],
    );
  }
  if (effectiveReason === "stop_service") {
    await db.query(
      `INSERT INTO ignore_rules (account_id, merchant_key, account_key, service_label, account_label, created_at)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (account_id, merchant_key, account_key) WHERE status = 'active' DO NOTHING`,
      [accountId, cand.merchant_key, cand.account_key, cand.service_name ?? cand.merchant_key, cand.billing_account, now],
    );
  }
  await db.query(
    `UPDATE subscription_candidates
     SET state = 'dismissed', decision = 'dismiss', dismiss_reason = $3, decided_at = $4,
         version = version + 1, updated_at = $4
     WHERE account_id = $1 AND id = $2`,
    [accountId, candidateId, effectiveReason, now],
  );
  return { candidate: await getCandidate(db, accountId, candidateId), alreadyResolved: false, subscriptionId: null };
}

/** A vehicle the account owns and has not archived. Share-locked against a concurrent archive. */
async function isLinkableVehicle(db: PoolClient, accountId: string, vehicleId: string) {
  const { rows } = await db.query(
    "SELECT 1 FROM vehicles WHERE account_id = $1 AND id = $2 AND archived_at IS NULL FOR SHARE",
    [accountId, vehicleId],
  );
  return rows.length > 0;
}

/** Links pending candidates to a subscription that was just saved by hand. */
export async function linkCandidatesToNewSubscription(
  db: PoolClient,
  accountId: string,
  subscriptionId: string,
  candidateIds: readonly string[],
  now: Date,
): Promise<string[]> {
  const linked: string[] = [];
  for (const candidateId of candidateIds) {
    const result = await linkCandidate(db, accountId, candidateId, subscriptionId, now);
    if (!result.alreadyResolved) linked.push(candidateId);
  }
  return linked;
}

// ---------------------------------------------------------------------------
// Ignore rules
// ---------------------------------------------------------------------------

export interface IgnoreRuleView {
  id: string;
  serviceLabel: string;
  accountLabel: string | null;
  status: "active" | "revoked";
  createdAt: string;
  revokedAt: string | null;
}

export async function listIgnoreRules(db: Db, accountId: string): Promise<IgnoreRuleView[]> {
  const { rows } = await db.query<{ id: string; service_label: string; account_label: string | null; status: "active" | "revoked"; created_at: Date; revoked_at: Date | null }>(
    `SELECT id, service_label, account_label, status, created_at, revoked_at
     FROM ignore_rules WHERE account_id = $1 ORDER BY status ASC, created_at DESC LIMIT 200`,
    [accountId],
  );
  return rows.map((r) => ({
    id: r.id,
    serviceLabel: r.service_label,
    accountLabel: r.account_label,
    status: r.status,
    createdAt: r.created_at.toISOString(),
    revokedAt: r.revoked_at ? r.revoked_at.toISOString() : null,
  }));
}

export async function revokeIgnoreRule(db: Db, accountId: string, ruleId: string, now: Date): Promise<void> {
  const res = await db.query(
    `UPDATE ignore_rules SET status = 'revoked', revoked_at = COALESCE(revoked_at, $3)
     WHERE account_id = $1 AND id = $2`,
    [accountId, ruleId, now],
  );
  if (!res.rowCount) throw new NotFoundException();
}

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

export interface NotificationView {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  subscriptionId: string | null;
  candidateId: string | null;
  createdAt: string;
  readAt: string | null;
}

function addDays(iso: string, days: number): string {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Creates due notifications: upcoming charges and trial endings within a week for ACTIVE
 * subscriptions with a reliable date, and one monthly summary per month. Pending candidates
 * never produce reminders.
 */
export async function refreshNotifications(db: Db, accountId: string, now: Date): Promise<void> {
  const [today, locale] = await Promise.all([
    accountToday(db, accountId, now),
    accountLocale(db, accountId),
  ]);
  const horizon = addDays(today, 7);
  const { rows } = await db.query<{
    id: string;
    name: string;
    amount: number;
    currency: string;
    next_billing_date: string | null;
    trial_end_date: string | null;
  }>(
    `SELECT id, name, amount_in_minor_units::float8 AS amount, currency,
            next_billing_date::text AS next_billing_date, trial_end_date::text AS trial_end_date
     FROM subscriptions
     WHERE account_id = $1 AND status = 'active'
       AND ((next_billing_date BETWEEN $2 AND $3) OR (trial_end_date BETWEEN $2 AND $3))`,
    [accountId, today, horizon],
  );
  for (const sub of rows) {
    if (sub.next_billing_date && sub.next_billing_date >= today && sub.next_billing_date <= horizon) {
      await insertNotification(db, accountId, {
        kind: "upcoming_charge",
        title: locale === "th"
          ? `${sub.name} ครบกำหนดวันที่ ${formatLocaleDate(sub.next_billing_date, "th")}`
          : `${sub.name} renews on ${sub.next_billing_date}`,
        body: locale === "th"
          ? `มียอดที่ต้องจ่าย ${formatMoney(sub.amount, sub.currency, "th")}`
          : `${formatMoney(sub.amount, sub.currency, "en")} is due.`,
        subscriptionId: sub.id,
        dedupeKey: `upcoming:${sub.id}:${sub.next_billing_date}`,
      }, now);
    }
    if (sub.trial_end_date && sub.trial_end_date >= today && sub.trial_end_date <= horizon) {
      await insertNotification(db, accountId, {
        kind: "trial_ending",
        title: locale === "th"
          ? `ช่วงทดลองใช้ ${sub.name} สิ้นสุดวันที่ ${formatLocaleDate(sub.trial_end_date, "th")}`
          : `${sub.name} trial ends on ${sub.trial_end_date}`,
        body: locale === "th"
          ? "ยกเลิกกับผู้ให้บริการก่อนวันดังกล่าวหากไม่ต้องการถูกเก็บเงิน"
          : "Cancel with the provider before then if you do not want to be charged.",
        subscriptionId: sub.id,
        dedupeKey: `trial:${sub.id}:${sub.trial_end_date}`,
      }, now);
    }
  }
  const month = today.slice(0, 7);
  const { rows: active } = await db.query<{ amount: number; currency: Currency; cycle: BillingCycle; cycle_interval: number | null }>(
    `SELECT amount_in_minor_units::float8 AS amount, currency, cycle, cycle_interval
     FROM subscriptions WHERE account_id = $1 AND status = 'active'
       AND cycle IN ('monthly', 'annual', 'weekly', 'every_n_months', 'every_n_years', 'installments', 'variable')`,
    [accountId],
  );
  if (active.length) {
    const totals = new Map<string, number>();
    for (const sub of active) {
      const monthly = monthlyAverageMinorUnits({ amountInMinorUnits: sub.amount, cycle: sub.cycle, cycleInterval: sub.cycle_interval ?? undefined, nextBillingDate: "" });
      totals.set(sub.currency, (totals.get(sub.currency) ?? 0) + monthly);
    }
    const parts = [...totals.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([c, v]) => formatMoney(v, c, locale));
    await insertNotification(db, accountId, {
      kind: "monthly_summary",
      title: locale === "th"
        ? `สรุปค่าใช้จ่ายประจำเดือน${formatLocaleMonthYear(`${month}-01`, "th")}`
        : `Your ${new Date(`${month}-01T00:00:00Z`).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })} subscription summary`,
      body: locale === "th"
        ? `มีรายการที่ใช้งานอยู่ ${active.length} รายการ เฉลี่ย ${parts.join(" และ ")} ต่อเดือน`
        : `${active.length} active subscription${active.length === 1 ? "" : "s"} average ${parts.join(" and ")} per month.`,
      dedupeKey: `monthly:${month}`,
    }, now);
  }
}

export async function listNotifications(db: Db, accountId: string): Promise<NotificationView[]> {
  const { rows } = await db.query<{ id: string; kind: string; title: string; body: string | null; subscription_id: string | null; candidate_id: string | null; created_at: Date; read_at: Date | null }>(
    `SELECT id, kind, title, body, subscription_id, candidate_id, created_at, read_at
     FROM notifications WHERE account_id = $1 ORDER BY created_at DESC, id DESC LIMIT 50`,
    [accountId],
  );
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    title: r.title,
    body: r.body,
    subscriptionId: r.subscription_id,
    candidateId: r.candidate_id,
    createdAt: r.created_at.toISOString(),
    readAt: r.read_at ? r.read_at.toISOString() : null,
  }));
}

export async function markNotificationRead(db: Db, accountId: string, id: string, now: Date): Promise<void> {
  const res = await db.query(
    "UPDATE notifications SET read_at = COALESCE(read_at, $3) WHERE account_id = $1 AND id = $2",
    [accountId, id, now],
  );
  if (!res.rowCount) throw new NotFoundException();
}

export async function markAllNotificationsRead(db: Db, accountId: string, now: Date): Promise<number> {
  const res = await db.query(
    "UPDATE notifications SET read_at = $2 WHERE account_id = $1 AND read_at IS NULL",
    [accountId, now],
  );
  return res.rowCount ?? 0;
}

export function assertCandidateState(value: unknown): CandidateView["state"] {
  if (value === undefined || value === "" ) return "pending";
  if (value === "pending" || value === "approved" || value === "linked" || value === "dismissed") return value;
  throw new HttpException("Invalid state", 400);
}
