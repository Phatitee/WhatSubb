"use client";
import { useCallback, useEffect, useState } from "react";
import { ArrowsClockwiseIcon, EnvelopeSimpleIcon } from "@phosphor-icons/react";
import {
  announceReviewChange,
  reviewApi,
  type EmailAccount,
  type EmailSyncJob,
  type IgnoreRule,
} from "../lib/review-api";
import {
  gmailAccessEndedText,
  gmailOutcomeMessage,
  gmailTestingNote,
  readGmailOutcome,
  type GmailConnectOutcome,
} from "../lib/gmail-connect";
import { pickCatalog, type Locale } from "../lib/i18n";
import { receiptsCatalog } from "../lib/i18n/messages/receipts";
import { useCatalog, useLocale, useMessages } from "../lib/i18n/react";
import { useReview } from "./review-center";
import { ActionLabel, InlineRetryCard } from "./loading-ui";

function jobLabel(job: EmailSyncJob | null, locale: Locale): string {
  const t = pickCatalog(receiptsCatalog, locale).gmail;
  if (!job) return t.notSynced;
  const range = job.rangeDays >= 365 ? t.range12Months : t.rangeDays(job.rangeDays);
  switch (job.state) {
    case "queued":
    case "running":
      return t.searchingAccount(range);
    case "succeeded":
      return t.searchedAccount(
        job.mode === "incremental" ? t.newMail : range,
        job.messagesScanned,
        job.candidatesCreated,
        job.paymentsMatched,
      );
    case "failed": {
      const codeMap = t.jobErrors as Record<string, string>;
      if (job.errorCode && job.errorCode in codeMap) return codeMap[job.errorCode];
      if (locale === "th") return t.lastSyncFailed;
      return job.errorMessage ?? t.lastSyncFailed;
    }
  }
}

function gmailActionError(err: unknown, fallback: string, locale: Locale): string {
  const codeMap = pickCatalog(receiptsCatalog, locale).gmail.jobErrors as Record<string, string>;
  const code = err && typeof err === "object" && "code" in err ? (err as { code?: unknown }).code : undefined;
  if (typeof code === "string" && code in codeMap) return codeMap[code];
  if (locale === "th") return fallback;
  return err instanceof Error && !err.message.startsWith("HTTP ") ? err.message : fallback;
}

/**
 * Gmail connection, sync range and status, plus the "stop suggesting" rules users can
 * inspect and revoke.
 */
