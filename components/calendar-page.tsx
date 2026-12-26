"use client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react";
import { isActiveBill } from "../lib/bills";
import { isValidIsoDate } from "../lib/cycles";
import {
  agendaTotalsByCurrency,
  billCategory,
  calendarEntries,
  humanEntryTiming,
  monthStart,
} from "../lib/dashboard";
import { formatMonthYear } from "../lib/i18n";
import { scheduleCatalog } from "../lib/i18n/messages/schedule";
import { useCatalog, useLocale, useMessages } from "../lib/i18n/react";
import { formatUpdatedTime } from "../lib/session-cache";
import { useRegisterAppHeader } from "./app-shell";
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
import {
  CalendarDaySkeleton,
  InlineRetryCard,
  useDelayedVisible,
  useSlowWait,
} from "./loading-ui";
import { localToday, useSignedInPage } from "./use-bill-mutations";
import { VehicleLabel } from "./vehicle-label";
import { ViewSwitch } from "./view-switch";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

function readInitialMonth(fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const raw = new URLSearchParams(window.location.search).get("month");
  if (raw && isValidIsoDate(raw)) return monthStart(raw);
  return fallback;
}

/** The day carried by `?date=`, when it belongs to the month on show. */
function readInitialDate(month: string, today: string): string {
  const fallback = month === monthStart(today) ? today : month;
  if (typeof window === "undefined") return fallback;
  const raw = new URLSearchParams(window.location.search).get("date");
  return raw && isValidIsoDate(raw) && monthStart(raw) === month ? raw : fallback;
}

