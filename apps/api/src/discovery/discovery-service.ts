import { createHash, randomBytes } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { Pool } from "pg";
import { maskAccount, normalizeMerchantKey, type Currency } from "../../../../lib/discovery";
import { parseEmailEvidence } from "../../../../lib/email-evidence";
import { hashIdentifier } from "../audit";
import { TokenCipher } from "../cipher";
import { API_OPTIONS, type ApiOptions, transaction } from "../shared";
import { runSplitPass } from "../splits/split-core";
import {
  GMAIL_RULES_VERSION,
  bulkConfirmOne,
  confirmCandidate,
  dismissCandidate,
  findDuplicateSubscriptions,
  findMatchingPendingCandidates,
  getCandidate,
  hashAccountKey,
  ingestEvidence,
  accountLocale,
  insertNotification,
  linkCandidate,
  listCandidates,
  listIgnoreRules,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  reconcileLegacyGmailCandidates,
  refreshNotifications,
  reviewSummary,
  revokeIgnoreRule,
  assertCandidateState,
  type BulkOutcome,
  type DecisionResult,
} from "./discovery-core";
import {
  GmailAuthError,
  GmailConfigError,
  GmailHistoryExpiredError,
  isSpamOrTrash,
  type GmailClient,
} from "./gmail";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DiscoveryOptions {
  /** null disables Gmail. undefined leaves it disabled too: live Gmail needs credentials. */
  gmailClient?: GmailClient | null;
  /** Base64 32-byte key used to encrypt Gmail refresh tokens. */
  tokenEncryptionKey?: string;
  /**
   * The Google OAuth app is in Testing: only Google accounts listed as test users can connect,
   * and Google ends each grant after seven days. The app explains both to testers.
   */
  testingMode?: boolean;
  logger?: (record: Record<string, unknown>) => void;
}

export interface EmailAccountView {
  id: string;
  provider: "gmail";
  address: string;
  status: "connected" | "revoked" | "disconnected";
  statusReason: string | null;
  syncedRangeDays: number;
  lastSyncedAt: string | null;
  connectedAt: string;
  latestJob: EmailSyncJobView | null;
}

export interface EmailSyncJobView {
  id: string;
  mode: "initial" | "extend" | "incremental";
  rangeDays: number;
  state: "queued" | "running" | "succeeded" | "failed";
  messagesScanned: number;
  candidatesCreated: number;
  paymentsMatched: number;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export const GMAIL_SEARCH_TERMS =
  '(receipt OR invoice OR payment OR subscription OR membership OR renewal OR renews OR "auto-renew" OR billing OR statement OR ใบเสร็จ OR ใบแจ้งค่าบริการ OR ค่าบริการ OR ชำระ OR ต่ออายุ OR รายเดือน OR รายปี OR ค่าสมาชิก)';
const SEARCH_TERMS = GMAIL_SEARCH_TERMS;
const JOB_LEASE_MS = 5 * 60 * 1000;

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function dateDaysBefore(now: Date, days: number): string {
  const d = new Date(now.getTime() - days * 86_400_000);
  return `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${String(d.getUTCDate()).padStart(2, "0")}`;
}

@Injectable()
export class DiscoveryService {
  private readonly background = new Set<Promise<unknown>>();
  private readonly gmail: GmailClient | null;
  private readonly cipher: TokenCipher | null;
  private readonly logger: (record: Record<string, unknown>) => void;

  constructor(@Inject(API_OPTIONS) private readonly options: ApiOptions) {
    const cfg = options.discovery ?? {};
    this.gmail = cfg.gmailClient ?? null;
    this.cipher = cfg.tokenEncryptionKey ? new TokenCipher(cfg.tokenEncryptionKey) : null;
    // PII-free: event names, ids and counts only. Never email text, tokens or amounts.
    this.logger = cfg.logger ?? ((record) => console.info(JSON.stringify(record)));
  }