export function EmailSyncSection() {
  const { locale } = useLocale();
  const common = useMessages();
  const review = useReview();
  const t = useCatalog(receiptsCatalog).gmail;
  const [choices, setChoices] = useState<Record<string, 0 | 90 | 365>>({});
  const [available, setAvailable] = useState<boolean | null>(null);
  const [testing, setTesting] = useState(false);
  const [outcome, setOutcome] = useState<GmailConnectOutcome | null>(null);
  const [accounts, setAccounts] = useState<EmailAccount[]>([]);
  const [rules, setRules] = useState<IgnoreRule[]>([]);
  const [range, setRange] = useState<90 | 365>(90);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [loadFailed, setLoadFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const [result, ruleList] = await Promise.all([reviewApi.emailAccounts(), reviewApi.ignoreRules()]);
      setAvailable(result.gmailAvailable);
      setTesting(result.gmailTesting === true);
      setAccounts(result.accounts);
      setRules(ruleList);
      setLoadFailed(false);
      return result.accounts;
    } catch {
      setLoadFailed(true);
      return null;
    }
  }, []);

  useEffect(() => {
    void load();
    // Google sends the browser back with ?gmail=<outcome>. Read it once, then drop it from the
    // address so a reload doesn't repeat the message.
    const url = new URL(window.location.href);
    const returned = readGmailOutcome(url.searchParams.get("gmail"));
    if (!returned) return;
    setOutcome(returned);
    if (url.searchParams.get("rangeDays") === "365") setRange(365);
    url.searchParams.delete("rangeDays");
    url.hash = "email-sync";
    url.searchParams.delete("gmail");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, [load]);

  const outcomeMessage = outcome ? gmailOutcomeMessage(outcome, testing, locale) : null;

  // Follow a running sync so the status and the bell update when it finishes.
  const running = accounts.some((a) => a.latestJob && (a.latestJob.state === "queued" || a.latestJob.state === "running"));
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(async () => {
      const next = await load();
      if (next && !next.some((a) => a.latestJob && (a.latestJob.state === "queued" || a.latestJob.state === "running"))) {
        announceReviewChange({ billsChanged: true });
      }
    }, 3000);
    return () => window.clearInterval(timer);
  }, [running, load]);

  async function connect() {
    setBusy("connect");
    setError("");
    setOutcome(null);
    try {
      const { authorizationUrl } = await reviewApi.connectGmail(range);
      window.location.assign(authorizationUrl);
    } catch (err) {
      setError(gmailActionError(err, t.connectFailed, locale));
      setBusy(null);
    }
  }

  async function sync(account: EmailAccount, rangeDays?: 90 | 365) {
    setBusy(account.id);
    setError("");
    setOutcome(null);
    setMessage("");
    try {
      await reviewApi.sync(account.id, rangeDays);
      announceReviewChange();
      await load();
    } catch (err) {
      setError(gmailActionError(err, t.syncFailed, locale));
    } finally {
      setBusy(null);
    }
  }

  async function disconnect(account: EmailAccount) {
    setBusy(account.id);
    setError("");
    setOutcome(null);
    setMessage("");
    try {
      await reviewApi.disconnect(account.id);
      setMessage(t.disconnectedNotice(account.address));
      await load();
    } catch {
      setError(t.disconnectFailed);
    } finally {
      setBusy(null);
    }
  }

  async function revoke(rule: IgnoreRule) {
    setBusy(rule.id);
    try {
      await reviewApi.revokeRule(rule.id);
      setMessage(t.revokedNotice(rule.serviceLabel));
      await load();
    } catch {
      setError(t.revokeFailed);
    } finally {
      setBusy(null);
    }
  }

  const activeRules = rules.filter((r) => r.status === "active");

  return (
    <section className="pulse-card" id="email-sync" aria-labelledby="email-sync-heading">
      <h2 id="email-sync-heading" className="pulse-section-title">
        <EnvelopeSimpleIcon size={18} aria-hidden="true" /> {t.heading}
      </h2>
      <p className="pulse-section-sub">{t.description}</p>
      {outcomeMessage && (
        <div
          role={outcomeMessage.tone === "alert" ? "alert" : "status"}
          className={`pulse-banner ${outcomeMessage.tone === "alert" ? "pulse-banner-alert" : "pulse-banner-notice"} pulse-gmail-outcome`}
        >
          <p>{outcomeMessage.text}</p>
          {outcomeMessage.retry && available && (
            <button
              type="button"
              className="pulse-btn pulse-btn-sm pulse-btn-dark"
              disabled={busy === "connect"}
              onClick={() => void connect()}
            >
              <ActionLabel idle={common.actions.retry} busy={t.openingGoogle} isBusy={busy === "connect"} />
            </button>
          )}
        </div>
      )}
      {message && <p role="status" className="pulse-banner pulse-banner-notice">{message}</p>}
      {error && <p role="alert" className="pulse-banner pulse-banner-alert">{error}</p>}

      {loadFailed && (
        <InlineRetryCard
          message={t.loadSettingsError}
          retrying={retrying}
          onRetry={() => {
            setRetrying(true);
            void load().finally(() => setRetrying(false));
          }}
        />
      )}
      {available === false && (
        <p className="pulse-section-sub">{t.unavailableNote}</p>
      )}
      {available && testing && <p className="pulse-section-sub pulse-gmail-testing">{gmailTestingNote(locale)}</p>}

      {accounts.map((account) => {
        const days = choices[account.id] ?? (account.syncedRangeDays > 0 ? 0 : range);
        return (
          <div key={account.id} className="pulse-sync-row">
            <div>
              <strong>{account.address}</strong>
              <small>
                {account.status === "connected"
                  ? t.connectedLabel
                  : account.status === "revoked"
                    ? gmailAccessEndedText(testing, locale)
                    : t.disconnectedMeta}
              </small>
              <small aria-live="polite">{jobLabel(account.latestJob, locale)}</small>
              {account.latestJob?.state === "succeeded" && account.latestJob.candidatesCreated > 0 &&
                review && (review.summary?.pendingCount ?? 0) > 0 && (
                  <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-accent"
                    onClick={() => review.open({ tab: "pending" })}>
                    {t.openPendingReview}
                  </button>
                )}
            </div>
            {account.status === "connected" ? (
              <div className="pulse-gmail-controls">
                <label className="pulse-field">
                  <span>{t.searchRange}</span>
                  <select className="pulse-select" value={days} disabled={busy !== null || running}
                    onChange={(event) => setChoices({ ...choices, [account.id]: Number(event.target.value) as 0 | 90 | 365 })}>
                    {account.syncedRangeDays > 0 && <option value={0}>{t.onlyNew}</option>}
                    <option value={90}>{t.range90Option}</option>
                    <option value={365}>{t.range365Option}</option>
                  </select>
                </label>
                <button type="button" className="pulse-btn pulse-btn-dark" disabled={!available || busy !== null || running} onClick={() => void sync(account, days || undefined)}>
                  <ArrowsClockwiseIcon size={16} aria-hidden="true" />
                  <ActionLabel idle={t.searchGmailBtn} busy={t.starting} isBusy={busy === account.id} />
                </button>
                <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-danger-outline" disabled={busy === account.id} onClick={() => void disconnect(account)}>
                  {t.disconnect}
                </button>
              </div>
            ) : (
              <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-dark" disabled={!available || busy === "connect"} onClick={() => void connect()}>
                {t.reconnectGmail}
              </button>
            )}
          </div>
        );
      })}

      {available && accounts.length === 0 && (
        <div className="pulse-sync-connect">
          <label className="pulse-field">
            <span>{t.searchRange}</span>
            <select className="pulse-select" value={range} onChange={(e) => setRange(Number(e.target.value) as 90 | 365)}>
              <option value={90}>{t.range90Option}</option>
              <option value={365}>{t.range365Option}</option>
            </select>
          </label>
          <button type="button" className="pulse-btn pulse-btn-dark" disabled={busy === "connect"} onClick={() => void connect()}>
            <ActionLabel idle={t.connectGmail} busy={t.openingGoogle} isBusy={busy === "connect"} />
          </button>
        </div>
      )}

      {available !== null && (
        <>
          <h3 className="pulse-subsection-title">{t.stoppedSuggestingHeading}</h3>
          {activeRules.length === 0 ? (
            <p className="pulse-section-sub">{t.stoppedSuggestingEmpty}</p>
          ) : (
            <ul className="pulse-rule-list">
              {activeRules.map((rule) => (
                <li key={rule.id}>
                  <span>{rule.serviceLabel}{rule.accountLabel ? ` · ${rule.accountLabel}` : ""}</span>
                  <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" disabled={busy === rule.id} onClick={() => void revoke(rule)} aria-label={t.suggestAgainAria(rule.serviceLabel)}>
                    {t.suggestAgain}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
