"use client";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ArrowsClockwiseIcon, EnvelopeSimpleIcon } from "@phosphor-icons/react";
import { announceReviewChange, reviewApi, type EmailAccount, type EmailSyncJob } from "../lib/review-api";
import { GMAIL_TESTING_NOTE, gmailAccessEndedText } from "../lib/gmail-connect";
import { ActionLabel } from "./loading-ui";

type Range = 90 | 365;

const RANGE_LABEL: Record<Range, string> = {
  90: "Last 90 days",
  365: "Last 12 months (finds yearly plans)",
};

function isRunning(job: EmailSyncJob | null | undefined): boolean {
  return Boolean(job && (job.state === "queued" || job.state === "running"));
}

function jobSummary(job: EmailSyncJob): string {
  const range = job.rangeDays >= 365 ? "the last 12 months" : `the last ${job.rangeDays} days`;
  switch (job.state) {
    case "queued":
    case "running":
      return `Searching ${range}… You can close this; results wait in Pending Review.`;
    case "succeeded":
      return `Searched ${job.mode === "incremental" ? "new mail" : range}: ${job.messagesScanned} message${
        job.messagesScanned === 1 ? "" : "s"
      } checked, ${job.candidatesCreated} new to review.`;
    case "failed":
      return job.errorMessage ?? "The last search did not finish. Try again.";
  }
}

/**
 * The Gmail step of the Add a bill overlay. Nothing connects or searches until the user picks
 * an action here; results only ever wait in Pending Review for confirmation.
 */