  private get pool(): Pool {
    return this.options.pool;
  }

  now(): Date {
    return this.options.now ? this.options.now() : new Date();
  }

  /** Runs work after the response; the server keeps going if the user leaves the page. */
  runInBackground(work: () => Promise<unknown>): void {
    const promise = work()
      .catch((error) => {
        this.logger({ event: "discovery_background_failed", errorCode: error instanceof Error ? error.name : "unknown" });
      })
      .finally(() => this.background.delete(promise));
    this.background.add(promise);
  }

  /** Waits for in-process background work (used by tests and graceful shutdown). */
  async drain(): Promise<void> {
    while (this.background.size) await Promise.all([...this.background]);
  }

  // -------------------------------------------------------------------------
  // Review queue
  // -------------------------------------------------------------------------

  private async ensureLegacyReconciled(accountId: string): Promise<void> {
    const legacy = await this.pool.query(
      `SELECT 1 FROM subscription_candidates
       WHERE account_id = $1 AND state = 'pending' AND kind = 'new' AND rules_version < $2
       LIMIT 1`,
      [accountId, GMAIL_RULES_VERSION],
    );
    if (legacy.rowCount) {
      await transaction(this.pool, (db) => reconcileLegacyGmailCandidates(db, accountId, this.now()));
    }
  }

  async summary(accountId: string) {
    await this.ensureLegacyReconciled(accountId);
    return reviewSummary(this.pool, accountId);
  }

  async list(accountId: string, state: unknown) {
    const valid = assertCandidateState(state);
    if (valid === "pending") await this.ensureLegacyReconciled(accountId);
    return listCandidates(this.pool, accountId, valid);
  }

  async get(accountId: string, candidateId: string) {
    await this.ensureLegacyReconciled(accountId);
    return getCandidate(this.pool, accountId, candidateId);
  }

  confirm(accountId: string, candidateId: string, input: { fields?: unknown; allowDuplicate?: unknown }): Promise<DecisionResult> {
    return transaction(this.pool, (db) => confirmCandidate(db, accountId, candidateId, input, this.now()));
  }

  /** Each card is its own transaction, so one skipped card never undoes the others. */
  async bulkConfirm(accountId: string, items: unknown): Promise<{ results: BulkOutcome[] }> {
    if (!Array.isArray(items) || items.length === 0 || items.length > 50) {
      throw new BadRequestException("Choose between 1 and 50 subscriptions.");
    }
    const seen = new Set<string>();
    const parsed = items.map((item) => {
      const id = (item as { id?: unknown })?.id;
      const version = (item as { version?: unknown })?.version;
      if (typeof id !== "string" || !UUID.test(id) || !Number.isInteger(version) || seen.has(id)) {
        throw new BadRequestException("Each item needs a candidate id and the version you reviewed.");
      }
      seen.add(id);
      return { id, version: version as number };
    });
    const results: BulkOutcome[] = [];
    for (const item of parsed) {
      try {
        results.push(await transaction(this.pool, (db) => bulkConfirmOne(db, accountId, item.id, item.version, this.now())));
      } catch (error) {
        if (error instanceof NotFoundException) results.push({ id: item.id, outcome: "skipped", reason: "not_found" });
        else if (error instanceof ConflictException) results.push({ id: item.id, outcome: "skipped", reason: "possible_duplicate" });
        else throw error;
      }
    }
    return { results };
  }

  link(accountId: string, candidateId: string, subscriptionId: unknown, place?: Parameters<typeof linkCandidate>[5]): Promise<DecisionResult> {
    return transaction(this.pool, (db) => linkCandidate(db, accountId, candidateId, subscriptionId, this.now(), place));
  }

  dismiss(accountId: string, candidateId: string, reason: unknown): Promise<DecisionResult> {
    return transaction(this.pool, (db) => dismissCandidate(db, accountId, candidateId, reason, this.now()));
  }

