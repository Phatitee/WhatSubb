"use client";
import { useEffect, useMemo, useState } from "react";
import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react";
import { isValidIsoDate } from "../lib/cycles";
import {
  billCategory,
  calendarEntries,
  humanEntryTiming,
  monthStart,
} from "../lib/dashboard";
import { formatUpdatedTime } from "../lib/session-cache";
import { AppHeader } from "./app-header";
import {
  BillDetail,
  BillLogo,
  FullMonthCalendar,
  billDate,
  billMoney,
  billShortDate,
  entryTone,
  type ReceiptSelection,
} from "./bill-dashboard";
import { BillForm } from "./bill-form";
import {
  CalendarDaySkeleton,
  InlineRetryCard,
  useDelayedVisible,
  useSlowWait,
} from "./loading-ui";
import { PulseBrand } from "./pulse-brand";
import { useSignedInPage } from "./use-bill-mutations";

function readInitialMonth(fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const raw = new URLSearchParams(window.location.search).get("month");
  if (raw && isValidIsoDate(raw)) return monthStart(raw);
  return fallback;
}

const monthYearLabel = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  month: "long",
  year: "numeric",
});
const utc = (date: string) => new Date(date + "T00:00:00Z");

export function CalendarPageView() {
  const {
    account,
    mode,
    billsLoading,
    billsRefreshing,
    billsError,
    refreshError,
    lastUpdatedAt,
    today,
    loadAll,
    logout,
    bills,
    editing,
    formOpen,
    setFormOpen,
    busy,
    stale,
    notice,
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
  } = useSignedInPage();
  const [month, setMonth] = useState("");
  const [selectedDate, setSelectedDate] = useState<string>("");
  const [direction, setDirection] = useState<"next" | "previous">();
  const [receipt, setReceipt] = useState<ReceiptSelection | null>(null);

  const showAuthChecking = useDelayedVisible(mode === "loading", 250);
  const slowAuthChecking = useSlowWait(mode === "loading", 5000);
  const showCalSkeleton = useDelayedVisible(mode === "ready" && billsLoading, 250);
  const slowCalWait = useSlowWait(mode === "ready" && billsLoading, 5000);

  useEffect(() => {
    if (!today) return;
    const initMonth = readInitialMonth(monthStart(today));
    setMonth((prev) => prev || initMonth);
    setSelectedDate((prev) => prev || (initMonth === monthStart(today) ? today : initMonth));
  }, [today]);

  const entries = useMemo(
    () => (month ? calendarEntries(bills, month) : []),
    [bills, month],
  );

  const effectiveSelectedDate = useMemo(() => {
    if (selectedDate && month && selectedDate.startsWith(month.slice(0, 7))) {
      return selectedDate;
    }
    if (entries.length > 0) return entries[0].date;
    if (month && today && today.startsWith(month.slice(0, 7))) return today;
    return month;
  }, [selectedDate, month, entries, today]);

  const selectedDayEntries = useMemo(
    () => entries.filter((entry) => entry.date === effectiveSelectedDate),
    [entries, effectiveSelectedDate],
  );

  function navigateMonth(next: string) {
    if (!month || next === month) return;
    setDirection(next > month ? "next" : "previous");
    setMonth(next);
    setSelectedDate(next === monthStart(today) ? today : next);
  }

  if (mode === "loading") {
    return (
      <>
        <header className="pulse-header">
          <div className="pulse-header-inner">
            <PulseBrand href="/app/" label="WhatSubb home" />
          </div>
        </header>
        <main id="main" className="pulse-main" tabIndex={-1} aria-busy="true">
          {showAuthChecking && (
            <p role="status" className="pulse-loading-card">
              {slowAuthChecking
                ? "Still checking your account — this is taking longer than usual."
                : "Checking your account…"}
            </p>
          )}
        </main>
      </>
    );
  }

  if (mode === "error" || !account) {
    return (
      <>
        <header className="pulse-header">
          <div className="pulse-header-inner">
            <PulseBrand href="/app/" label="WhatSubb home" />
          </div>
        </header>
        <main id="main" className="pulse-main" tabIndex={-1}>
          <InlineRetryCard
            message="Couldn’t check your account."
            onRetry={() => void loadAll()}
          />
        </main>
      </>
    );
  }

  const activeDetailBill = receipt
    ? bills.find((item) => item.id === receipt.entry.bill.id) ?? receipt.entry.bill
    : null;
  const updatedLabel = lastUpdatedAt ? formatUpdatedTime(lastUpdatedAt) : "";

  return (
    <>
      <AppHeader
        account={account}
        onLogout={() => void logout()}
        busy={busy}
        activeNav="calendar"
        addButton={addButton}
        addDisabled={billsLoading || busy || stale}
        onAdd={(event) => openForm(null, event.currentTarget)}
      />
      <main
        id="main"
        className="pulse-main"
        tabIndex={-1}
        aria-busy={billsLoading || billsRefreshing}
      >
        <div className="pulse-page-head">
          <div>
            <h1>Bill calendar</h1>
            <p className="pulse-page-sub">
              {billsLoading
                ? month
                  ? `${monthYearLabel.format(utc(month))} · loading bills…`
                  : "Loading calendar…"
                : `${entries.length} ${entries.length === 1 ? "event" : "events"}${month ? ` in ${monthYearLabel.format(utc(month))}` : ""}`}
            </p>
          </div>
          {(billsRefreshing || updatedLabel) && !billsLoading && (
            <div className="pulse-refresh-meta">
              {billsRefreshing && (
                <span className="pulse-updating-pill">
                  <span className="pulse-updating-dot" aria-hidden="true" />
                  Updating…
                </span>
              )}
              {updatedLabel && !billsRefreshing && <span>Updated {updatedLabel}</span>}
            </div>
          )}
        </div>

        <p role="status" className={notice ? "pulse-banner pulse-banner-notice" : "sr"}>
          {notice}
        </p>

        {formOpen && (
          <BillForm
            key={editing?.id ?? "new"}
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

        {refreshError && !billsLoading && (
          <InlineRetryCard
            message={refreshError}
            retrying={billsRefreshing}
            onRetry={() => void loadAll()}
          />
        )}

        {billsError && (
          <InlineRetryCard
            message={billsError}
            retrying={billsLoading}
            onRetry={() => void loadAll()}
          />
        )}

        {month && today && (
          <div className="pulse-cal-layout">
            <FullMonthCalendar
              month={month}
              today={today}
              entries={billsLoading ? [] : entries}
              selectedDate={effectiveSelectedDate}
              onSelectDate={setSelectedDate}
              direction={direction}
              onNavigate={navigateMonth}
              onReceipt={(entry, trigger) => setReceipt({ entry, trigger })}
              pendingIndicators={showCalSkeleton}
            />

            <aside
              className="pulse-card"
              aria-labelledby="pulse-selected-day-title"
              aria-busy={billsLoading}
            >
              <div className="pulse-section-head">
                <h2 id="pulse-selected-day-title" className="pulse-section-title">
                  {effectiveSelectedDate ? billDate(effectiveSelectedDate) : "Selected day"}
                </h2>
                {!billsLoading && !billsError && (
                  <span className="pulse-badge pulse-badge-soft">
                    {selectedDayEntries.length}{" "}
                    {selectedDayEntries.length === 1 ? "item" : "items"}
                  </span>
                )}
              </div>

              {billsLoading ? (
                showCalSkeleton ? (
                  <CalendarDaySkeleton slowWait={slowCalWait} />
                ) : null
              ) : billsError ? (
                <p className="pulse-page-sub" style={{ margin: "4px 0 0" }}>
                  Bill details unavailable until reload succeeds.
                </p>
              ) : selectedDayEntries.length > 0 ? (
                <div className="pulse-stack">
                  {selectedDayEntries.map((entry) => {
                    const tone = entryTone(entry, today);
                    const isJustSaved = lastSavedBillId === entry.bill.id;
                    return (
                      <button
                        key={entry.bill.id + entry.date + (entry.trialEnds ? "-t" : "")}
                        type="button"
                        className={`pulse-bill-card${isJustSaved ? " pulse-row-saved" : ""}`}
                        data-tone={tone}
                        aria-haspopup="dialog"
                        onClick={(event) =>
                          setReceipt({ entry, trigger: event.currentTarget })
                        }
                      >
                        <BillLogo name={entry.bill.name} logo={entry.bill.logo} />
                        <div className="pulse-bill-mid">
                          <div className="pulse-bill-name-row">
                            <span className="pulse-bill-name">{entry.bill.name}</span>
                          </div>
                          <div className="pulse-bill-meta">
                            {billCategory(entry.bill)} · {humanEntryTiming(entry, today)}
                          </div>
                        </div>
                        <div className="pulse-bill-right">
                          {entry.amountInMinorUnits !== null ? (
                            <span className="pulse-bill-price">
                              {billMoney(entry.amountInMinorUnits, entry.bill.currency)}
                            </span>
                          ) : (
                            <span className="pulse-badge pulse-badge-trial">Trial</span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="pulse-page-sub" style={{ margin: "4px 0 0" }}>
                  No bills scheduled on this day.
                </p>
              )}

              {!billsLoading && !billsError && (
                <>
                  <p className="pulse-eyebrow-label">All bills this month</p>
                  {entries.length > 0 ? (
                    <ul className="pulse-month-summary-list">
                      {entries.map((entry) => (
                        <li key={entry.bill.id + entry.date + (entry.trialEnds ? "-m" : "")}>
                          <button
                            type="button"
                            className="pulse-month-summary-btn"
                            aria-haspopup="dialog"
                            onClick={(event) =>
                              setReceipt({ entry, trigger: event.currentTarget })
                            }
                          >
                            <strong>
                              {entry.bill.name}{" "}
                              <small style={{ fontWeight: 500, color: "var(--ink-muted)" }}>
                                · {billShortDate(entry.date)}
                              </small>
                            </strong>
                            <span>
                              {entry.amountInMinorUnits !== null
                                ? billMoney(entry.amountInMinorUnits, entry.bill.currency)
                                : "Trial"}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="pulse-page-sub" style={{ margin: 0 }}>
                      Nothing due in this month.
                    </p>
                  )}
                </>
              )}
            </aside>
          </div>
        )}

        {receipt && activeDetailBill && (
          <BillDetail
            selection={receipt}
            currentBill={activeDetailBill}
            today={today}
            busy={busy || stale}
            onClose={() => setReceipt(null)}
            onEditBill={(bill, trigger) => openForm(bill, trigger)}
            onDeleteBill={remove}
            onMarkPaid={markPaid}
            onUndoPayment={undoPayment}
          />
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
                ? `Next due ${billShortDate(paidBanner.nextDueDate)}`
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

      {!billsLoading && bills.length > 0 && (
        <footer className="pulse-footer">
          <small>Product logos identify services and belong to their respective owners.</small>
        </footer>
      )}
    </>
  );
}