export function GmailStep({
  onOpenReview,
  onScan,
  onManual,
}: {
  onOpenReview: () => void;
  onScan: () => void;
  onManual: () => void;
}) {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [testing, setTesting] = useState(false);
  const [accounts, setAccounts] = useState<EmailAccount[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [range, setRange] = useState<Range>(90);
  const [busy, setBusy] = useState<"connect" | "search" | null>(null);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [started, setStarted] = useState(false);
  const mountedRef = useRef(true);
  const fieldId = useId();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const result = await reviewApi.emailAccounts();
      if (!mountedRef.current) return null;
      setAvailable(result.gmailAvailable);
      setTesting(result.gmailTesting === true);
      setAccounts(result.accounts);
      setLoadError("");
      setSelectedId((current) => {
        if (current && result.accounts.some((a) => a.id === current && a.status === "connected")) return current;
        return result.accounts.find((a) => a.status === "connected")?.id ?? "";
      });
      return result.accounts;
    } catch {
      if (mountedRef.current) setLoadError("Couldn’t check your Gmail connection.");
      return null;
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const connected = accounts.filter((a) => a.status === "connected");
  const selected = connected.find((a) => a.id === selectedId) ?? null;
  const running = isRunning(selected?.latestJob);

  // Follow a running search so the status and the bell update when it ends.
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(async () => {
      const next = await load();
      if (next && !next.some((a) => isRunning(a.latestJob))) {
        announceReviewChange({ billsChanged: true });
      }
    }, 3000);
    return () => window.clearInterval(timer);
  }, [running, load]);

  async function connect() {
    setBusy("connect");
    setError("");
    try {
      const { authorizationUrl } = await reviewApi.connectGmail(range);
      window.location.assign(authorizationUrl);
    } catch (err) {
      setError(err instanceof Error && !err.message.startsWith("HTTP ") ? err.message : "Couldn’t start connecting Gmail.");
      setBusy(null);
    }
  }

  async function search() {
    if (!selected || busy || running) return;
    setBusy("search");
    setError("");
    try {
      await reviewApi.sync(selected.id, range);
      setStarted(true);
      announceReviewChange();
      await load();
    } catch (err) {
      setError(err instanceof Error && !err.message.startsWith("HTTP ") ? err.message : "Couldn’t start the search.");
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  }

  if (loadError) {
    return (
      <div className="pulse-scan-panel" role="alert">
        <p className="pulse-scan-panel-title">{loadError}</p>
        <div className="pulse-scan-actions">
          <button type="button" className="pulse-btn pulse-btn-dark" onClick={() => void load()}>
            <ArrowsClockwiseIcon size={16} aria-hidden="true" /> Try again
          </button>
          <button type="button" className="pulse-btn pulse-btn-surface" onClick={onManual}>
            Enter manually
          </button>
        </div>
      </div>
    );
  }

  if (available === null) return <p role="status" className="pulse-section-sub">Checking Gmail…</p>;

  if (!available) {
    return (
      <div className="pulse-scan-panel">
        <p className="pulse-scan-panel-title">Gmail search isn’t set up yet</p>
        <p className="pulse-section-sub">You can scan a receipt or enter the bill yourself instead.</p>
        <div className="pulse-scan-actions">
          <button type="button" className="pulse-btn pulse-btn-dark" onClick={onScan}>
            Scan receipt
          </button>
          <button type="button" className="pulse-btn pulse-btn-surface" onClick={onManual}>
            Enter manually
          </button>
        </div>
      </div>
    );
  }

  const latest = selected?.latestJob ?? null;
  const rangeSelect = (
    <label className="pulse-field" htmlFor={`${fieldId}-range`}>
      <span>Search range</span>
      <select
        id={`${fieldId}-range`}
        className="pulse-select"
        value={range}
        disabled={running || busy !== null}
        onChange={(e) => setRange(Number(e.target.value) as Range)}
      >
        <option value={90}>{RANGE_LABEL[90]}</option>
        <option value={365}>{RANGE_LABEL[365]}</option>
      </select>
    </label>
  );

  return (
    <div className="pulse-scan-step">
      {error && (
        <p role="alert" className="pulse-banner pulse-banner-alert">
          {error}
        </p>
      )}
      <p className="pulse-section-sub">
        WhatSubb asks for read-only access and looks for receipts and invoices. Nothing is tracked until you confirm it
        in Pending Review. Email text is read once and not kept.
      </p>

      {connected.length === 0 ? (
        <div className="pulse-scan-panel">
          <span className="pulse-scan-panel-icon" aria-hidden="true">
            <EnvelopeSimpleIcon size={22} weight="bold" />
          </span>
          <p className="pulse-scan-panel-title">
            {accounts.some((a) => a.status === "revoked") ? "Reconnect Gmail to search again" : "Connect Gmail"}
          </p>
          {accounts.some((a) => a.status === "revoked") && (
            <p className="pulse-section-sub">{gmailAccessEndedText(testing)}</p>
          )}
          {rangeSelect}
          <p className="pulse-section-sub">Google opens next. The first search starts after you allow access.</p>
          {testing && <p className="pulse-section-sub pulse-gmail-testing">{GMAIL_TESTING_NOTE}</p>}
          <div className="pulse-scan-actions">
            <button type="button" className="pulse-btn pulse-btn-dark" disabled={busy === "connect"} onClick={() => void connect()}>
              <ActionLabel idle="Connect Gmail" busy="Opening Google…" isBusy={busy === "connect"} />
            </button>
          </div>
        </div>
      ) : (
        <div className="pulse-scan-panel">
          {connected.length > 1 ? (
            <label className="pulse-field" htmlFor={`${fieldId}-account`}>
              <span>Gmail account</span>
              <select
                id={`${fieldId}-account`}
                className="pulse-select"
                value={selectedId}
                disabled={running || busy !== null}
                onChange={(e) => setSelectedId(e.target.value)}
              >
                {connected.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.address}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p className="pulse-scan-panel-title">{connected[0].address}</p>
          )}
          {rangeSelect}
          {latest && (
            <p className="pulse-section-sub" aria-live="polite">
              {isRunning(latest) && <span className="pulse-updating-dot" aria-hidden="true" />} {jobSummary(latest)}
            </p>
          )}
          <div className="pulse-scan-actions">
            <button
              type="button"
              className="pulse-btn pulse-btn-dark"
              disabled={!selected || running || busy !== null}
              onClick={() => void search()}
            >
              <ArrowsClockwiseIcon size={16} aria-hidden="true" />
              <ActionLabel
                idle={running ? "Searching…" : latest?.state === "failed" ? "Try again" : "Search Gmail"}
                busy="Starting…"
                isBusy={busy === "search"}
              />
            </button>
            {(started || latest) && (
              <button type="button" className="pulse-btn pulse-btn-surface" onClick={onOpenReview}>
                Open Pending Review
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