  async duplicates(accountId: string, input: Record<string, unknown>) {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    const currency = input.currency;
    if (!name || name.length > 120 || (currency !== "THB" && currency !== "USD")) {
      throw new BadRequestException("name and currency are required");
    }
    const billingAccount = typeof input.billingAccount === "string" ? input.billingAccount : null;
    const excludeId = typeof input.excludeSubscriptionId === "string" ? input.excludeSubscriptionId : undefined;
    const vehicleId = typeof input.vehicleId === "string" && /^[0-9a-f-]{36}$/i.test(input.vehicleId) ? input.vehicleId : null;
    const [subscriptions, candidates] = await Promise.all([
      findDuplicateSubscriptions(this.pool, accountId, {
        name,
        currency: currency as Currency,
        accountKey: hashAccountKey(billingAccount),
        excludeId: excludeId && /^[0-9a-f-]{36}$/i.test(excludeId) ? excludeId : undefined,
        vehicleId,
      }),
      findMatchingPendingCandidates(this.pool, accountId, { name, currency: currency as Currency }),
    ]);
    return { subscriptions, candidates };
  }

  ignoreRules(accountId: string) {
    return listIgnoreRules(this.pool, accountId);
  }

  revokeRule(accountId: string, ruleId: string) {
    return revokeIgnoreRule(this.pool, accountId, ruleId, this.now());
  }

  async notifications(accountId: string) {
    await this.ensureLegacyReconciled(accountId);
    await runSplitPass(this.pool, this.now(), accountId);
    await refreshNotifications(this.pool, accountId, this.now());
    return listNotifications(this.pool, accountId);
  }

  markRead(accountId: string, id: string) {
    return markNotificationRead(this.pool, accountId, id, this.now());
  }

  markAllRead(accountId: string) {
    return markAllNotificationsRead(this.pool, accountId, this.now());
  }

  // -------------------------------------------------------------------------
  // Gmail
  // -------------------------------------------------------------------------

  private requireGmail(): { client: GmailClient; cipher: TokenCipher } {
    if (!this.gmail || !this.cipher) {
      throw new ServiceUnavailableException({
        error: "gmail_not_configured",
        message: "Gmail sync is not configured on this server yet. You can still scan receipts or add subscriptions yourself.",
      });
    }
    return { client: this.gmail, cipher: this.cipher };
  }

  gmailAvailable(): boolean {
    return Boolean(this.gmail && this.cipher);
  }

  gmailTesting(): boolean {
    return this.gmailAvailable() && this.options.discovery?.testingMode === true;
  }

  redirectUri(): string {
    return new URL(this.options.origin).origin + "/api/v1/email-accounts/gmail/callback";
  }

  async startGmailConnect(accountId: string, rangeDays: unknown, fromAdd = false) {
    const { client } = this.requireGmail();
    const range = rangeDays === 365 ? 365 : 90;
    // Keep the return destination fixed and bind it to the existing single-use state.
    const state = `${fromAdd ? "add" : "account"}.${range}.${randomBytes(32).toString("base64url")}`;
    const now = this.now();
    await this.pool.query("DELETE FROM email_oauth_states WHERE expires_at < $1", [now]);
    await this.pool.query(
      "INSERT INTO email_oauth_states (digest, account_id, range_days, expires_at) VALUES ($1,$2,$3,$4)",
      [digest(state), accountId, range, new Date(now.getTime() + 10 * 60 * 1000)],
    );
    return { manualSearch: true, authorizationUrl: client.authorizationUrl({ state, redirectUri: this.redirectUri() }) };
  }

