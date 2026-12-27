"use client";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ArrowsClockwiseIcon, EnvelopeSimpleIcon } from "@phosphor-icons/react";
import { announceReviewChange, reviewApi, type EmailAccount, type EmailSyncJob } from "../lib/review-api";
import { gmailOutcomeMessage, type GmailConnectOutcome, gmailAccessEndedText, gmailTestingNote } from "../lib/gmail-connect";
import { pickCatalog, type Locale } from "../lib/i18n";
import { receiptsCatalog } from "../lib/i18n/messages/receipts";
import { billsCatalog } from "../lib/i18n/messages/bills";
import { useCatalog, useLocale, useMessages } from "../lib/i18n/react";
import { ActionLabel } from "./loading-ui";

type Range = 90 | 365;

function isRunning(job: EmailSyncJob | null | undefined): boolean {
  return Boolean(job && (job.state === "queued" || job.state === "running"));
}

function jobSummary(job: EmailSyncJob, locale: Locale): string {
  const t = pickCatalog(receiptsCatalog, locale).gmail;
  const range = job.rangeDays >= 365 ? t.range12Months : t.rangeDays(job.rangeDays);
  switch (job.state) {
    case "queued":
    case "running":
      return t.searchingModal(range);
    case "succeeded":
      return t.searchedModal(
        job.mode === "incremental" ? t.newMail : range,
        job.messagesScanned,
        job.candidatesCreated,
      );
    case "failed": {
      const codeMap = t.jobErrors as Record<string, string>;
      if (job.errorCode && job.errorCode in codeMap) return codeMap[job.errorCode];
      if (locale === "th") return t.lastSearchFailed;
      return job.errorMessage ?? t.lastSearchFailed;
    }
  }
}

function gmailStepError(err: unknown, fallback: string, locale: Locale): string {
  const codeMap = pickCatalog(receiptsCatalog, locale).gmail.jobErrors as Record<string, string>;
  const code = err && typeof err === "object" && "code" in err ? (err as { code?: unknown }).code : undefined;
  if (typeof code === "string" && code in codeMap) return codeMap[code];
  if (locale === "th") return fallback;
  return err instanceof Error && !err.message.startsWith("HTTP ") ? err.message : fallback;
}

/**
 * The Gmail step of the Add a bill overlay. Nothing connects or searches until the user picks
 * an action here; results only ever wait in Pending Review for confirmation.
 */
