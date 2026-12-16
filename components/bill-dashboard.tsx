"use client";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  ArrowCounterClockwiseIcon,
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
  stampAngle,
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
const weekdayShortDate = dateFormatter({ weekday: "short", day: "numeric", month: "short", year: "numeric" });
const utc = (date: string) => new Date(date + "T00:00:00Z");

export const billDate = (date: string) => fullDate.format(utc(date));
export const deskStampDate = (date: string) => weekdayShortDate.format(utc(date));
export const billMoney = (amount: number, currency: Bill["currency"]) => money(amount / 100, currency);

function slipMoney(amount: number, currency: Bill["currency"]): string {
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

function entryTone(entry: BillOccurrence, today: string) {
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

type ReceiptSelection = { entry: BillOccurrence<TrackerBill>; trigger: HTMLButtonElement };
type OpenReceipt = (entry: BillOccurrence<TrackerBill>, trigger: HTMLButtonElement) => void;

function parseAmountInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const [whole, frac = ""] = trimmed.split(".");
  const minor = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return isValidMinorAmount(minor) ? minor : null;
}

function BillReceipt({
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

function Calendar({
  month, today, entries, direction, onNavigate, onReceipt,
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
  const monthChargeCount = entries.length;

  return (
    <section className="desk-calendar" aria-labelledby="desk-title">
      <div className="desk-calendar-head">
        <div>
          <h2 aria-live="polite" aria-atomic="true">{monthYear.format(utc(month))}</h2>
          <p className="desk-calendar-sub">
            {monthChargeCount === 0
              ? "Nothing scheduled this month"
              : `${monthChargeCount} scheduled ${monthChargeCount === 1 ? "event" : "events"}`}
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

function Agenda({ entries, today, onReceipt }: {
  entries: BillOccurrence<TrackerBill>[];
  today: string;
  onReceipt: OpenReceipt;
}) {
  const subtotals = useMemo(() => agendaTotalsByCurrency(entries), [entries]);
  return (
    <section className="desk-agenda" aria-labelledby="desk-agenda-title">
      <div className="desk-roll-meta" aria-hidden="true">
        <span>WHATSUBB // 30-DAY ROLL</span>
        <span>{String(entries.length).padStart(2, "0")} {entries.length === 1 ? "ITEM" : "ITEMS"}</span>
      </div>
      <div className="desk-agenda-head">
        <h2 id="desk-agenda-title">Next 30 days</h2>
        <p>{dayMonth.format(utc(today))} – {dayMonth.format(utc(shiftCalendarDays(today, 29)))}</p>
      </div>
      {entries.length ? (
        <>
          <ul className="desk-roll-list">
            {entries.map((entry) => {
              const tone = entryTone(entry, today);
              return (
                <li key={entry.bill.id + entry.date}>
                  <button
                    type="button"
                    aria-haspopup="dialog"
                    onClick={(event) => onReceipt(entry, event.currentTarget)}
                  >
                    <BillLogo name={entry.bill.name} logo={entry.bill.logo} />
                    <span className="desk-agenda-name">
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
              );
            })}
          </ul>
          {subtotals.size > 0 && (
            <div className="desk-roll-totals">
              {currencies.map((currency) => {
                const amount = subtotals.get(currency);
                if (amount === undefined) return null;
                return (
                  <div key={currency} className="desk-roll-subtotal">
                    <span>30-day total ({currency})</span>
                    <strong>{billMoney(amount, currency)}</strong>
                  </div>
                );
              })}
            </div>
          )}
        </>
      ) : (
        <p className="desk-agenda-empty">Quiet stretch — nothing due in the next 30 days.</p>
      )}
      <div className="desk-roll-foot" aria-hidden="true">
        <span className="desk-roll-barcode" />
        <span>TAP ANY LINE TO INSPECT SLIP</span>
      </div>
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

function Forecast({ bills, today, onMonth }: {
  bills: readonly Bill[];
  today: string;
  onMonth: (month: string) => void;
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
              <button
                type="button"
                className="desk-slip-btn"
                data-high={high || undefined}
                data-peak={isPeak || undefined}
                data-empty={amount === 0 || undefined}
                title={`${monthYear.format(utc(month))}: ${billMoney(amount, currency)} ${currency}`}
                aria-label={`${monthYear.format(utc(month))}, ${billMoney(amount, currency)} ${currency}${isPeak ? ", heaviest month" : high ? ", above average" : ""}`}
                onClick={() => onMonth(month)}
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
              </button>
            </li>
          );
        })}
      </ol>
      {total > 0 && (
        <p className="desk-forecast-key">
          Longer slips mark heavier months in {currency}. Select any month to jump the calendar.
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
  const [month, setMonth] = useState(monthStart(today));
  const [direction, setDirection] = useState<"next" | "previous">();
  const [receipt, setReceipt] = useState<ReceiptSelection | null>(null);
  const calendar = useRef<HTMLDivElement>(null);
  const entries = useMemo(() => calendarEntries(bills, month), [bills, month]);
  const agenda = useMemo(() => agendaEntries(bills, today), [bills, today]);

  function navigate(next: string) {
    if (next === month) return;
    setDirection(next > month ? "next" : "previous");
    setMonth(next);
  }

  const onReceipt: OpenReceipt = (entry, trigger) => setReceipt({ entry, trigger });
  const activeReceiptBill = receipt
    ? bills.find((item) => item.id === receipt.entry.bill.id) ?? receipt.entry.bill
    : null;

  return (
    <>
      <div className="desk-overview" ref={calendar} tabIndex={-1}>
        <Calendar
          month={month}
          today={today}
          entries={entries}
          direction={direction}
          onNavigate={navigate}
          onReceipt={onReceipt}
        />
        <Agenda entries={agenda} today={today} onReceipt={onReceipt} />
      </div>
      <div className="desk-insights">
        <MonthlyAverage bills={bills} />
        <Forecast
          bills={bills}
          today={today}
          onMonth={(next) => {
            navigate(next);
            calendar.current?.focus();
            calendar.current?.scrollIntoView({ behavior: "instant", block: "start" });
          }}
        />
      </div>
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