  /** Completes the OAuth flow for the signed-in owner who started it, without scheduling a search. */
  async completeGmailConnect(accountId: string, state: string, code: string): Promise<string> {
    const { client, cipher } = this.requireGmail();
    const now = this.now();
    const stateRow = await this.pool.query<{ range_days: number }>(
      `DELETE FROM email_oauth_states WHERE digest = $1 AND account_id = $2 AND expires_at > $3 RETURNING range_days`,
      [digest(state), accountId, now],
    );
    if (!stateRow.rowCount) throw new BadRequestException("This Gmail sign-in link expired. Start again.");
    const tokens = await client.exchangeCode({ code, redirectUri: this.redirectUri() });
    const address = tokens.emailAddress.trim().toLowerCase();
    const sealed = cipher.seal(tokens.refreshToken);
    const emailAccountId = await transaction(this.pool, async (db) => {
      const res = await db.query<{ id: string }>(
        `INSERT INTO email_accounts (account_id, provider, address_hash, address_masked, token_ciphertext, scope, status, rules_version, connected_at)
         VALUES ($1,'gmail',$2,$3,$4,$5,'connected',$6,$7)
         ON CONFLICT (account_id, provider, address_hash) DO UPDATE
           SET token_ciphertext = EXCLUDED.token_ciphertext, scope = EXCLUDED.scope, status = 'connected',
               status_reason = NULL, connected_at = EXCLUDED.connected_at, disconnected_at = NULL,
               -- Mail that arrived while access was off is found by a full search again;
               -- evidence already stored is not duplicated.
               synced_range_days = 0, history_checkpoint = NULL, last_synced_at = NULL, rules_version = EXCLUDED.rules_version
         RETURNING id`,
        [accountId, digest(address), maskAccount(address) ?? "Gmail", sealed, tokens.scope, GMAIL_RULES_VERSION, now],
      );
      // A worker recovering queued or leased work must never use the new grant.
      await db.query(
        `UPDATE email_sync_jobs SET state = 'failed', error_code = 'reconnected',
                finished_at = $3, lease_until = NULL
         WHERE account_id = $1 AND email_account_id = $2 AND state IN ('queued','running')`,
        [accountId, res.rows[0].id, now],
      );
      return res.rows[0].id;
    });
    return emailAccountId;
  }

  async listEmailAccounts(accountId: string): Promise<EmailAccountView[]> {
    const { rows } = await this.pool.query<{
      id: string;
      address_masked: string;
      status: EmailAccountView["status"];
      status_reason: string | null;
      synced_range_days: number;
      last_synced_at: Date | null;
      connected_at: Date;
    }>(
      `SELECT id, address_masked, status, status_reason, synced_range_days, last_synced_at, connected_at
       FROM email_accounts WHERE account_id = $1 ORDER BY connected_at DESC`,
      [accountId],
    );
    const views: EmailAccountView[] = [];
    for (const row of rows) {
      const jobs = await this.listJobs(accountId, row.id, 1);
      views.push({
        id: row.id,
        provider: "gmail",
        address: row.address_masked,
        status: row.status,
        statusReason: row.status_reason,
        syncedRangeDays: row.synced_range_days,
        lastSyncedAt: row.last_synced_at ? row.last_synced_at.toISOString() : null,
        connectedAt: row.connected_at.toISOString(),
        latestJob: jobs[0] && jobs[0].errorCode !== "reconnected" && new Date(jobs[0].createdAt) >= row.connected_at
          ? jobs[0] : null,
      });
    }
    return views;
  }

  async listJobs(accountId: string, emailAccountId: string, limit = 10): Promise<EmailSyncJobView[]> {
    const { rows } = await this.pool.query<{
      id: string;
      mode: EmailSyncJobView["mode"];
      range_days: number;
      state: EmailSyncJobView["state"];
      messages_scanned: number;
      candidates_created: number;
      payments_matched: number;
      error_code: string | null;
      error_message: string | null;
      created_at: Date;
      finished_at: Date | null;
    }>(
      `SELECT id, mode, range_days, state, messages_scanned, candidates_created, payments_matched,
              error_code, error_message, created_at, finished_at
       FROM email_sync_jobs WHERE account_id = $1 AND email_account_id = $2
       ORDER BY seq DESC LIMIT $3`,
      [accountId, emailAccountId, limit],
    );
    return rows.map((r) => ({
      id: r.id,
      mode: r.mode,
      rangeDays: r.range_days,
      state: r.state,
      messagesScanned: r.messages_scanned,
      candidatesCreated: r.candidates_created,
      paymentsMatched: r.payments_matched,
      errorCode: r.error_code,
      errorMessage: r.error_message,
      createdAt: r.created_at.toISOString(),
      finishedAt: r.finished_at ? r.finished_at.toISOString() : null,
    }));
  }

