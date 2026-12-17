"use client";
import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  ArrowCounterClockwiseIcon,
  CalendarBlankIcon,
  CaretLeftIcon,
  CaretRightIcon,
  CheckIcon,
  PencilSimpleIcon,
  XIcon,
} from "@phosphor-icons/react";
import { billMonogram, resolveBillLogo } from "../lib/bill-logos";
import {
  getNextDueDate,
  isBillClosed,
  isValidMinorAmount,
  money,
  monthlyTotalMinorUnitsByCurrency,
  type Bill,
} from "../lib/bills";
import { isEstimatedBill, shiftCalendarDays, shiftCalendarMonths } from "../lib/cycles";
import {
  agendaEntries,
  agendaTotalsByCurrency,
  billCategory,
  calendarEntries,
  categoryAverages,
  forecastMonths,
  forecastPeakSummary,
  humanEntryTiming,
  humanReceiptLead,
  monthStart,
  rangeEntries,
  stampAngle,
  weekDays,
  weekStart,
  type BillOccurrence,
} from "../lib/dashboard";
import { api, type PaymentRecord, type TrackerBill } from "../lib/tracker-api";

const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const currencies = ["THB", "USD"] as const;

function dateFormatter(options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options });
}

const dayMonth = dateFormatter({ day: "numeric", month: "short" });
const fullDate = dateFormatter({ day: "numeric", month: "long", year: "numeric" });
const monthYear = dateFormatter({ month: "long", year: "numeric" });
const shortMonth = dateFormatter({ month: "short" });
const shortWeekday = dateFormatter({ weekday: "short" });
const weekdayShortDate = dateFormatter({ weekday: "short", day: "numeric", month: "short", year: "numeric" });
const utc = (date: string) => new Date(date + "T00:00:00Z");

export const billDate = (date: string) => fullDate.format(utc(date));
export const deskStampDate = (date: string) => weekdayShortDate.format(utc(date));
export const billMoney = (amount: number, currency: Bill["currency"]) => money(amount / 100, currency);

