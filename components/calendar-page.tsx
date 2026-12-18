"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react";
import { isValidIsoDate } from "../lib/cycles";
import {
  agendaTotalsByCurrency,
  billCategory,
  calendarEntries,
  humanEntryTiming,
  monthStart,
} from "../lib/dashboard";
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
    nameInput,
    addButton,
    openForm,
    submitBill,
    markPaid,
    undoPayment,
    remove,
  } = useSignedInPage("trigger");
  const [month, setMonth] = useState("");
  const [selectedDate, setSelectedDate] = useState<string>("");
  const [direction, setDirection] = useState<"next" | "previous">();
  const [receipt, setReceipt] = useState<ReceiptSelection | null>(null);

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

  const dayHeading = useRef<HTMLHeadingElement>(null);
  const dayTotals = agendaTotalsByCurrency(selectedDayEntries);

  function selectDate(date: string, reveal = false) {
    navigateMonth(monthStart(date));
    setSelectedDate(date);
    if (reveal && window.matchMedia("(max-width: 959px)").matches) {
      requestAnimationFrame(() => {
        dayHeading.current?.focus({ preventScroll: true });
        dayHeading.current?.scrollIntoView({ block: "start", behavior: "instant" });
      });
    }
  }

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
        <main id="main" className="pulse-main" tabIndex={-1}>
          <p role="status" className="pulse-loading-card">
            Loading your calendar…
          </p>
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
          <p role="alert" className="pulse-banner pulse-banner-alert">
            Couldn’t load your calendar.
          </p>
          <button
            type="button"
            className="pulse-btn pulse-btn-surface"
            onClick={() => void loadAll()}
          >
            Try again
          </button>
        </main>
      </>
    );
  }

  const activeDetailBill = receipt
    ? bills.find((item) => item.id === receipt.entry.bill.id) ?? receipt.entry.bill
    : null;

  return (
    <>
      <AppHeader
        account={account}
        onLogout={() => void logout()}
        busy={busy}
        activeNav="calendar"
        addButton={addButton}
        addDisabled={busy || stale}
        onAdd={(event) => openForm(null, event.currentTarget)}
      />
      <main id="main" className="pulse-main" tabIndex={-1}>
        <div className="pulse-page-head">
          <div>
            <h1>Bill calendar</h1>
            <p className="pulse-page-sub">
              {entries.length} {entries.length === 1 ? "event" : "events"}
              {month ? ` in ${monthYearLabel.format(utc(month))}` : ""}
            </p>
          </div>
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

        {month && today && (
          <div className="pulse-cal-layout">
            <FullMonthCalendar
              month={month}
              today={today}
              entries={entries}
              selectedDate={effectiveSelectedDate}
              onSelectDate={selectDate}
              direction={direction}
              onNavigate={navigateMonth}
            />

            <aside className="pulse-card" aria-labelledby="pulse-selected-day-title">
              <div className="pulse-section-head">
                <h2 ref={dayHeading} tabIndex={-1} id="pulse-selected-day-title" className="pulse-section-title">
                  {effectiveSelectedDate ? billDate(effectiveSelectedDate) : "Selected day"}
                </h2>
                <span className="pulse-badge pulse-badge-soft">
                  {selectedDayEntries.length}{" "}
                  {selectedDayEntries.length === 1 ? "bill" : "bills"}
                </span>
              </div>

              {dayTotals.size > 0 && (
                <p className="pulse-day-total pulse-tabular">
                  {[...dayTotals].map(([code, amount]) => `${billMoney(amount, code)} ${code}`).join(" · ")}
                </p>
              )}
              {selectedDayEntries.length > 0 ? (
                <div className="pulse-stack">
                  {selectedDayEntries.map((entry) => {
                    const tone = entryTone(entry, today);
                    return (
                      <button
                        key={entry.bill.id + entry.date + (entry.trialEnds ? "-t" : "")}
                        type="button"
                        className="pulse-bill-card"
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
        <div role="status" className="pulse-toast">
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

      <footer className="pulse-footer">
        <small>Product logos identify services and belong to their respective owners.</small>
      </footer>
    </>
  );
}