  /** Queues a sync. An omitted range checks new mail. Explicit ranges search the requested window. */
  async startSync(accountId: string, emailAccountId: string, rangeDays?: unknown): Promise<EmailSyncJobView> {
    this.requireGmail();
    if (rangeDays !== undefined && rangeDays !== null && rangeDays !== 90 && rangeDays !== 365) {
      throw new BadRequestException("rangeDays must be 90 or 365");
    }
    const jobId = await transaction(this.pool, async (db) => {
      const acct = await db.query<{ status: string; synced_range_days: number }>(
        "SELECT status, synced_range_days FROM email_accounts WHERE account_id = $1 AND id = $2 FOR UPDATE",
        [accountId, emailAccountId],
      );
      if (!acct.rowCount) throw new NotFoundException();
      if (acct.rows[0].status !== "connected") {
        throw new BadRequestException({ error: "gmail_not_connected", message: "Reconnect Gmail before syncing." });
      }
      const open = await db.query<{ id: string }>(
        "SELECT id FROM email_sync_jobs WHERE account_id = $1 AND email_account_id = $2 AND state IN ('queued','running')",
        [accountId, emailAccountId],
      );
      if (open.rowCount) return open.rows[0].id;
      const synced = acct.rows[0].synced_range_days;
      const requested = typeof rangeDays === "number" ? rangeDays : synced || 90;
      const mode = synced === 0 ? "initial" : requested > synced ? "extend" : rangeDays == null ? "incremental" : "initial";
      const range = mode === "incremental" ? synced : requested;
      // Resume from the last successful page of an interrupted run of the same kind.
      const resume = await db.query<{ page_token: string | null }>(
        `SELECT page_token FROM email_sync_jobs
         WHERE account_id = $1 AND email_account_id = $2 AND state = 'failed' AND mode = $3 AND range_days = $4
           AND error_code = 'sync_interrupted'
           AND created_at >= (SELECT connected_at FROM email_accounts WHERE id = $2)
           AND seq = (SELECT max(seq) FROM email_sync_jobs WHERE email_account_id = $2)
         ORDER BY seq DESC LIMIT 1`,
        [accountId, emailAccountId, mode, range],
      );
      const inserted = await db.query<{ id: string }>(
        `INSERT INTO email_sync_jobs (account_id, email_account_id, mode, range_days, page_token, created_at)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [accountId, emailAccountId, mode, range, resume.rows[0]?.page_token ?? null, this.now()],
      );
      return inserted.rows[0].id;
    });
    this.runInBackground(() => this.runSyncJob(jobId));
    const [job] = (await this.listJobs(accountId, emailAccountId, 10)).filter((j) => j.id === jobId);
    return job;
  }

  async disconnect(accountId: string, emailAccountId: string): Promise<void> {
    const now = this.now();
    const token = await transaction(this.pool, async (db) => {
      const res = await db.query<{ token_ciphertext: string | null }>(
        "SELECT token_ciphertext FROM email_accounts WHERE account_id = $1 AND id = $2 FOR UPDATE",
        [accountId, emailAccountId],
      );
      if (!res.rowCount) throw new NotFoundException();
      await db.query(
        `UPDATE email_accounts SET status = 'disconnected', token_ciphertext = NULL, history_checkpoint = NULL,
                disconnected_at = $3, status_reason = NULL
         WHERE account_id = $1 AND id = $2`,
        [accountId, emailAccountId, now],
      );
      await db.query(
        `UPDATE email_sync_jobs SET state = 'failed', error_code = 'disconnected',
                error_message = 'Gmail was disconnected.', finished_at = $3, lease_until = NULL
         WHERE account_id = $1 AND email_account_id = $2 AND state IN ('queued','running')`,
        [accountId, emailAccountId, now],
      );
      return res.rows[0].token_ciphertext;
    });
    if (token && this.gmail && this.cipher) {
      try {
        await this.gmail.revoke(this.cipher.open(token));
      } catch {
        // Revocation is best effort; the token is already deleted here.
      }
    }
  }

  /** Runs one sync job. Each page's progress is saved, so an interrupted run resumes. */
  async runSyncJob(jobId: string): Promise<void> {
    if (!this.gmail || !this.cipher) return;
    const client = this.gmail;
    const cipher = this.cipher;
    const now = this.now();
    const claimed = await this.pool.query<{
      account_id: string;
      email_account_id: string;
      mode: "initial" | "extend" | "incremental";
      range_days: number;
      page_token: string | null;
      messages_scanned: number;
      candidates_created: number;
      payments_matched: number;
    }>(
      `UPDATE email_sync_jobs SET state = 'running', started_at = COALESCE(started_at, $2), lease_until = $3
       WHERE id = $1 AND (state = 'queued' OR (state = 'running' AND lease_until < $2))
       RETURNING account_id, email_account_id, mode, range_days, page_token,
                 messages_scanned, candidates_created, payments_matched`,
      [jobId, now, new Date(now.getTime() + JOB_LEASE_MS)],
    );
    if (!claimed.rowCount) return;
    const job = claimed.rows[0];
    const acct = await this.pool.query<{
      token_ciphertext: string | null;
      status: string;
      history_checkpoint: string | null;
      last_synced_at: Date | null;
      synced_range_days: number;
      rules_version: number;
    }>(
      `SELECT token_ciphertext, status, history_checkpoint, last_synced_at, synced_range_days, rules_version
       FROM email_accounts
       WHERE account_id = $1 AND id = $2 AND EXISTS (
         SELECT 1 FROM email_sync_jobs WHERE id = $3 AND state = 'running'
       )`,
      [job.account_id, job.email_account_id, jobId],
    );
    if (!acct.rowCount) return;
    const account = acct.rows[0];
    const fail = async (code: string, message: string) => {
      await this.pool.query(
        `UPDATE email_sync_jobs SET state = 'failed', error_code = $2, error_message = $3, finished_at = $4, lease_until = NULL
         WHERE id = $1 AND state = 'running'`,
        [jobId, code, message, this.now()],
      );
      this.logger({ event: "gmail_sync_failed", jobId, accountHash: hashIdentifier(job.account_id), errorCode: code });
    };
    if (!account || account.status !== "connected" || !account.token_ciphertext) {
      await fail("disconnected", "Gmail is not connected.");
      return;
    }
    let token: string;
    try {
      token = cipher.open(account.token_ciphertext);
    } catch {
      // The stored grant can't be opened, for example after EMAIL_TOKEN_ENCRYPTION_KEY changed.
      // Show Reconnect instead of a connected mailbox whose every sync fails.
      await this.markAccessEnded(job.account_id, job.email_account_id, jobId);
      await fail("token_unreadable", "Reconnect Gmail to keep syncing.");
      return;
    }

    let scanned = job.messages_scanned;
    let created = job.candidates_created;
    let matched = job.payments_matched;
    const processIds = async (ids: string[]) => {
      for (const id of ids) {
        const message = await client.getMessage(token, id);
        // Checked on the fetched message: history also lists new Spam, and labels change.
        if (isSpamOrTrash(message.labelIds)) continue;
        const items = parseEmailEvidence(message);
        await transaction(this.pool, async (db) => {
          for (const item of items) {
            const outcome = await ingestEvidence(db, job.account_id, {
              sourceKind: "gmail",
              emailAccountId: job.email_account_id,
              externalMessageId: message.id,
              lineItemKey: item.lineItemKey,
              eventKind: item.eventKind,
              merchantName: item.merchantName,
              plan: item.plan,
              billingAccount: item.billingAccount,
              amountInMinorUnits: item.amountInMinorUnits,
              currency: item.currency,
              cycle: item.cycle,
              cycleInterval: item.cycleInterval,
              paidOn: item.paidOn,
              renewalDate: item.renewalDate,
              trialEndDate: item.trialEndDate,
              invoiceRef: item.invoiceRef,
              recurringSignal: item.recurringSignal,
            }, this.now());
            if (outcome.result === "candidate_created") created += 1;
            if (outcome.result === "renewal_recorded" || outcome.result === "price_change") matched += 1;
          }
        });
        scanned += 1;
      }
    };
    const checkpoint = async (pageToken: string | null) => {
      await this.pool.query(
        `UPDATE email_sync_jobs SET page_token = $2, messages_scanned = $3, candidates_created = $4,
                payments_matched = $5, lease_until = $6
         WHERE id = $1 AND state = 'running'`,
        [jobId, pageToken, scanned, created, matched, new Date(this.now().getTime() + JOB_LEASE_MS)],
      );
    };

    try {
      const startHistory = await client.currentHistoryId(token);
      const needsRulesRescan = account.rules_version < GMAIL_RULES_VERSION;
      let usedHistory = false;
      if (job.mode === "incremental" && account.history_checkpoint && !needsRulesRescan) {
        try {
          let pageToken: string | null = job.page_token;
          do {
            const page = await client.listHistory(token, { startHistoryId: account.history_checkpoint, pageToken });
            await processIds(page.ids);
            pageToken = page.nextPageToken;
            await checkpoint(pageToken);
          } while (pageToken);
          usedHistory = true;
        } catch (error) {
          if (!(error instanceof GmailHistoryExpiredError)) throw error;
        }
      }
      if (!usedHistory) {
        const sinceDays = needsRulesRescan
          ? Math.max(job.range_days, account.synced_range_days || 90)
          : job.mode === "incremental" && account.last_synced_at
            ? Math.max(1, Math.ceil((now.getTime() - account.last_synced_at.getTime()) / 86_400_000) + 1)
            : job.range_days;
        const query = `after:${dateDaysBefore(now, sinceDays)} ${SEARCH_TERMS}`;
        let pageToken: string | null = job.page_token;
        do {
          const page = await client.listMessages(token, { query, pageToken });
          await processIds(page.ids);
          pageToken = page.nextPageToken;
          await checkpoint(pageToken);
        } while (pageToken);
      }
      const finished = this.now();
      await transaction(this.pool, async (db) => {
        // Lock in the same order as reconnect before publishing this job's checkpoint.
        await db.query("SELECT id FROM email_accounts WHERE id = $1 FOR UPDATE", [job.email_account_id]);
        const completed = await db.query(
          `UPDATE email_sync_jobs SET state = 'succeeded', page_token = NULL, finished_at = $2, lease_until = NULL,
                  messages_scanned = $3, candidates_created = $4, payments_matched = $5
           WHERE id = $1 AND state = 'running'`,
          [jobId, finished, scanned, created, matched],
        );
        if (!completed.rowCount) return;
        if (needsRulesRescan) {
          await reconcileLegacyGmailCandidates(db, job.account_id, finished);
        }
        await db.query(
          `UPDATE email_accounts SET history_checkpoint = $3, last_synced_at = $4,
                  synced_range_days = GREATEST(synced_range_days, $5), rules_version = $6
           WHERE account_id = $1 AND id = $2`,
          [job.account_id, job.email_account_id, startHistory, finished, job.range_days, GMAIL_RULES_VERSION],
        );
        if (created > 0) {
          const locale = await accountLocale(db, job.account_id);
          // One summary per sync, never one alert per email.
          await insertNotification(db, job.account_id, {
            kind: "sync_summary",
            title: locale === "th"
              ? `พบ ${created} รายการใน Gmail ที่รอคุณตรวจสอบ`
              : `${created} subscription${created === 1 ? "" : "s"} found in Gmail need your review`,
            body: locale === "th"
              ? "ระบบจะยังไม่เริ่มติดตามจนกว่าคุณจะยืนยันในหน้ารอตรวจสอบ"
              : "Nothing is tracked until you confirm it in Pending Review.",
            dedupeKey: `sync:${jobId}`,
          }, finished);
        }
      });
      this.logger({ event: "gmail_sync_succeeded", jobId, accountHash: hashIdentifier(job.account_id), scanned, created, matched });
    } catch (error) {
      const locale = await accountLocale(this.pool, job.account_id).catch(() => "en" as const);
      if (error instanceof GmailAuthError) {
        await this.markAccessEnded(job.account_id, job.email_account_id, jobId);
        await fail(
          "access_revoked",
          locale === "th"
            ? "สิทธิ์เข้าถึง Gmail หมดอายุแล้ว เชื่อมต่อ Gmail ใหม่แล้วลองอีกครั้ง"
            : "Gmail access has ended. Reconnect Gmail, then retry.",
        );
        return;
      }
      if (error instanceof GmailConfigError) {
        // The server's Google setup is at fault; the user's grant may still be fine, so keep it.
        await this.pool.query(
          "UPDATE email_sync_jobs SET messages_scanned = $2, candidates_created = $3, payments_matched = $4 WHERE id = $1",
          [jobId, scanned, created, matched],
        );
        await fail(
          "gmail_setup",
          locale === "th"
            ? "เซิร์ฟเวอร์นี้ยังตั้งค่าการเชื่อมต่อ Gmail ไม่สมบูรณ์ การเชื่อมต่อของคุณยังอยู่ กรุณาลองใหม่ภายหลัง"
            : "Gmail sync isn’t set up correctly on this server. Your connection is kept; try again later.",
        );
        return;
      }
      await this.pool.query(
        "UPDATE email_sync_jobs SET messages_scanned = $2, candidates_created = $3, payments_matched = $4 WHERE id = $1",
        [jobId, scanned, created, matched],
      );
      await fail(
        "sync_interrupted",
        locale === "th"
          ? "การค้นหาหยุดลงก่อนเสร็จสมบูรณ์ กดลองใหม่เพื่อค้นหาต่อจากจุดเดิม"
          : "The sync stopped before it finished. Retry to continue from where it stopped.",
      );
    }
  }

  /**
   * The mailbox's grant no longer works. Google gives one generic answer whether access expired
   * (seven days for an app in Testing), was removed in the Google Account, or the password
   * changed, so the reason names none of them.
   */
  private async markAccessEnded(accountId: string, emailAccountId: string, jobId: string): Promise<void> {
    await this.pool.query(
      `UPDATE email_accounts SET status = 'revoked', token_ciphertext = NULL, history_checkpoint = NULL,
              status_reason = 'Gmail access has ended.'
       WHERE account_id = $1 AND id = $2
         AND EXISTS (SELECT 1 FROM email_sync_jobs WHERE id = $3 AND state = 'running')`,
      [accountId, emailAccountId, jobId],
    );
  }

  /** Picks up queued work and work whose lease expired, for example after a restart. */
  async processPending(limit = 10): Promise<number> {
    const now = this.now();
    const { rows } = await this.pool.query<{ id: string }>(
      `SELECT id FROM email_sync_jobs
       WHERE state = 'queued' OR (state = 'running' AND lease_until < $1)
       ORDER BY seq LIMIT $2`,
      [now, limit],
    );
    for (const row of rows) await this.runSyncJob(row.id);
    return rows.length;
  }

  merchantKeyFor(name: string): string {
    return normalizeMerchantKey(name);
  }
}
