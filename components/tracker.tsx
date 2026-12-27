"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react";
import {
  clearAccountCache,
  formatUpdatedTime,
  getCachedAccountBills,
  setCachedAccountBills,
} from "../lib/session-cache";
import {
  api,
  ApiError,
  accountBill,
  type AccountProfile,
} from "../lib/tracker-api";
import { useRegisterAppHeader } from "./app-shell";
import { findTemplate } from "../lib/templates";
import { BillDashboard, billDate } from "./bill-dashboard";
import { TemplateMark } from "./template-picker";
import {
  InlineRetryCard,
  ScheduleSkeleton,
  useDelayedVisible,
  useSlowWait,
} from "./loading-ui";
import { localToday, useBillMutations } from "./use-bill-mutations";
import { ReviewBanner } from "./review-center";
import { BILLS_CHANGED_EVENT } from "../lib/review-api";
import { isActiveBill } from "../lib/bills";
import { scheduleCatalog } from "../lib/i18n/messages/schedule";
import { useCatalog, useLocale, useMessages } from "../lib/i18n/react";
import { ViewSwitch } from "./view-switch";

export function Tracker({
  account,
  onExpired,
  onLogout,
  logoutBusy,
  accountMessage,
}: {
  account: AccountProfile;
  onExpired: () => void;
  onLogout: () => void;
  logoutBusy: boolean;
  accountMessage: string;
}) {
  const { locale } = useLocale();
  const common = useMessages();
  const sched = useCatalog(scheduleCatalog);
  const t = sched.tracker;
  const loadT = sched.loading;
  const calT = sched.calendar;
  const initialCache = getCachedAccountBills(account.id);
  const [ready, setReady] = useState(() => Boolean(initialCache));
  const [loading, setLoading] = useState(() => !initialCache);
  const [refreshing, setRefreshing] = useState(() => Boolean(initialCache));
  const [loadError, setLoadError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(
    () => initialCache?.updatedAt ?? null,
  );
  const [today, setToday] = useState(() =>
    typeof window !== "undefined" ? localToday() : "",
  );
  const fetchInFlightRef = useRef(false);
  const requestSeqRef = useRef(0);
  const {
    bills,
    setBills,
    editing,
    formOpen,
    busy,
    stale,
    loadLatest,
    reloadRef,
    notice,
    savedBill,
    error,
    setError,
    paidBanner,
    setPaidToastPaused,
    lastSavedBillId,
    addButton,
    openForm,
    markPaid,
    undoPayment,
    remove,
  } = useBillMutations({
    today,
    onExpired,
    saveFocus: "confirmation",
    accountId: account.id,
    initialBills: initialCache?.bills,
  });

  const showSkeleton = useDelayedVisible(loading && !ready, 250);
  const slowWait = useSlowWait(loading && !ready, 5000);
  const showUpdatingPill = useDelayedVisible(refreshing, 250);

  useEffect(() => {
    const syncDate = () => setToday(localToday());
    syncDate();
    const timer = window.setInterval(syncDate, 60_000);
    document.addEventListener("visibilitychange", syncDate);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", syncDate);
    };
  }, []);

  const fetchBills = useCallback(
    async (options: { isRetry?: boolean } = {}) => {
      if (fetchInFlightRef.current) return;
      fetchInFlightRef.current = true;
      const seq = ++requestSeqRef.current;

      const cached = getCachedAccountBills(account.id);
      if (cached && !options.isRetry) {
        setBills(cached.bills);
        setLastUpdatedAt(cached.updatedAt);
        setReady(true);
        setLoading(false);
        setRefreshing(true);
      } else if (!cached) {
        setLoading(true);
        setRefreshing(false);
      } else {
        setRefreshing(true);
      }

      setLoadError("");
      setRefreshError("");
      setError("");

      try {
        const r = await api("/subscriptions");
        const rows = await r.json();
        if (seq !== requestSeqRef.current) return;
        const mapped = Array.isArray(rows) ? rows.map(accountBill) : [];
        const saved = setCachedAccountBills(account.id, mapped);
        setBills(mapped);
        setLastUpdatedAt(saved.updatedAt);
        setReady(true);
        setLoading(false);
        setRefreshing(false);
        setLoadError("");
        setRefreshError("");
      } catch (e) {
        if (seq !== requestSeqRef.current) return;
        if (e instanceof ApiError && e.status === 401) {
          clearAccountCache();
          onExpired();
          return;
        }
        setLoading(false);
        setRefreshing(false);
        if (cached) {
          const stamp = formatUpdatedTime(cached.updatedAt);
          setRefreshError(
            stamp ? t.refreshErrorStamp(stamp) : t.refreshErrorFallback,
          );
        } else {
          setLoadError(t.loadError);
        }
      } finally {
        fetchInFlightRef.current = false;
      }
    },
    [account.id, onExpired, setBills, setError, t],
  );

  useEffect(() => {
    reloadRef.current = () => void fetchBills({ isRetry: true });
    return () => {
      reloadRef.current = null;
    };
  }, [fetchBills, reloadRef]);

  useEffect(() => {
    void fetchBills();
    return () => {
      requestSeqRef.current++;
      fetchInFlightRef.current = false;
    };
  }, [fetchBills]);

  // A review decision can add a subscription or change a price; reload totals with it.
  useEffect(() => {
    const reload = () => void fetchBills({ isRetry: true });
    window.addEventListener(BILLS_CHANGED_EVENT, reload);
    return () => window.removeEventListener(BILLS_CHANGED_EVENT, reload);
  }, [fetchBills]);

  const updatedLabel = lastUpdatedAt ? formatUpdatedTime(lastUpdatedAt) : "";
  const handleAdd = useCallback(
    (trigger: HTMLButtonElement) => openForm(null, trigger),
    [openForm],
  );

  useRegisterAppHeader({
    account,
    onLogout,
    busy: logoutBusy,
    onAdd: handleAdd,
    addButton,
    addDisabled: !ready || busy || stale,
  });

  return (
    <>
      <main
        id="main"
        className="pulse-main"
        tabIndex={-1}
        aria-busy={loading || refreshing}
      >
        <div className="pulse-page-head">
          <h1>{t.title}</h1>
          <ViewSwitch view="week" />
          {(showUpdatingPill || updatedLabel) && ready && (
            <div className="pulse-refresh-meta">
              {showUpdatingPill && (
                <span className="pulse-updating-pill">
                  <span className="pulse-updating-dot" aria-hidden="true" />
                  {loadT.updating}
                </span>
              )}
              {updatedLabel && !showUpdatingPill && (
                <span>{loadT.updatedAt(updatedLabel)}</span>
              )}
            </div>
          )}
        </div>

        {accountMessage && (
          <p role="alert" className="pulse-banner pulse-banner-alert">
            {accountMessage}
          </p>
        )}
        {!savedBill && <p role="status" className={notice ? "pulse-banner pulse-banner-notice" : "sr"}>
          {notice}
        </p>}

        <ReviewBanner />

        {error && !formOpen && (
          <p role="alert" className="pulse-banner pulse-banner-alert">
            {error}
          </p>
        )}

        {stale && (
          <div style={{ marginBottom: 16 }}>
            <button
              type="button"
              className="pulse-btn pulse-btn-surface"
              onClick={loadLatest}
            >
              {t.loadLatest}
            </button>
          </div>
        )}

        {refreshError && ready && (
          <InlineRetryCard
            message={refreshError}
            retrying={refreshing}
            onRetry={() => void fetchBills({ isRetry: true })}
          />
        )}

        {loadError && !ready && (
          <InlineRetryCard
            message={loadError}
            retrying={loading}
            onRetry={() => void fetchBills({ isRetry: true })}
          />
        )}

        {ready && today && bills.length === 0 ? (
          <section className="pulse-card-dark pulse-first-bill">
            <h2>{t.emptyTitle}</h2>
            <p>{t.emptyBody}</p>
            <button type="button" className="pulse-btn pulse-btn-accent pulse-btn-full"
              disabled={busy || stale}
              onClick={event => openForm(null, event.currentTarget)}>
              {t.addFirstBill}
            </button>
            <div className="pulse-template-row">
              {(["netflix", "electricity-mea", undefined] as const).map(choice => (
                <button key={choice ?? "custom"} type="button" className="pulse-tpl-chip"
                  disabled={busy || stale}
                  onClick={event => openForm(null, event.currentTarget, choice)}>
                  {choice && <TemplateMark template={findTemplate(choice)!} size="xs" />}
                  {choice === "electricity-mea" ? t.starterElectricity : choice ? "Netflix" : t.starterCustom}
                </button>
              ))}
            </div>
          </section>
        ) : ready && today ? (
          <BillDashboard
            accountReminders={account.remindersEnabled !== false}
            savedBill={savedBill}
            updated={Boolean(editing)}
            bills={bills.filter(isActiveBill)}
            today={today}
            busy={busy || stale}
            lastSavedBillId={lastSavedBillId}
            onEditBill={(bill, trigger) => openForm(bill, trigger)}
            onDeleteBill={remove}
            onMarkPaid={markPaid}
            onUndoPayment={undoPayment}
          />
        ) : (
          !loadError && showSkeleton && <ScheduleSkeleton slowWait={slowWait} />
        )}
      </main>

      {paidBanner && (
        <div
          role="status"
          className="pulse-toast"
          onMouseEnter={() => setPaidToastPaused(true)}
          onMouseLeave={() => setPaidToastPaused(false)}
          onFocus={() => setPaidToastPaused(true)}
          onBlur={() => setPaidToastPaused(false)}
        >
          <p>
            {calT.paidToastPrefix} <strong>{paidBanner.billName}</strong> {calT.paidToastSuffix} ·{" "}
            {paidBanner.closed
              ? calT.paidToastClosed
              : paidBanner.nextDueDate
                ? calT.paidToastNextDue(billDate(paidBanner.nextDueDate, locale))
                : calT.paidToastRecorded}
          </p>
          <button
            type="button"
            className="pulse-toast-undo"
            disabled={busy || stale}
            onClick={() => {
              const target = bills.find((item) => item.id === paidBanner.billId);
              if (target) void undoPayment(target, paidBanner.payment.id);
            }}
          >
            <ArrowCounterClockwiseIcon size={13} weight="bold" aria-hidden="true" />
            {common.actions.undo}
          </button>
        </div>
      )}

      {ready && bills.length > 0 && (
        <footer className="pulse-footer">
          <small>{calT.logosFootnote}</small>
        </footer>
      )}
    </>
  );
}
