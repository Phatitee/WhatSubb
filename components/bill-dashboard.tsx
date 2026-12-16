"use client";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { CaretLeftIcon, CaretRightIcon, PencilSimpleIcon, XIcon } from "@phosphor-icons/react";
import { billMonogram, brandLogo } from "../lib/bill-logos";
import { money, monthlyTotalMinorUnitsByCurrency, type Bill } from "../lib/bills";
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

export function BillLogo({ name }: { name: string }) {
  const source = brandLogo(name);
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

type ReceiptSelection = { entry: BillOccurrence; trigger: HTMLButtonElement };
type OpenReceipt = (entry: BillOccurrence, trigger: HTMLButtonElement) => void;

function BillReceipt({
  selection, today, onClose, onEditBill, paidOn,
}: {
  selection: ReceiptSelection;
  today: string;
  onClose: () => void;
  onEditBill?: (bill: Bill, trigger: HTMLButtonElement) => void;
  paidOn?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  const skipFocusReturn = useRef(false);
  const { entry, trigger } = selection;
  const currency = entry.bill.currency;
  const tone = entryTone(entry, today);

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
          <BillLogo name={entry.bill.name} />
          <div>
            <h2 id="receipt-name">{entry.bill.name}</h2>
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
            <dd data-tone={tone}>{humanEntryTiming(entry, today)}</dd>
          </div>
          <div>
            <dt>Category</dt>
            <dd>{billCategory(entry.bill)}</dd>
          </div>
          {entry.amountInMinorUnits !== null && (
            <div className="desk-receipt-total">
              <dt>{isEstimatedBill(entry.bill) ? "Estimated total" : "Amount due"}</dt>
              <dd>{billMoney(entry.amountInMinorUnits, currency)} <span>{currency}</span></dd>
            </div>
          )}
        </dl>

        {/* TODO(C-08): Supply paidOn only from the recorded payment for this occurrence. */}
        {paidOn ? (
          <p
            className="desk-stamp desk-paid-stamp"
            style={{ "--stamp-angle": `${stampAngle(entry.bill.id + ":" + paidOn)}deg` } as CSSProperties}
          >
            PAID · <time dateTime={paidOn}>{dayMonth.format(utc(paidOn))}</time>
          </p>
        ) : tone === "late" ? (
          <p
            className="desk-stamp desk-overdue-stamp"
            style={{ "--stamp-angle": `${stampAngle(entry.bill.id + ":" + entry.date)}deg` } as CSSProperties}
          >
            OVERDUE
          </p>
        ) : null}

        {onEditBill && (
          <div className="desk-receipt-actions">
            <button
              type="button"
              className="desk-receipt-edit"
              onClick={() => {
                skipFocusReturn.current = true;
                dialog.current?.close();
                onEditBill(entry.bill, trigger);
              }}
            >
              <PencilSimpleIcon size={15} aria-hidden="true" />
              Edit bill
            </button>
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
  entries: BillOccurrence[];
  direction: "next" | "previous" | undefined;
  onNavigate: (month: string) => void;
  onReceipt: OpenReceipt;
}) {
  const offset = (utc(month).getUTCDay() + 6) % 7;
  const next = shiftCalendarMonths(month, 1);
  const monthDays = utc(shiftCalendarDays(next, -1)).getUTCDate();
  const cellCount = Math.ceil((offset + monthDays) / 7) * 7;
  const dayEntries = new Map<string, BillOccurrence[]>();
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
                      <BillLogo name={entry.bill.name} />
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
  entries: BillOccurrence[];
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
                    <BillLogo name={entry.bill.name} />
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
  onEditBill,
}: {
  bills: readonly Bill[];
  today: string;
  onEditBill?: (bill: Bill, trigger: HTMLButtonElement) => void;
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
      {receipt && (
        <BillReceipt
          selection={receipt}
          today={today}
          onClose={() => setReceipt(null)}
          onEditBill={onEditBill}
        />
      )}
    </>
  );
}