export function slipMoney(amount: number, currency: Bill["currency"]): string {
  const symbol = currency === "USD" ? "$" : "฿";
  if (amount === 0) return `${symbol}0`;
  const major = amount / 100;
  if (major >= 1_000_000) return `${symbol}${(major / 1_000_000).toFixed(1)}M`;
  if (major >= 100_000) return `${symbol}${Math.round(major / 1_000)}k`;
  if (amount % 100 === 0) {
    return `${symbol}${Math.round(major).toLocaleString("en-US")}`;
  }
  return `${symbol}${major.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

export function BillLogo({ name, logo }: { name: string; logo?: string | null }) {
  const source = resolveBillLogo(name, logo);
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const isImage = Boolean(source && source !== failedSource);
  return (
    <span className="desk-logo" data-kind={isImage ? "brand" : "monogram"} aria-hidden="true">
      {isImage && source
        ? <img src={source} alt="" width="18" height="18" onError={() => setFailedSource(source)} />
        : billMonogram(name)}
    </span>
  );
}

export function entryTone(entry: BillOccurrence, today: string) {
  if (entry.date < today && entry.date === entry.bill.nextBillingDate) return "late";
  if (entry.trialEnds) return "trial";
  if (entry.date === today) return "today";
  return "charge";
}

export type MarkPaidInput = {
  paidOn: string;
  dueDate?: string;
  amountInMinorUnits?: number;
};

export type MarkPaidOutcome = {
  payment: PaymentRecord;
  subscription: TrackerBill;
};

export type ReceiptSelection = { entry: BillOccurrence<TrackerBill>; trigger: HTMLButtonElement };
export type OpenReceipt = (entry: BillOccurrence<TrackerBill>, trigger: HTMLButtonElement) => void;

function parseAmountInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const [whole, frac = ""] = trimmed.split(".");
  const minor = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return isValidMinorAmount(minor) ? minor : null;
}

export function BillReceipt({
  selection,
  currentBill,
  today,
  busy,
  onClose,
  onEditBill,
  onMarkPaid,
  onUndoPayment,
}: {
  selection: ReceiptSelection;
  currentBill: TrackerBill;
  today: string;
  busy?: boolean;
  onClose: () => void;
  onEditBill?: (bill: TrackerBill, trigger: HTMLButtonElement) => void;
  onMarkPaid?: (bill: TrackerBill, input: MarkPaidInput) => Promise<MarkPaidOutcome | null>;
  onUndoPayment?: (bill: TrackerBill, paymentId?: string) => Promise<TrackerBill | null>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  const skipFocusReturn = useRef(false);
  const { entry, trigger } = selection;
  const bill = currentBill;
  const currency = bill.currency;
  const tone = entryTone(entry, today);

  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [stamped, setStamped] = useState<MarkPaidOutcome | null>(null);
  const [paying, setPaying] = useState(false);
  const [localError, setLocalError] = useState("");
  const [actualAmount, setActualAmount] = useState(() => {
    const initial = entry.amountInMinorUnits ?? bill.amountInMinorUnits;
    const whole = Math.floor(initial / 100);
    const frac = initial % 100;
    return frac === 0 ? String(whole) : `${whole}.${String(frac).padStart(2, "0")}`;
  });

  useEffect(() => {
    const modal = dialog.current;
    const sheet = paper.current;
    if (!modal || !sheet) return;
    if (!modal.open) modal.showModal();

    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const from = trigger.getBoundingClientRect();
      const to = sheet.getBoundingClientRect();
      const x = from.left + from.width / 2 - (to.left + to.width / 2);
      const y = from.top + from.height / 2 - (to.top + to.height / 2);
      const motion = sheet.animate(
        [
          { transform: `translate(${x}px, ${y}px) scale(.24) rotate(-3deg)`, opacity: 0.35 },
          { transform: "none", opacity: 1 },
        ],
        { duration: 290, easing: "cubic-bezier(.18,.78,.26,1)" },
      );
      return () => motion.cancel();
    }
  }, [trigger]);

  useEffect(() => {
    let active = true;
    api(`/subscriptions/${bill.id}/payments`)
      .then((res) => res.json())
      .then((rows) => {
        if (active && Array.isArray(rows)) setPayments(rows as PaymentRecord[]);
      })
      .catch(() => {
        // Payment history may not be mocked in older E2E fixtures.
      });
    return () => {
      active = false;
    };
  }, [bill.id]);

  const currentScheduledDue = getNextDueDate(bill, today);
  const recordedForOccurrence =
    stamped?.payment ??
    payments.find((p) => p.scheduledDueDate && p.scheduledDueDate === entry.date) ??
    null;
  const canPayOccurrence =
    Boolean(onMarkPaid) &&
    !recordedForOccurrence &&
    !isBillClosed(bill) &&
    entry.amountInMinorUnits !== null &&
    (!currentScheduledDue || currentScheduledDue === entry.date);
  const nextDueAfterPayment = stamped
    ? getNextDueDate(stamped.subscription, today)
    : null;
  const closedAfterPayment = stamped ? isBillClosed(stamped.subscription) : false;

  async function handleMarkPaid() {
    if (!onMarkPaid || paying) return;
    setLocalError("");
    let amountOverride: number | undefined;
    if (isEstimatedBill(bill)) {
      const parsed = parseAmountInput(actualAmount);
      if (parsed === null) {
        setLocalError("Enter a valid paid amount.");
        return;
      }
      amountOverride = parsed;
    }
    setPaying(true);
    try {
      const outcome = await onMarkPaid(bill, {
        paidOn: today,
        dueDate: entry.date,
        ...(amountOverride !== undefined ? { amountInMinorUnits: amountOverride } : {}),
      });
      if (outcome) {
        setStamped(outcome);
        setPayments((prev) => [
          outcome.payment,
          ...prev.filter((p) => p.id !== outcome.payment.id),
        ]);
      }
    } finally {
      setPaying(false);
    }
  }

  async function handleUndo(paymentId: string) {
    if (!onUndoPayment || paying) return;
    setLocalError("");
    setPaying(true);
    try {
      const restored = await onUndoPayment(bill, paymentId);
      if (restored) {
        setStamped(null);
        setPayments((prev) => prev.filter((p) => p.id !== paymentId));
      }
    } finally {
      setPaying(false);
    }
  }

  return (
    <dialog
      className="desk-receipt"
      ref={dialog}
      aria-labelledby="receipt-name"
      onClose={() => {
        if (!skipFocusReturn.current && trigger.isConnected) {
          trigger.focus({ preventScroll: true });
        }
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) dialog.current?.close();
      }}
    >
      <div ref={paper} className="desk-receipt-paper" data-tone={tone}>
        <div className="desk-receipt-meta">
          <span>WHATSUBB // BILL SLIP</span>
          <button
            type="button"
            className="desk-icon"
            aria-label="Close receipt"
            autoFocus
            onClick={() => dialog.current?.close()}
          >
            <XIcon size={17} />
          </button>
        </div>

        <div className="desk-receipt-head">
          <BillLogo name={bill.name} logo={bill.logo} />
          <div>
            <h2 id="receipt-name">{bill.name}</h2>
            <p className="desk-receipt-lead">{humanReceiptLead(entry, today, billMoney)}</p>
          </div>
        </div>

        <dl className="desk-receipt-ledger">
          <div>
            <dt>Due date</dt>
            <dd><time dateTime={entry.date}>{billDate(entry.date)}</time></dd>
          </div>
          <div>
            <dt>Status</dt>
            <dd data-tone={recordedForOccurrence ? "paid" : tone}>
              {recordedForOccurrence
                ? `Paid ${dayMonth.format(utc(recordedForOccurrence.paidOn))}`
                : humanEntryTiming(entry, today)}
            </dd>
          </div>
          <div>
            <dt>Category</dt>
            <dd>{billCategory(bill)}</dd>
          </div>
          {entry.amountInMinorUnits !== null && (
            <div className="desk-receipt-total">
              <dt>{isEstimatedBill(bill) ? "Estimated total" : "Amount due"}</dt>
              <dd>
                {billMoney(
                  recordedForOccurrence?.amountInMinorUnits ?? entry.amountInMinorUnits,
                  currency,
                )}{" "}
                <span>{currency}</span>
              </dd>
            </div>
          )}
        </dl>

        {recordedForOccurrence ? (
          <div className="desk-stamp-block">
            <p
              className="desk-stamp desk-paid-stamp"
              style={{
                "--stamp-angle": `${stampAngle(bill.id + ":" + recordedForOccurrence.id)}deg`,
              } as CSSProperties}
            >
              PAID · <time dateTime={recordedForOccurrence.paidOn}>{dayMonth.format(utc(recordedForOccurrence.paidOn))}</time>
            </p>
            {stamped && (
              <p className="desk-stamp-next">
                {closedAfterPayment
                  ? "All payments complete — bill is now closed."
                  : nextDueAfterPayment
                    ? `Next due ${billDate(nextDueAfterPayment)}`
                    : "Payment recorded."}
              </p>
            )}
          </div>
        ) : tone === "late" ? (
          <p
            className="desk-stamp desk-overdue-stamp"
            style={{ "--stamp-angle": `${stampAngle(bill.id + ":" + entry.date)}deg` } as CSSProperties}
          >
            OVERDUE
          </p>
        ) : null}

        {canPayOccurrence && isEstimatedBill(bill) && (
          <label className="desk-receipt-actual">
            <span>Actual amount paid ({currency})</span>
            <input
              type="number"
              min=".01"
              step=".01"
              value={actualAmount}
              onChange={(event) => setActualAmount(event.target.value)}
            />
          </label>
        )}

        {localError && <p role="alert" className="desk-receipt-error">{localError}</p>}

        <div className="desk-receipt-actions">
          {canPayOccurrence && (
            <button
              type="button"
              className="desk-receipt-pay"
              disabled={busy || paying}
              onClick={() => void handleMarkPaid()}
            >
              <CheckIcon size={15} weight="bold" aria-hidden="true" />
              Mark as paid
            </button>
          )}
          {recordedForOccurrence && onUndoPayment && payments[0]?.id === recordedForOccurrence.id && (
            <button
              type="button"
              className="desk-receipt-edit"
              disabled={busy || paying}
              onClick={() => void handleUndo(recordedForOccurrence.id)}
            >
              <ArrowCounterClockwiseIcon size={15} aria-hidden="true" />
              Undo payment
            </button>
          )}
          {onEditBill && (
            <button
              type="button"
              className="desk-receipt-edit"
              onClick={() => {
                skipFocusReturn.current = true;
                dialog.current?.close();
                onEditBill(bill, trigger);
              }}
            >
              <PencilSimpleIcon size={15} aria-hidden="true" />
              Edit bill
            </button>
          )}
        </div>

        {payments.length > 0 && (
          <div className="desk-receipt-history">
            <h3>Payment history</h3>
            <ul>
              {payments.slice(0, 4).map((payment, index) => (
                <li key={payment.id}>
                  <span>
                    <time dateTime={payment.paidOn}>{dayMonth.format(utc(payment.paidOn))}</time>
                    {payment.scheduledDueDate && (
                      <small>for {dayMonth.format(utc(payment.scheduledDueDate))}</small>
                    )}
                  </span>
                  <strong>{billMoney(payment.amountInMinorUnits, payment.currency)}</strong>
                  {index === 0 && onUndoPayment && (!recordedForOccurrence || recordedForOccurrence.id !== payment.id) && (
                    <button
                      type="button"
                      className="desk-history-undo"
                      disabled={busy || paying}
                      onClick={() => void handleUndo(payment.id)}
                    >
                      Undo
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </dialog>
  );
}

export function FullMonthCalendar({
  month,
  today,
  entries,
  direction,
  onNavigate,
  onReceipt,
}: {
  month: string;
  today: string;
  entries: BillOccurrence<TrackerBill>[];
  direction: "next" | "previous" | undefined;
  onNavigate: (month: string) => void;
  onReceipt: OpenReceipt;
}) {
  const offset = (utc(month).getUTCDay() + 6) % 7;
  const next = shiftCalendarMonths(month, 1);
  const monthDays = utc(shiftCalendarDays(next, -1)).getUTCDate();
  const cellCount = Math.ceil((offset + monthDays) / 7) * 7;
  const dayEntries = new Map<string, BillOccurrence<TrackerBill>[]>();
  for (const entry of entries) {
    const items = dayEntries.get(entry.date) ?? [];
    items.push(entry);
    dayEntries.set(entry.date, items);
  }
  const totals = useMemo(() => agendaTotalsByCurrency(entries), [entries]);
  const monthChargeCount = entries.length;

  return (
    <section className="desk-calendar desk-calendar-full" aria-labelledby="desk-calendar-title">
      <div className="desk-calendar-head">
        <div>
          <h2 id="desk-calendar-title" aria-live="polite" aria-atomic="true">
            {monthYear.format(utc(month))}
          </h2>
          <p className="desk-calendar-sub">
            {monthChargeCount === 0
              ? "Nothing scheduled this month"
              : `${monthChargeCount} scheduled ${monthChargeCount === 1 ? "event" : "events"}`}
            {totals.size > 0 && (
              <>
                {" · "}
                {currencies
                  .filter((code) => totals.has(code))
                  .map((code) => `${billMoney(totals.get(code)!, code)} ${code}`)
                  .join(" + ")}
              </>
            )}
          </p>
        </div>
        <div className="desk-month-nav" aria-label="Calendar navigation" role="group">
          <button
            type="button"
            className="desk-icon"
            aria-label="Previous month"
            onClick={() => onNavigate(shiftCalendarMonths(month, -1))}
          >
            <CaretLeftIcon size={16} />
          </button>
          <button
            type="button"
            className="desk-today"
            onClick={() => onNavigate(monthStart(today))}
          >
            Today
          </button>
          <button
            type="button"
            className="desk-icon"
            aria-label="Next month"
            onClick={() => onNavigate(next)}
          >
            <CaretRightIcon size={16} />
          </button>
        </div>
      </div>
      <div className="desk-calendar-window">
        <div className="desk-calendar-sheet" key={month} data-direction={direction}>
          <div className="desk-weekdays" aria-hidden="true">
            {weekdays.map((day) => <span key={day}>{day}</span>)}
          </div>
          <div className="desk-days">
            {Array.from({ length: cellCount }, (_, index) => {
              const date = shiftCalendarDays(month, index - offset);
              const outside = date < month || date >= next;
              const isToday = date === today;
              const items = dayEntries.get(date);
              return (
                <div
                  key={date}
                  className="desk-day"
                  data-outside={outside || undefined}
                  data-today={isToday || undefined}
                  aria-hidden={outside || undefined}
                >
                  <time dateTime={date} aria-current={isToday ? "date" : undefined}>
                    {Number(date.slice(-2))}
                  </time>
                  {items?.map((entry) => (
                    <button
                      key={entry.bill.id + (entry.trialEnds ? "-trial" : "")}
                      type="button"
                      className="desk-chip"
                      data-tone={entryTone(entry, today)}
                      aria-label={`View ${entry.bill.name} on ${billDate(date)}`}
                      aria-haspopup="dialog"
                      onClick={(event) => onReceipt(entry, event.currentTarget)}
                    >
                      <BillLogo name={entry.bill.name} logo={entry.bill.logo} />
                      <span className="desk-chip-name">{entry.bill.name}</span>
                    </button>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <div className="desk-calendar-legend" aria-hidden="true">
        <span><i data-tone="charge" /> Scheduled</span>
        <span><i data-tone="late" /> Overdue</span>
        <span><i data-tone="trial" /> Trial ends</span>
      </div>
    </section>
  );
}

function ScheduleStripSection({
  bills,
  today,
  agenda,
  onReceipt,
}: {
  bills: readonly TrackerBill[];
  today: string;
  agenda: BillOccurrence<TrackerBill>[];
  onReceipt: OpenReceipt;
}) {
  const [weekMonday, setWeekMonday] = useState(() => weekStart(today));
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const days = useMemo(() => weekDays(weekMonday), [weekMonday]);
  const weekEndExclusive = shiftCalendarDays(weekMonday, 7);

  const weekEntries = useMemo(
    () => rangeEntries(bills, weekMonday, weekEndExclusive),
    [bills, weekMonday, weekEndExclusive],
  );

  const dotsByDay = useMemo(() => {
    const map = new Map<string, BillOccurrence<TrackerBill>[]>();
    for (const entry of weekEntries) {
      const list = map.get(entry.date) ?? [];
      list.push(entry);
      map.set(entry.date, list);
    }
    return map;
  }, [weekEntries]);

  const activeDay = selectedDay ?? today;
  const visibleEntries = useMemo(() => {
    if (!selectedDay) return agenda;
    const dayItems = rangeEntries(bills, selectedDay, shiftCalendarDays(selectedDay, 1));
    // Also include overdue bill if the user tapped its overdue date
    const overdueMatch = agenda.filter(
      (entry) =>
        entry.date === selectedDay &&
        !dayItems.some((item) => item.bill.id === entry.bill.id && item.date === entry.date),
    );
    return [...overdueMatch, ...dayItems];
  }, [selectedDay, agenda, bills]);

  const subtotals = useMemo(() => agendaTotalsByCurrency(visibleEntries), [visibleEntries]);
  const firstUpcomingIdx = useMemo(
    () => visibleEntries.findIndex((entry) => entry.date >= today),
    [visibleEntries, today],
  );
  const hasOverdueBeforeNow = !selectedDay && firstUpcomingIdx > 0;
  const onlyOverdue = !selectedDay && visibleEntries.length > 0 && firstUpcomingIdx === -1;

  function selectDay(iso: string) {
    setSelectedDay((prev) => (prev === iso ? null : iso));
  }

  function jumpToday() {
    setWeekMonday(weekStart(today));
    setSelectedDay(null);
  }

  return (
    <section className="desk-schedule" aria-labelledby="desk-schedule-title">
      <div className="desk-schedule-head">
        <div>
          <h2 id="desk-schedule-title">Upcoming schedule</h2>
          <p className="desk-schedule-sub">
            {selectedDay
              ? `Showing ${billDate(selectedDay)}`
              : `Next 30 days · ${dayMonth.format(utc(today))} – ${dayMonth.format(utc(shiftCalendarDays(today, 29)))}`}
          </p>
        </div>
        <div className="desk-schedule-controls">
          <div className="desk-week-nav" role="group" aria-label="Week navigation">
            <button
              type="button"
              className="desk-icon"
              aria-label="Previous week"
              onClick={() => setWeekMonday(shiftCalendarDays(weekMonday, -7))}
            >
              <CaretLeftIcon size={16} />
            </button>
            <button
              type="button"
              className="desk-today"
              onClick={jumpToday}
            >
              Today
            </button>
            <button
              type="button"
              className="desk-icon"
              aria-label="Next week"
              onClick={() => setWeekMonday(shiftCalendarDays(weekMonday, 7))}
            >
              <CaretRightIcon size={16} />
            </button>
          </div>
          <a
            href={`/app/calendar/?month=${monthStart(activeDay)}`}
            className="desk-calendar-launch"
            aria-label="Open full calendar"
            title="Open full month calendar"
          >
            <CalendarBlankIcon size={18} aria-hidden="true" />
            <span>Full calendar</span>
          </a>
        </div>
      </div>

      <div className="desk-week-strip" role="group" aria-label="Week days">
        {days.map((iso) => {
          const isToday = iso === today;
          const isSelected = selectedDay ? iso === selectedDay : isToday;
          const dayItems = dotsByDay.get(iso) ?? [];
          return (
            <button
              key={iso}
              type="button"
              className="desk-week-day"
              aria-pressed={isSelected}
              aria-current={isToday ? "date" : undefined}
              data-today={isToday || undefined}
              data-has-items={dayItems.length > 0 || undefined}
              aria-label={`${billDate(iso)}${dayItems.length ? `, ${dayItems.length} ${dayItems.length === 1 ? "bill" : "bills"}` : ""}`}
              onClick={() => selectDay(iso)}
            >
              <span className="desk-week-dow">{shortWeekday.format(utc(iso))}</span>
              <strong className="desk-week-num">{Number(iso.slice(-2))}</strong>
              <span className="desk-week-dots" aria-hidden="true">
                {dayItems.slice(0, 3).map((item, idx) => (
                  <i key={item.bill.id + idx} data-tone={entryTone(item, today)} />
                ))}
              </span>
            </button>
          );
        })}
      </div>

      <section className="desk-agenda desk-timeline-roll" aria-labelledby="desk-agenda-title">
        <div className="desk-roll-meta">
          <span id="desk-agenda-title">
            {selectedDay ? `DAY SLIP // ${dayMonth.format(utc(selectedDay)).toUpperCase()}` : "NEXT 30 DAYS // THERMAL ROLL"}
          </span>
          <span className="desk-roll-meta-right">
            {selectedDay && (
              <button
                type="button"
                className="desk-roll-reset"
                onClick={() => setSelectedDay(null)}
              >
                Show all 30 days
              </button>
            )}
            <span>
              {String(visibleEntries.length).padStart(2, "0")}{" "}
              {visibleEntries.length === 1 ? "ITEM" : "ITEMS"}
            </span>
          </span>
        </div>

        {visibleEntries.length ? (
          <>
            <ul className="desk-roll-list">
              {!selectedDay && !hasOverdueBeforeNow && !onlyOverdue && (
                <li className="desk-now-divider" aria-hidden="true">
                  <span>Now · {dayMonth.format(utc(today))}</span>
                  <i />
                </li>
              )}
              {visibleEntries.map((entry, index) => {
                const tone = entryTone(entry, today);
                const isNextDue = !selectedDay && index === firstUpcomingIdx;
                const showNowBefore = hasOverdueBeforeNow && index === firstUpcomingIdx;
                return (
                  <Fragment key={entry.bill.id + entry.date + (entry.trialEnds ? "-t" : "")}>
                    {showNowBefore && (
                      <li className="desk-now-divider" aria-hidden="true">
                        <span>Now · {dayMonth.format(utc(today))}</span>
                        <i />
                      </li>
                    )}
                    <li className={isNextDue ? "desk-roll-next" : undefined} data-next={isNextDue || undefined}>
                      <button
                        type="button"
                        aria-haspopup="dialog"
                        aria-label={`View ${entry.bill.name} on ${billDate(entry.date)}`}
                        onClick={(event) => onReceipt(entry, event.currentTarget)}
                      >
                        <BillLogo name={entry.bill.name} logo={entry.bill.logo} />
                        <span className="desk-agenda-name">
                          {isNextDue && <em className="desk-next-eyebrow">Next due</em>}
                          <strong>{entry.bill.name}</strong>
                          <small data-tone={tone}>{humanEntryTiming(entry, today)}</small>
                        </span>
                        <span className="desk-roll-leader" aria-hidden="true" />
                        <span className="desk-agenda-amount">
                          {entry.amountInMinorUnits !== null
                            ? <strong>{billMoney(entry.amountInMinorUnits, entry.bill.currency)}</strong>
                            : <strong className="desk-trial-zero">Trial</strong>}
                          <time dateTime={entry.date}>{dayMonth.format(utc(entry.date))}</time>
                        </span>
                      </button>
                    </li>
                  </Fragment>
                );
              })}
              {onlyOverdue && (
                <li className="desk-now-divider" aria-hidden="true">
                  <span>Now · {dayMonth.format(utc(today))}</span>
                  <i />
                </li>
              )}
            </ul>
            {subtotals.size > 0 && (
              <div className="desk-roll-totals">
                {currencies.map((currency) => {
                  const amount = subtotals.get(currency);
                  if (amount === undefined) return null;
                  return (
                    <div key={currency} className="desk-roll-subtotal">
                      <span>{selectedDay ? `Day total (${currency})` : `30-day total (${currency})`}</span>
                      <strong>{billMoney(amount, currency)}</strong>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        ) : (
          <div className="desk-agenda-empty-wrap">
            <p className="desk-agenda-empty">
              {selectedDay
                ? `Nothing due on ${billDate(selectedDay)}.`
                : "Quiet stretch — nothing due in the next 30 days."}
            </p>
            {selectedDay && (
              <button
                type="button"
                className="desk-receipt-edit"
                onClick={() => setSelectedDay(null)}
              >
                Show next 30 days
              </button>
            )}
          </div>
        )}
        <div className="desk-roll-foot" aria-hidden="true">
          <span className="desk-roll-barcode" />
          <span>TAP ANY LINE TO INSPECT SLIP</span>
        </div>
      </section>
    </section>
  );
}

function MonthlyAverage({ bills }: { bills: readonly Bill[] }) {
  const averages = categoryAverages(bills);
  const totals = monthlyTotalMinorUnitsByCurrency(bills);
  return (
    <section className="desk-average" aria-labelledby="desk-average-title">
      <header className="desk-section-head">
        <h2 id="desk-average-title">Monthly average</h2>
        <p>Yearly commitments smoothed into a monthly baseline.</p>
      </header>
      {totals.size === 0 && (
        <div className="desk-average-currency">
          <p className="desk-average-total">
            <strong>฿0.00</strong> <small>THB / mo</small>
          </p>
        </div>
      )}
      {currencies.map((currency) => {
        const categories = averages.get(currency);
        const total = totals.get(currency);
        if (!categories || total === undefined) return null;
        const rows = [...categories].sort(([, first], [, second]) => second - first);
        return (
          <div key={currency} className="desk-average-currency">
            <p className="desk-average-total">
              <strong>{billMoney(total, currency)}</strong> <small>{currency} / mo</small>
            </p>
            <dl className="desk-category-list">
              {rows.map(([category, amount]) => {
                const share = total > 0 ? Math.max(4, Math.round((amount / total) * 100)) : 0;
                return (
                  <div key={category} className="desk-category-row">
                    <dt>{category}</dt>
                    <dd>{billMoney(amount, currency)}</dd>
                    <span className="desk-category-rule" aria-hidden="true">
                      <i style={{ "--share": `${share}%` } as CSSProperties} />
                    </span>
                  </div>
                );
              })}
            </dl>
          </div>
        );
      })}
    </section>
  );
}

function Forecast({ bills, today }: {
  bills: readonly Bill[];
  today: string;
}) {
  const months = useMemo(() => forecastMonths(bills, today), [bills, today]);
  const present = currencies.filter((currency) => bills.some((bill) => bill.currency === currency));
  const [selected, setSelected] = useState<Bill["currency"] | null>(null);
  const currency = selected && present.includes(selected) ? selected : present[0] ?? "THB";
  const amounts = months.map(({ totals }) => totals.get(currency) ?? 0);
  const ceiling = Math.max(1, ...amounts);
  const total = amounts.reduce((sum, amount) => sum + amount, 0);
  const peak = useMemo(
    () => forecastPeakSummary(months, currency, billMoney),
    [months, currency],
  );
  const startYear = today.slice(0, 4);

  return (
    <section className="desk-forecast" aria-labelledby="desk-forecast-title">
      <header className="desk-forecast-head">
        <div className="desk-section-head">
          <h2 id="desk-forecast-title">12-month forecast</h2>
          <p>{peak.headline}</p>
        </div>
        {present.length > 1 && (
          <div className="desk-currencies" role="group" aria-label="Forecast currency">
            {present.map((code) => (
              <button
                key={code}
                type="button"
                aria-pressed={code === currency}
                onClick={() => setSelected(code)}
              >
                {code}
              </button>
            ))}
          </div>
        )}
      </header>
      <ol className="desk-forecast-months">
        {months.map(({ month }, index) => {
          const amount = amounts[index];
          const high = total > 0 && amount * 12 > total;
          const isPeak = peak.peakIndex === index;
          const lengthPct = amount === 0 ? 18 : Math.round(28 + (amount / ceiling) * 72);
          const monthYearCode = month.slice(0, 4);
          const showYear = index === 0 || (month.slice(5, 7) === "01" && monthYearCode !== startYear);
          return (
            <li key={month} data-month={month}>
              <a
                href={`/app/calendar/?month=${month}`}
                className="desk-slip-btn"
                data-high={high || undefined}
                data-peak={isPeak || undefined}
                data-empty={amount === 0 || undefined}
                title={`${monthYear.format(utc(month))}: ${billMoney(amount, currency)} ${currency}`}
                aria-label={`${monthYear.format(utc(month))}, ${billMoney(amount, currency)} ${currency}${isPeak ? ", heaviest month" : high ? ", above average" : ""}`}
              >
                <span className="desk-slip-head">
                  <time dateTime={month.slice(0, 7)}>{shortMonth.format(utc(month))}</time>
                  {showYear && <small>&apos;{monthYearCode.slice(-2)}</small>}
                </span>
                <span className="desk-slip-track" aria-hidden="true">
                  <span
                    className="desk-slip-paper"
                    style={{ "--slip-length": `${lengthPct}%` } as CSSProperties}
                  >
                    {isPeak && (
                      <span
                        className="desk-peak-tag"
                        style={{ "--stamp-angle": `${stampAngle("peak:" + month)}deg` } as CSSProperties}
                      >
                        PEAK
                      </span>
                    )}
                    <span className="desk-slip-amount">{slipMoney(amount, currency)}</span>
                  </span>
                </span>
              </a>
            </li>
          );
        })}
      </ol>
      {total > 0 && (
        <p className="desk-forecast-key">
          Longer slips mark heavier months in {currency}. Select any month to open its full calendar.
        </p>
      )}
    </section>
  );
}

export function BillDashboard({
  bills,
  today,
  busy,
  onEditBill,
  onMarkPaid,
  onUndoPayment,
}: {
  bills: readonly TrackerBill[];
  today: string;
  busy?: boolean;
  onEditBill?: (bill: TrackerBill, trigger: HTMLButtonElement) => void;
  onMarkPaid?: (bill: TrackerBill, input: MarkPaidInput) => Promise<MarkPaidOutcome | null>;
  onUndoPayment?: (bill: TrackerBill, paymentId?: string) => Promise<TrackerBill | null>;
}) {
  const [receipt, setReceipt] = useState<ReceiptSelection | null>(null);
  const agenda = useMemo(() => agendaEntries(bills, today), [bills, today]);
  const onReceipt: OpenReceipt = (entry, trigger) => setReceipt({ entry, trigger });
  const activeReceiptBill = receipt
    ? bills.find((item) => item.id === receipt.entry.bill.id) ?? receipt.entry.bill
    : null;

  return (
    <>
      <div className="desk-insights desk-summary-top">
        <MonthlyAverage bills={bills} />
        <Forecast bills={bills} today={today} />
      </div>
      <ScheduleStripSection
        bills={bills}
        today={today}
        agenda={agenda}
        onReceipt={onReceipt}
      />
      {receipt && activeReceiptBill && (
        <BillReceipt
          selection={receipt}
          currentBill={activeReceiptBill}
          today={today}
          busy={busy}
          onClose={() => setReceipt(null)}
          onEditBill={onEditBill}
          onMarkPaid={onMarkPaid}
          onUndoPayment={onUndoPayment}
        />
      )}
    </>
  );
}
