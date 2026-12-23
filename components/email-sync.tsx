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
  GMAIL_TESTING_NOTE,
  gmailAccessEndedText,
  gmailOutcomeMessage,
  readGmailOutcome,
  type GmailConnectOutcome,
} from "../lib/gmail-connect";
import { ActionLabel } from "./loading-ui";

function jobLabel(job: EmailSyncJob | null): string {
  if (!job) return "Not synced yet.";
  const range = job.rangeDays >= 365 ? "the last 12 months" : `the last ${job.rangeDays} days`;
  switch (job.state) {
    case "queued":
    case "running":
      return `Searching ${range}… You can leave this page; results wait in Pending Review.`;
    case "succeeded":
      return `Searched ${job.mode === "incremental" ? "new mail" : range}: ${job.messagesScanned} message${job.messagesScanned === 1 ? "" : "s"} checked, ${job.candidatesCreated} new to review, ${job.paymentsMatched} payment${job.paymentsMatched === 1 ? "" : "s"} matched to your subscriptions.`;
    case "failed":
      return job.errorMessage ?? "The last sync did not finish.";
  }
}

/**
 * Gmail connection, sync range and status, plus the "stop suggesting" rules users can
 * inspect and revoke.
 */
export function EmailSyncSection() {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [testing, setTesting] = useState(false);
  const [outcome, setOutcome] = useState<GmailConnectOutcome | null>(null);
  const [accounts, setAccounts] = useState<EmailAccount[]>([]);
  const [rules, setRules] = useState<IgnoreRule[]>([]);
  const [range, setRange] = useState<90 | 365>(90);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const [result, ruleList] = await Promise.all([reviewApi.emailAccounts(), reviewApi.ignoreRules()]);
      setAvailable(result.gmailAvailable);
      setTesting(result.gmailTesting === true);
      setAccounts(result.accounts);
      setRules(ruleList);
      setError("");
      return result.accounts;
    } catch {
      setError("Couldn’t load email sync settings.");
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
    url.searchParams.delete("gmail");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, [load]);

  const outcomeMessage = outcome ? gmailOutcomeMessage(outcome, testing) : null;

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
      setError(err instanceof Error && !err.message.startsWith("HTTP ") ? err.message : "Couldn’t start connecting Gmail.");
      setBusy(null);
    }
  }

  async function sync(account: EmailAccount, rangeDays?: 90 | 365) {
    setBusy(account.id);
    setError("");
    try {
      await reviewApi.sync(account.id, rangeDays);
      setMessage(rangeDays === 365 ? "Searching the last 12 months for yearly subscriptions." : "Checking for new receipts.");
      await load();
    } catch (err) {
      setError(err instanceof Error && !err.message.startsWith("HTTP ") ? err.message : "Couldn’t start the sync.");
    } finally {
      setBusy(null);
    }
  }

  async function disconnect(account: EmailAccount) {
    setBusy(account.id);
    setError("");
    try {
      await reviewApi.disconnect(account.id);
      setMessage(`Disconnected ${account.address}. Syncing stopped and access was removed. Items already found stay in WhatSubb.`);
      await load();
    } catch {
      setError("Couldn’t disconnect Gmail. Try again.");
    } finally {
      setBusy(null);
    }
  }

  async function revoke(rule: IgnoreRule) {
    setBusy(rule.id);
    try {
      await reviewApi.revokeRule(rule.id);
      setMessage(`WhatSubb will suggest ${rule.serviceLabel} again.`);
      await load();
    } catch {
      setError("Couldn’t update this rule. Try again.");
    } finally {
      setBusy(null);
    }
  }

  const activeRules = rules.filter((r) => r.status === "active");

  return (
    <section className="pulse-card" id="email-sync" aria-labelledby="email-sync-heading">
      <h2 id="email-sync-heading" className="pulse-section-title">
        <EnvelopeSimpleIcon size={18} aria-hidden="true" /> Find subscriptions in Gmail
      </h2>
      <p className="pulse-section-sub">
        WhatSubb asks for read-only access and searches for receipts and invoices. Nothing is tracked until you confirm it in
        Pending Review. Email text is read once and not kept.
      </p>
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
              <ActionLabel idle="Try again" busy="Opening Google…" isBusy={busy === "connect"} />
            </button>
          )}
        </div>
      )}
      {message && <p role="status" className="pulse-banner pulse-banner-notice">{message}</p>}
      {error && <p role="alert" className="pulse-banner pulse-banner-alert">{error}</p>}

      {available === false && (
        <p className="pulse-section-sub">Gmail sync isn’t set up on this server yet. You can still scan receipts or add subscriptions yourself.</p>
      )}
      {available && testing && <p className="pulse-section-sub pulse-gmail-testing">{GMAIL_TESTING_NOTE}</p>}

      {accounts.map((account) => (
        <div key={account.id} className="pulse-sync-row">
          <div>
            <strong>{account.address}</strong>
            <small>
              {account.status === "connected"
                ? `Connected · Searched ${account.syncedRangeDays >= 365 ? "12 months" : `${account.syncedRangeDays || 90} days`}`
                : account.status === "revoked"
                  ? gmailAccessEndedText(testing)
                  : "Disconnected. Syncing is off. Reconnect to search this mailbox again."}
            </small>
            <small aria-live="polite">{jobLabel(account.latestJob)}</small>
          </div>
          {account.status === "connected" ? (
            <div className="pulse-attach-actions">
              <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" disabled={busy === account.id || running} onClick={() => void sync(account)}>
                <ArrowsClockwiseIcon size={14} aria-hidden="true" />
                <ActionLabel idle={account.latestJob?.state === "failed" ? "Retry" : "Sync now"} busy="Starting…" isBusy={busy === account.id} />
              </button>
              {account.syncedRangeDays < 365 && (
                <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" disabled={busy === account.id || running} onClick={() => void sync(account, 365)}>
                  Search 12 months
                </button>
              )}
              <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-danger-outline" disabled={busy === account.id} onClick={() => void disconnect(account)}>
                Disconnect
              </button>
            </div>
          ) : (
            <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-dark" disabled={!available || busy === "connect"} onClick={() => void connect()}>
              Reconnect Gmail
            </button>
          )}
        </div>
      ))}

      {available && !accounts.some((a) => a.status === "connected") && (
        <div className="pulse-sync-connect">
          <label className="pulse-field">
            <span>Search range</span>
            <select className="pulse-select" value={range} onChange={(e) => setRange(Number(e.target.value) as 90 | 365)}>
              <option value={90}>Last 90 days</option>
              <option value={365}>Last 12 months (finds yearly plans)</option>
            </select>
          </label>
          <button type="button" className="pulse-btn pulse-btn-dark" disabled={busy === "connect"} onClick={() => void connect()}>
            <ActionLabel idle="Connect Gmail" busy="Opening Google…" isBusy={busy === "connect"} />
          </button>
        </div>
      )}

      <h3 className="pulse-subsection-title">Services you stopped suggesting</h3>
      {activeRules.length === 0 ? (
        <p className="pulse-section-sub">None. When you dismiss an item with “Stop suggesting this service for this account”, it appears here.</p>
      ) : (
        <ul className="pulse-rule-list">
          {activeRules.map((rule) => (
            <li key={rule.id}>
              <span>{rule.serviceLabel}{rule.accountLabel ? ` · ${rule.accountLabel}` : ""}</span>
              <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" disabled={busy === rule.id} onClick={() => void revoke(rule)} aria-label={`Suggest ${rule.serviceLabel} again`}>
                Suggest again
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
