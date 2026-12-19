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
import { BillDashboard, BillLogo, billDate } from "./bill-dashboard";
import { BillForm, type Starter } from "./bill-form";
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
  const [starter, setStarter] = useState<Starter>();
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
    setEditing,
    formOpen,
    setFormOpen,
    busy,
    stale,
    setStale,
    notice,
    savedBill,
    error,
    setError,
    paidBanner,
    setPaidToastPaused,
    lastSavedBillId,
    nameInput,
    addButton,
    openForm,
    submitBill,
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
            stamp
              ? `Couldn’t refresh your bills — showing data from ${stamp}.`
              : "Couldn’t refresh your bills — showing previously loaded data.",
          );
        } else {
          setLoadError("Couldn’t load your bills.");
        }
      } finally {
        fetchInFlightRef.current = false;
      }
    },
    [account.id, onExpired, setBills, setError],
  );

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
    (trigger: HTMLButtonElement) => {
      setStarter(undefined);
      openForm(null, trigger);
    },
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
          <h1>My bills</h1>
          {(showUpdatingPill || updatedLabel) && ready && (
            <div className="pulse-refresh-meta">
              {showUpdatingPill && (
                <span className="pulse-updating-pill">
                  <span className="pulse-updating-dot" aria-hidden="true" />
                  Updating…
                </span>
              )}
              {updatedLabel && !showUpdatingPill && (
                <span>Updated {updatedLabel}</span>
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

        {formOpen && (
          <BillForm
            starter={starter}
            key={editing?.id ?? "new"}
            existingBills={bills}
            editing={editing}
            busy={busy}
            stale={stale}
            error={error}
            nameInput={nameInput}
            onError={setError}
            onCancel={() => {
              setFormOpen(false);
              setError("");
            }}
            onSubmit={submitBill}
          />
        )}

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
              onClick={() => {
                setFormOpen(false);
                setEditing(null);
                setStale(false);
                void fetchBills({ isRetry: true });
              }}
            >
              Load latest bills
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
          <section hidden={formOpen} className="pulse-card-dark pulse-first-bill">
            <h2>Start your schedule</h2>
            <p>Enter a name and amount for a monthly bill. You can change the currency and cycle or add a due date later.</p>
            <button type="button" className="pulse-btn pulse-btn-accent pulse-btn-full"
              disabled={busy || stale}
              onClick={event => { setStarter(undefined); openForm(null, event.currentTarget); }}>
              Add your first bill
            </button>
            <div className="pulse-template-row">
              {(["Netflix", "Electricity (MEA)", undefined] as const).map(choice => (
                <button key={choice ?? "custom"} type="button" className="pulse-tpl-chip"
                  disabled={busy || stale}
                  onClick={event => { setStarter(choice); openForm(null, event.currentTarget); }}>
                  {choice && <BillLogo name={choice} size="xs" />}
                  {choice === "Electricity (MEA)" ? "Electricity" : choice ?? "Custom"}
                </button>
              ))}
            </div>
          </section>
        ) : ready && today ? (
          <BillDashboard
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
            Marked <strong>{paidBanner.billName}</strong> paid ·{" "}
            {paidBanner.closed
              ? "Bill closed"
              : paidBanner.nextDueDate
                ? `Next due ${billDate(paidBanner.nextDueDate)}`
                : "Recorded"}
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
            Undo
          </button>
        </div>
      )}

      {ready && bills.length > 0 && (
        <footer className="pulse-footer">
          <small>Product logos identify services and belong to their respective owners.</small>
        </footer>
      )}
    </>
  );
}