export function GmailStep({
  returned,
  onOpenReview,
  onScan,
  onManual,
}: {
  returned?: { outcome: GmailConnectOutcome; range: Range };
  onOpenReview: () => void;
  onScan: () => void;
  onManual: () => void;
}) {
  const { locale } = useLocale();
  const common = useMessages();
  const rT = useCatalog(receiptsCatalog);
  const t = rT.gmail;
  const scanT = rT.scan;
  const flowT = useCatalog(billsCatalog).addFlow;
  const [available, setAvailable] = useState<boolean | null>(null);
  const [testing, setTesting] = useState(false);
  const [accounts, setAccounts] = useState<EmailAccount[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [range, setRange] = useState<Range | 0>(returned?.range ?? 90);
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
      if (mountedRef.current) setLoadError(t.checkConnectionError);
      return null;
    }
  }, [t.checkConnectionError]);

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
      const { authorizationUrl } = await reviewApi.connectGmail(range || 90, true);
      window.location.assign(authorizationUrl);
    } catch (err) {
      setError(gmailStepError(err, t.connectFailed, locale));
      setBusy(null);
    }
  }

  async function search() {
    if (!selected || busy || running) return;
    setBusy("search");
    setError("");
    try {
      await reviewApi.sync(selected.id, range || undefined);
      setStarted(true);
      announceReviewChange();
      await load();
    } catch (err) {
      setError(gmailStepError(err, t.startSearchFailed, locale));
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
            <ArrowsClockwiseIcon size={16} aria-hidden="true" /> {common.actions.retry}
          </button>
          <button type="button" className="pulse-btn pulse-btn-surface" onClick={onManual}>
            {scanT.enterManually}
          </button>
        </div>
      </div>
    );
  }

  if (available === null) return <p role="status" className="pulse-section-sub">{t.checkingGmail}</p>;

  if (!available) {
    return (
      <div className="pulse-scan-panel">
        <p className="pulse-scan-panel-title">{t.notSetUpTitle}</p>
        <p className="pulse-section-sub">{t.notSetUpBody}</p>
        <div className="pulse-scan-actions">
          <button type="button" className="pulse-btn pulse-btn-dark" onClick={onScan}>
            {flowT.scanTitle}
          </button>
          <button type="button" className="pulse-btn pulse-btn-surface" onClick={onManual}>
            {scanT.enterManually}
          </button>
        </div>
      </div>
    );
  }

  const latest = selected?.latestJob ?? null;
  const outcome = returned && !started ? gmailOutcomeMessage(returned.outcome, testing, locale) : null;
  const rangeSelect = (
    <label className="pulse-field" htmlFor={`${fieldId}-range`}>
      <span>{t.searchRange}</span>
      <select
        id={`${fieldId}-range`}
        className="pulse-select"
        value={range}
        disabled={running || busy !== null}
        onChange={(e) => setRange(Number(e.target.value) as Range)}
      >
        {selected && selected.syncedRangeDays > 0 && <option value={0}>{t.onlyNew}</option>}
        <option value={90}>{t.range90Option}</option>
        <option value={365}>{t.range365Option}</option>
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
      {outcome && <p role={outcome.tone === "alert" ? "alert" : "status"} className={`pulse-banner pulse-banner-${outcome.tone}`}>{outcome.text}</p>}
      <p className="pulse-section-sub">{t.description}</p>

      {connected.length === 0 ? (
        <div className="pulse-scan-panel">
          <span className="pulse-scan-panel-icon" aria-hidden="true">
            <EnvelopeSimpleIcon size={22} weight="bold" />
          </span>
          <p className="pulse-scan-panel-title">
            {accounts.some((a) => a.status === "revoked") ? t.reconnectToSearch : t.connectGmail}
          </p>
          {accounts.some((a) => a.status === "revoked") && (
            <p className="pulse-section-sub">{gmailAccessEndedText(testing, locale)}</p>
          )}
          {rangeSelect}
          <p className="pulse-section-sub">{t.googleOpensNext}</p>
          {testing && <p className="pulse-section-sub pulse-gmail-testing">{gmailTestingNote(locale)}</p>}
          <div className="pulse-scan-actions">
            <button type="button" className="pulse-btn pulse-btn-dark" disabled={busy === "connect"} onClick={() => void connect()}>
              <ActionLabel idle={t.connectGmail} busy={t.openingGoogle} isBusy={busy === "connect"} />
            </button>
          </div>
        </div>
      ) : (
        <div className="pulse-scan-panel">
          {connected.length > 1 ? (
            <label className="pulse-field" htmlFor={`${fieldId}-account`}>
              <span>{t.gmailAccount}</span>
              <select
                id={`${fieldId}-account`}
                className="pulse-select"
                value={selectedId}
                disabled={running || busy !== null}
                onChange={(e) => { setSelectedId(e.target.value); setRange(90); setStarted(false); }}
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
          {!outcome && <strong>{t.connectedLabel}</strong>}
          {rangeSelect}
          {latest && (
            <p className="pulse-section-sub" aria-live="polite">
              {isRunning(latest) && <span className="pulse-updating-dot" aria-hidden="true" />} {jobSummary(latest, locale)}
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
                idle={running ? t.searchingBtn : latest?.state === "failed" ? common.actions.retry : t.searchGmailBtn}
                busy={t.starting}
                isBusy={busy === "search"}
              />
            </button>
            {(started || latest) && (
              <button type="button" className="pulse-btn pulse-btn-surface" onClick={onOpenReview}>
                {t.openPendingReview}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