export function CalendarPageView() {
  const { locale } = useLocale();
  const common = useMessages();
  const sched = useCatalog(scheduleCatalog);
  const t = sched.calendar;
  const loadT = sched.loading;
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
    formOpen,
    busy,
    stale,
    notice,
    error,
    paidBanner,
    setPaidToastPaused,
    lastSavedBillId,
    addButton,
    openForm,
    markPaid,
    undoPayment,
    remove,
  } = useSignedInPage("trigger");
  const effectiveToday =
    today || (account && typeof window !== "undefined" ? localToday() : "");
  const [month, setMonth] = useState(() =>
    effectiveToday ? readInitialMonth(monthStart(effectiveToday)) : "",
  );
  const [selectedDate, setSelectedDate] = useState<string>(() => {
    if (!effectiveToday) return "";
    const initMonth = readInitialMonth(monthStart(effectiveToday));
    return readInitialDate(initMonth, effectiveToday);
  });
  const [direction, setDirection] = useState<"next" | "previous">();
  const [receipt, setReceipt] = useState<ReceiptSelection | null>(null);
  const moved = useRef(false);

  const showAuthChecking = useDelayedVisible(mode === "loading", 250);
  const slowAuthChecking = useSlowWait(mode === "loading", 5000);
  const showCalSkeleton = useDelayedVisible(mode === "ready" && billsLoading, 250);
  const slowCalWait = useSlowWait(mode === "ready" && billsLoading, 5000);
  const showUpdatingPill = useDelayedVisible(billsRefreshing, 250);

  const effectiveMonth =
    month || (effectiveToday ? readInitialMonth(monthStart(effectiveToday)) : "");

  // Sync `?month=YYYY-MM-DD` after Next.js commits history.pushState on SPA link clicks
  useIsomorphicLayoutEffect(() => {
    if (typeof window === "undefined") return;
    const raw = new URLSearchParams(window.location.search).get("month");
    if (raw && isValidIsoDate(raw)) {
      const target = monthStart(raw);
      setMonth(target);
      setSelectedDate(effectiveToday ? readInitialDate(target, effectiveToday) : target);
    }
  }, [effectiveToday]);

  useEffect(() => {
    if (!effectiveToday) return;
    const initMonth = readInitialMonth(monthStart(effectiveToday));
    setMonth((prev) => prev || initMonth);
    setSelectedDate((prev) => prev || readInitialDate(initMonth, effectiveToday));
  }, [effectiveToday]);

  const entries = useMemo(
    () => (effectiveMonth ? calendarEntries(bills.filter(isActiveBill), effectiveMonth) : []),
    [bills, effectiveMonth],
  );

  const effectiveSelectedDate = useMemo(() => {
    if (
      selectedDate &&
      effectiveMonth &&
      selectedDate.startsWith(effectiveMonth.slice(0, 7))
    ) {
      return selectedDate;
    }
    if (entries.length > 0) return entries[0].date;
    if (effectiveMonth && effectiveToday && effectiveToday.startsWith(effectiveMonth.slice(0, 7))) {
      return effectiveToday;
    }
    return effectiveMonth;
  }, [selectedDate, effectiveMonth, entries, effectiveToday]);

  // Keep the choice in the address, so Back, a reload and Week all return to the same day.
  useEffect(() => {
    if (!moved.current || !effectiveMonth || !effectiveSelectedDate) return;
    const url = new URL(window.location.href);
    url.searchParams.set("month", effectiveMonth);
    url.searchParams.set("date", effectiveSelectedDate);
    window.history.replaceState(null, "", url);
  }, [effectiveMonth, effectiveSelectedDate]);

  const selectedDayEntries = useMemo(
    () => entries.filter((entry) => entry.date === effectiveSelectedDate),
    [entries, effectiveSelectedDate],
  );

  const dayHeading = useRef<HTMLHeadingElement>(null);
  const revealRafRef = useRef<number | null>(null);
  const dayTotals = agendaTotalsByCurrency(selectedDayEntries);

  useEffect(() => {
    return () => {
      if (revealRafRef.current !== null) cancelAnimationFrame(revealRafRef.current);
    };
  }, []);

  function selectDate(date: string, reveal = false) {
    if (revealRafRef.current !== null) {
      cancelAnimationFrame(revealRafRef.current);
      revealRafRef.current = null;
    }
    moved.current = true;
    navigateMonth(monthStart(date));
    setSelectedDate(date);
    if (reveal && window.matchMedia("(max-width: 959px)").matches) {
      revealRafRef.current = requestAnimationFrame(() => {
        revealRafRef.current = null;
        const active = document.activeElement;
        if (
          active instanceof HTMLElement &&
          active.closest(".pulse-cal-grid") &&
          active.getAttribute("data-selected") !== "true"
        ) {
          return;
        }
        dayHeading.current?.focus({ preventScroll: true });
        dayHeading.current?.scrollIntoView({ block: "start", behavior: "instant" });
      });
    }
  }

  function navigateMonth(next: string) {
    if (!effectiveMonth || next === effectiveMonth) return;
    moved.current = true;
    setDirection(next > effectiveMonth ? "next" : "previous");
    setMonth(next);
    setSelectedDate(next === monthStart(effectiveToday) ? effectiveToday : next);
  }

  const handleAdd = useCallback(
    (trigger: HTMLButtonElement) => openForm(null, trigger),
    [openForm],
  );
  const handleLogout = useCallback(() => {
    void logout();
  }, [logout]);

  useRegisterAppHeader({
    account: mode === "ready" ? account : null,
    onLogout: handleLogout,
    busy,
    onAdd: mode === "ready" ? handleAdd : undefined,
    addButton,
    addDisabled: billsLoading || busy || stale,
    authError: mode === "error",
  });

  if (mode === "loading") {
    return (
      <main id="main" className="pulse-main" tabIndex={-1} aria-busy="true">
        {showAuthChecking && (
          <p role="status" className="pulse-loading-card">
            {slowAuthChecking ? loadT.checkingAccountSlow : loadT.checkingAccount}
          </p>
        )}
      </main>
    );
  }

  if (mode === "error" || !account) {
    return (
      <main id="main" className="pulse-main" tabIndex={-1}>
        <InlineRetryCard
          message={loadT.checkAccountFailed}
          onRetry={() => void loadAll()}
        />
      </main>
    );
  }

  const activeDetailBill = receipt
    ? bills.find((item) => item.id === receipt.entry.bill.id) ?? receipt.entry.bill
    : null;
  const updatedLabel = lastUpdatedAt ? formatUpdatedTime(lastUpdatedAt) : "";
  const monthLabel = effectiveMonth ? formatMonthYear(effectiveMonth, locale) : "";

  return (
    <>
      <main
        id="main"
        className="pulse-main"
        tabIndex={-1}
        aria-busy={billsLoading || billsRefreshing}
      >
        <div className="pulse-page-head">
          <div>
            <h1>{t.title}</h1>
            <p className="pulse-page-sub">
              {billsLoading
                ? monthLabel
                  ? t.loadingMonth(monthLabel)
                  : t.loadingCalendar
                : t.eventsSummary(entries.length, monthLabel)}
            </p>
          </div>
          <ViewSwitch
            view="month"
            date={effectiveSelectedDate && effectiveSelectedDate !== effectiveToday ? effectiveSelectedDate : null}
          />
          {(showUpdatingPill || updatedLabel) && !billsLoading && (
            <div className="pulse-refresh-meta">
              {showUpdatingPill && (
                <span className="pulse-updating-pill">
                  <span className="pulse-updating-dot" aria-hidden="true" />
                  {loadT.updating}
                </span>
              )}
              {updatedLabel && !showUpdatingPill && <span>{loadT.updatedAt(updatedLabel)}</span>}
            </div>
          )}
        </div>

        <p role="status" className={notice ? "pulse-banner pulse-banner-notice" : "sr"}>
          {notice}
        </p>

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

        {effectiveMonth && effectiveToday && (
          <div className="pulse-cal-layout">
            <FullMonthCalendar
              month={effectiveMonth}
              today={effectiveToday}
              entries={billsLoading ? [] : entries}
              selectedDate={effectiveSelectedDate}
              onSelectDate={selectDate}
              direction={direction}
              onNavigate={navigateMonth}
              pendingIndicators={showCalSkeleton}
            />

            <aside
              className="pulse-card"
              aria-labelledby="pulse-selected-day-title"
              aria-busy={billsLoading}
            >
              <div className="pulse-section-head">
                <h2 ref={dayHeading} tabIndex={-1} id="pulse-selected-day-title" className="pulse-section-title">
                  {effectiveSelectedDate ? billDate(effectiveSelectedDate, locale) : t.selectedDayFallback}
                </h2>
                {!billsLoading && !billsError && (
                  <span className="pulse-badge pulse-badge-soft">
                    {t.billCount(selectedDayEntries.length)}
                  </span>
                )}
              </div>

              {!billsLoading && !billsError && dayTotals.size > 0 && (
                <p className="pulse-day-total pulse-tabular">
                  {[...dayTotals]
                    .map(([code, amount]) =>
                      locale === "en"
                        ? `${billMoney(amount, code, locale)} ${code}`
                        : billMoney(amount, code, locale),
                    )
                    .join(" · ")}
                </p>
              )}

              {billsLoading ? (
                showCalSkeleton ? (
                  <CalendarDaySkeleton slowWait={slowCalWait} />
                ) : null
              ) : billsError ? (
                <p className="pulse-page-sub" style={{ margin: "4px 0 0" }}>
                  {t.detailsUnavailable}
                </p>
              ) : selectedDayEntries.length > 0 ? (
                <div className="pulse-stack">
                  {selectedDayEntries.map((entry) => {
                    const tone = entryTone(entry, effectiveToday);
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
                            {billCategory(entry.bill, locale)} · {humanEntryTiming(entry, effectiveToday, locale)}
                            {entry.bill.vehicleId && <VehicleLabel vehicleId={entry.bill.vehicleId} />}
                          </div>
                        </div>
                        <div className="pulse-bill-right">
                          {entry.amountInMinorUnits !== null ? (
                            <span className="pulse-bill-price">
                              {billMoney(entry.amountInMinorUnits, entry.bill.currency, locale)}
                            </span>
                          ) : (
                            <span className="pulse-badge pulse-badge-trial">{t.trialBadge}</span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="pulse-page-sub" style={{ margin: "4px 0 0" }}>
                  {t.noBillsOnDay}
                </p>
              )}

              {!billsLoading && !billsError && (
                <>
                  <p className="pulse-eyebrow-label">{t.allBillsThisMonth}</p>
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
                                · {billShortDate(entry.date, locale)}
                              </small>
                            </strong>
                            <span>
                              {entry.amountInMinorUnits !== null
                                ? billMoney(entry.amountInMinorUnits, entry.bill.currency, locale)
                                : t.trialBadge}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="pulse-page-sub" style={{ margin: 0 }}>
                      {t.nothingDueMonth}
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
            today={effectiveToday}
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
            {t.paidToastPrefix} <strong>{paidBanner.billName}</strong> {t.paidToastSuffix} ·{" "}
            {paidBanner.closed
              ? t.paidToastClosed
              : paidBanner.nextDueDate
                ? t.paidToastNextDue(billShortDate(paidBanner.nextDueDate, locale))
                : t.paidToastRecorded}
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

      {!billsLoading && bills.length > 0 && (
        <footer className="pulse-footer">
          <small>{t.logosFootnote}</small>
        </footer>
      )}
    </>
  );
}
