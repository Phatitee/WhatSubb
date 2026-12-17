"use client";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import Link from "next/link";
import {
  ArrowCounterClockwiseIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  CaretLeftIcon,
  CaretRightIcon,
  CheckIcon,
  PencilSimpleIcon,
  TrashIcon,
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
  categoryAverages,
  forecastMonths,
  forecastPeakSummary,
  humanEntryTiming,
  humanReceiptLead,
  monthStart,
  rangeEntries,
  weekDays,
  weekStart,
  type BillOccurrence,
} from "../lib/dashboard";
import {
  readSelectedForecastMonth,
  writeSelectedForecastMonth,
} from "../lib/session-cache";
import { api, type PaymentRecord, type TrackerBill } from "../lib/tracker-api";
import { BillAttachmentsCard } from "./bill-attachments";
import { ActionLabel, prefersReducedMotion } from "./loading-ui";

const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const currencies = ["THB", "USD"] as const;
const STABLE_CATEGORY_COLORS: Record<string, string> = {
  Subscriptions: "#C6FF3D",
  "Home & utilities": "#5EEAD4",
  Vehicle: "#FDE047",
  Insurance: "#86EFAC",
  Education: "#A7F3D0",
  "Debt & installments": "#94A3B8",
  Other: "#CBD5E1",
};
const FALLBACK_CATEGORY_COLORS = [
  "#C6FF3D",
  "#5EEAD4",
  "#FDE047",
  "#86EFAC",
  "#A7F3D0",
  "#94A3B8",
  "#CBD5E1",
] as const;

function categoryBarColor(label: string, index: number): string {
  return (
    STABLE_CATEGORY_COLORS[label] ??
    FALLBACK_CATEGORY_COLORS[index % FALLBACK_CATEGORY_COLORS.length]
  );
}

function dateFormatter(options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options });
}

const dayMonth = dateFormatter({ day: "numeric", month: "short" });
const fullDate = dateFormatter({ day: "numeric", month: "long", year: "numeric" });
const monthYear = dateFormatter({ month: "long", year: "numeric" });
const shortMonthYear = dateFormatter({ month: "short", year: "numeric" });
const shortMonth = dateFormatter({ month: "short" });
const shortWeekday = dateFormatter({ weekday: "short" });
const weekdayShortDate = dateFormatter({ weekday: "short", day: "numeric", month: "short", year: "numeric" });
const weekdayDayMonth = dateFormatter({ weekday: "short", day: "numeric", month: "short" });
const utc = (date: string) => new Date(date + "T00:00:00Z");

export const billDate = (date: string) => fullDate.format(utc(date));
export const billShortDate = (date: string) => dayMonth.format(utc(date));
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

export function cycleLabel(bill: Bill): string {
  switch (bill.cycle) {
    case "monthly":
      return "Monthly";
    case "annual":
      return "Yearly";
    case "weekly":
      return "Weekly";
    case "every_n_months":
      return `Every ${bill.cycleInterval} months`;
    case "every_n_years":
      return `Every ${bill.cycleInterval} years`;
    case "installments":
      return `${bill.installmentsPaid ?? 0}/${bill.installmentsTotal} installments`;
    case "variable":
      return "Monthly estimate";
    case "custom_dates":
      return `${bill.customDates?.length ?? 0} dates per year`;
    case "one_time":
      return "One-time";
  }
}

export function BillLogo({
  name,
  logo,
  size = "md",
}: {
  name: string;
  logo?: string | null;
  size?: "xs" | "sm" | "md" | "lg";
}) {
  const source = resolveBillLogo(name, logo);
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const isImage = Boolean(source && source !== failedSource);
  const sizeClass =
    size === "xs"
      ? " pulse-logo-xs"
      : size === "sm"
        ? " pulse-logo-sm"
        : size === "lg"
          ? " pulse-logo-lg"
          : "";
  const imgSize = size === "xs" ? 13 : size === "sm" ? 18 : size === "lg" ? 28 : 22;
  return (
    <span
      className={`pulse-logo${sizeClass}`}
      data-kind={isImage ? "brand" : "monogram"}
      aria-hidden="true"
    >
      {isImage && source ? (
        <img
          src={source}
          alt=""
          width={imgSize}
          height={imgSize}
          onError={() => setFailedSource(source)}
        />
      ) : (
        billMonogram(name)
      )}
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

export function BillDetail({
  selection,
  currentBill,
  today,
  busy,
  onClose,
  onEditBill,
  onDeleteBill,
  onMarkPaid,
  onUndoPayment,
}: {
  selection: ReceiptSelection;
  currentBill: TrackerBill;
  today: string;
  busy?: boolean;
  onClose: () => void;
  onEditBill?: (bill: TrackerBill, trigger: HTMLButtonElement) => void;
  onDeleteBill?: (bill: TrackerBill) => Promise<void> | void;
  onMarkPaid?: (bill: TrackerBill, input: MarkPaidInput) => Promise<MarkPaidOutcome | null>;
  onUndoPayment?: (bill: TrackerBill, paymentId?: string) => Promise<TrackerBill | null>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const skipFocusReturn = useRef(false);
  const { entry, trigger } = selection;
  const bill = currentBill;
  const currency = bill.currency;
  const tone = entryTone(entry, today);

  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [recorded, setRecorded] = useState<MarkPaidOutcome | null>(null);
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
    const container = sheet.current;
    if (!modal || !container) return;
    if (!modal.open) modal.showModal();

    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const motion = container.animate(
        [
          { transform: "translateY(14px) scale(0.97)", opacity: 0.4 },
          { transform: "none", opacity: 1 },
        ],
        { duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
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
    recorded?.payment ??
    payments.find((p) => p.scheduledDueDate && p.scheduledDueDate === entry.date) ??
    null;
  const canPayOccurrence =
    Boolean(onMarkPaid) &&
    !recordedForOccurrence &&
    !isBillClosed(bill) &&
    entry.amountInMinorUnits !== null &&
    (!currentScheduledDue || currentScheduledDue === entry.date);
  const nextDueAfterPayment = recorded
    ? getNextDueDate(recorded.subscription, today)
    : null;
  const closedAfterPayment = recorded ? isBillClosed(recorded.subscription) : false;

  const reminderOffset = bill.reminderOffsets?.[0] ?? 3;
  const reminderSummary =
    bill.remindersEnabled === false
      ? "Paused"
      : reminderOffset === 0
        ? "On due date"
        : `${reminderOffset} ${reminderOffset === 1 ? "day" : "days"} before`;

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
        setRecorded(outcome);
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
        setRecorded(null);
        setPayments((prev) => prev.filter((p) => p.id !== paymentId));
      }
    } finally {
      setPaying(false);
    }
  }

  const badgeClass = recordedForOccurrence
    ? "pulse-badge pulse-badge-paid"
    : tone === "late"
      ? "pulse-badge pulse-badge-overdue"
      : tone === "trial"
        ? "pulse-badge pulse-badge-trial"
        : tone === "today"
          ? "pulse-badge pulse-badge-lime"
          : "pulse-badge pulse-badge-soft";

  const badgeLabel = recordedForOccurrence
    ? `Paid ${dayMonth.format(utc(recordedForOccurrence.paidOn))}`
    : humanEntryTiming(entry, today);

  return (
    <dialog
      className="pulse-dialog"
      ref={dialog}
      aria-labelledby="bill-detail-name"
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
      <div ref={sheet} className="pulse-dialog-sheet">
        <div className="pulse-dialog-bar">
          <button
            type="button"
            className="pulse-btn pulse-btn-sm pulse-btn-surface"
            aria-label="Close bill detail"
            autoFocus
            onClick={() => dialog.current?.close()}
          >
            <ArrowLeftIcon size={15} aria-hidden="true" />
            Back
          </button>
          <div style={{ display: "flex", gap: 8 }}>
            {onEditBill && (
              <button
                type="button"
                className="pulse-btn pulse-btn-sm pulse-btn-surface"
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
            <button
              type="button"
              className="pulse-btn-icon"
              aria-label="Close"
              onClick={() => dialog.current?.close()}
            >
              <XIcon size={17} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="pulse-card">
          <div className="pulse-detail-hero">
            <BillLogo name={bill.name} logo={bill.logo} size="lg" />
            <div style={{ minWidth: 0, flex: 1 }}>
              <span className={badgeClass}>{badgeLabel}</span>
              <h2 id="bill-detail-name" className="pulse-detail-heading">
                {bill.name}
              </h2>
              <p className="pulse-page-sub" style={{ marginTop: 2 }}>
                {billCategory(bill)} · {cycleLabel(bill)}
              </p>
            </div>
          </div>

          {entry.amountInMinorUnits !== null && (
            <p className="pulse-detail-price">
              {billMoney(
                recordedForOccurrence?.amountInMinorUnits ?? entry.amountInMinorUnits,
                currency,
              )}
              <span>{currency}</span>
            </p>
          )}
          <p className="pulse-detail-lead">{humanReceiptLead(entry, today, billMoney)}</p>

          {recordedForOccurrence && (
            <div className="pulse-paid-confirm pulse-paid-reveal" role="status">
              <div>
                <strong>
                  Paid · {dayMonth.format(utc(recordedForOccurrence.paidOn))}
                </strong>
                <span>
                  {recorded
                    ? closedAfterPayment
                      ? "All payments complete — bill is now closed."
                      : nextDueAfterPayment
                        ? `Next due ${billDate(nextDueAfterPayment)}`
                        : "Payment recorded."
                    : "Payment recorded for this billing date."}
                </span>
              </div>
              {onUndoPayment && payments[0]?.id === recordedForOccurrence.id && (
                <button
                  type="button"
                  className="pulse-btn pulse-btn-sm pulse-btn-surface"
                  disabled={busy || paying}
                  onClick={() => void handleUndo(recordedForOccurrence.id)}
                >
                  <ArrowCounterClockwiseIcon size={15} aria-hidden="true" />
                  <ActionLabel idle="Undo payment" busy="Undoing…" isBusy={paying} />
                </button>
              )}
            </div>
          )}

          {canPayOccurrence && isEstimatedBill(bill) && (
            <label className="pulse-field" style={{ marginBottom: 12 }}>
              <span>Actual amount paid ({currency})</span>
              <input
                className="pulse-input pulse-tabular"
                type="number"
                min=".01"
                step=".01"
                value={actualAmount}
                onChange={(event) => setActualAmount(event.target.value)}
              />
            </label>
          )}

          {localError && (
            <p role="alert" className="pulse-banner pulse-banner-alert">
              {localError}
            </p>
          )}

          <div className="pulse-detail-actions">
            {canPayOccurrence && (
              <button
                type="button"
                className="pulse-btn pulse-btn-accent"
                disabled={busy || paying}
                onClick={() => void handleMarkPaid()}
              >
                <CheckIcon size={16} weight="bold" aria-hidden="true" />
                <ActionLabel idle="Mark as paid" busy="Recording…" isBusy={paying} />
              </button>
            )}
            {onDeleteBill && (
              <button
                type="button"
                className="pulse-btn pulse-btn-danger-outline"
                disabled={busy || paying}
                onClick={async () => {
                  await onDeleteBill(bill);
                  dialog.current?.close();
                }}
              >
                <TrashIcon size={16} aria-hidden="true" />
                Delete
              </button>
            )}
          </div>

          <dl className="pulse-info-grid">
            <div className="pulse-info-cell">
              <dt>Due date</dt>
              <dd>
                <time dateTime={entry.date}>{billDate(entry.date)}</time>
              </dd>
            </div>
            <div className="pulse-info-cell">
              <dt>Billing cycle</dt>
              <dd>{cycleLabel(bill)}</dd>
            </div>
            <div className="pulse-info-cell">
              <dt>Reminder</dt>
              <dd>{reminderSummary}</dd>
            </div>
            <div className="pulse-info-cell">
              <dt>Category</dt>
              <dd>{billCategory(bill)}</dd>
            </div>
          </dl>
        </div>

        {payments.length > 0 && (
          <div className="pulse-card">
            <div className="pulse-section-head" style={{ marginBottom: 4 }}>
              <h3 className="pulse-section-title">Payment history</h3>
              <span className="pulse-badge pulse-badge-soft">
                {payments.length} {payments.length === 1 ? "record" : "records"}
              </span>
            </div>
            <ul className="pulse-history-list">
              {payments.slice(0, 6).map((payment, index) => (
                <li key={payment.id} className="pulse-history-row">
                  <div className="pulse-history-date">
                    <strong>
                      <time dateTime={payment.paidOn}>{billDate(payment.paidOn)}</time>
                    </strong>
                    {payment.scheduledDueDate && (
                      <small>Scheduled for {dayMonth.format(utc(payment.scheduledDueDate))}</small>
                    )}
                  </div>
                  <div className="pulse-history-right">
                    <div style={{ textAlign: "right" }}>
                      <strong className="pulse-tabular" style={{ display: "block", fontSize: 15 }}>
                        {billMoney(payment.amountInMinorUnits, payment.currency)}
                      </strong>
                      <span className="pulse-badge pulse-badge-paid">
                        <CheckIcon size={11} weight="bold" aria-hidden="true" />
                        Paid
                      </span>
                    </div>
                    {index === 0 &&
                      onUndoPayment &&
                      (!recordedForOccurrence || recordedForOccurrence.id !== payment.id) && (
                        <button
                          type="button"
                          className="pulse-btn pulse-btn-sm pulse-btn-surface"
                          disabled={busy || paying}
                          onClick={() => void handleUndo(payment.id)}
                        >
                          Undo
                        </button>
                      )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        <BillAttachmentsCard subscriptionId={bill.id} disabled={busy || paying} />
      </div>
    </dialog>
  );
}

export const BillReceipt = BillDetail;

export function FullMonthCalendar({
  month,
  today,
  entries,
  selectedDate,
  onSelectDate,
  direction,
  onNavigate,
  onReceipt,
  pendingIndicators = false,
}: {
  month: string;
  today: string;
  entries: BillOccurrence<TrackerBill>[];
  selectedDate?: string | null;
  onSelectDate?: (date: string) => void;
  direction: "next" | "previous" | undefined;
  onNavigate: (month: string) => void;
  onReceipt: OpenReceipt;
  pendingIndicators?: boolean;
}) {
  const sheetRef = useRef<HTMLDivElement>(null);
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

  useEffect(() => {
    const el = sheetRef.current;
    if (!el || !direction || prefersReducedMotion()) return;
    el.getAnimations().forEach((anim) => anim.cancel());
  }, [month, direction]);

  return (
    <section
      className="pulse-card pulse-calendar-full"
      aria-labelledby="pulse-calendar-title"
    >
      <div className="pulse-cal-header">
        <div>
          <h2
            id="pulse-calendar-title"
            className="pulse-section-title"
            style={{ fontSize: 20 }}
            aria-live="polite"
            aria-atomic="true"
          >
            {monthYear.format(utc(month))}
          </h2>
          <p className="pulse-section-sub pulse-tabular">
            {pendingIndicators
              ? "Loading scheduled bills…"
              : totals.size > 0
                ? currencies
                    .filter((code) => totals.has(code))
                    .map((code) => `${billMoney(totals.get(code)!, code)} ${code}`)
                    .join(" · ") + " due"
                : monthChargeCount === 0
                  ? "Nothing scheduled this month"
                  : `${monthChargeCount} scheduled ${monthChargeCount === 1 ? "event" : "events"}`}
          </p>
        </div>
        <div className="pulse-week-controls" aria-label="Calendar navigation" role="group">
          <button
            type="button"
            className="pulse-btn-icon"
            aria-label="Previous month"
            onClick={() => onNavigate(shiftCalendarMonths(month, -1))}
          >
            <CaretLeftIcon size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="pulse-btn pulse-btn-sm pulse-btn-surface"
            onClick={() => {
              onNavigate(monthStart(today));
              onSelectDate?.(today);
            }}
          >
            Today
          </button>
          <button
            type="button"
            className="pulse-btn-icon"
            aria-label="Next month"
            onClick={() => onNavigate(next)}
          >
            <CaretRightIcon size={16} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="pulse-cal-window">
        <div ref={sheetRef} className="pulse-cal-sheet" key={month} data-direction={direction}>
          <div className="pulse-cal-weekdays" aria-hidden="true">
            {weekdays.map((day) => (
              <span key={day}>{day}</span>
            ))}
          </div>
          <div className="pulse-cal-grid">
            {Array.from({ length: cellCount }, (_, index) => {
              const date = shiftCalendarDays(month, index - offset);
              const outside = date < month || date >= next;
              const isToday = date === today;
              const isSelected = !outside && selectedDate === date;
              const items = outside ? undefined : dayEntries.get(date);
              return (
                <div
                  key={date}
                  className="pulse-cal-cell"
                  data-outside={outside || undefined}
                  data-today={isToday || undefined}
                  data-selected={isSelected || undefined}
                  aria-hidden={outside || undefined}
                  onClick={() => {
                    if (!outside) onSelectDate?.(date);
                  }}
                >
                  <time
                    className="pulse-cal-num"
                    dateTime={date}
                    aria-current={isToday ? "date" : undefined}
                  >
                    {Number(date.slice(-2))}
                  </time>
                  {pendingIndicators && !outside && index % 5 === 1 ? (
                    <span className="pulse-skel pulse-cal-cell-pending" aria-hidden="true" />
                  ) : (
                    items &&
                    items.length > 0 && (
                      <div className="pulse-cal-icons">
                        {items.map((entry) => (
                          <button
                            key={entry.bill.id + (entry.trialEnds ? "-trial" : "")}
                            type="button"
                            className="pulse-cal-chip"
                            data-tone={entryTone(entry, today)}
                            aria-label={`View ${entry.bill.name} on ${billDate(date)}`}
                            aria-haspopup="dialog"
                            onClick={(event) => {
                              event.stopPropagation();
                              onSelectDate?.(date);
                              onReceipt(entry, event.currentTarget);
                            }}
                          >
                            <BillLogo name={entry.bill.name} logo={entry.bill.logo} size="xs" />
                            <span className="pulse-cal-chip-label">{entry.bill.name}</span>
                          </button>
                        ))}
                      </div>
                    )
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="pulse-cal-legend" aria-hidden="true">
        <span>
          <i data-tone="today" /> Neon tile = Today
        </span>
        <span>
          <i data-tone="late" /> Red badge = Overdue
        </span>
        <span>
          <i data-tone="trial" /> Amber badge = Trial ends
        </span>
      </div>
    </section>
  );
}

function SpendingSummaryCard({
  bills,
  agenda,
  currency,
  presentCurrencies,
  onSelectCurrency,
}: {
  bills: readonly Bill[];
  agenda: readonly BillOccurrence[];
  currency: Bill["currency"];
  presentCurrencies: readonly Bill["currency"][];
  onSelectCurrency: (currency: Bill["currency"]) => void;
}) {
  const averages = useMemo(() => categoryAverages(bills), [bills]);
  const totals = useMemo(() => monthlyTotalMinorUnitsByCurrency(bills), [bills]);
  const next30ByCurrency = useMemo(() => agendaTotalsByCurrency(agenda), [agenda]);

  const activeTotal = totals.get(currency) ?? 0;
  const activeNext30 = next30ByCurrency.get(currency) ?? 0;
  const otherCurrencies = presentCurrencies.filter((code) => code !== currency);
  const categoriesMap = averages.get(currency);
  const categoryRows = categoriesMap
    ? [...categoriesMap].sort(([, first], [, second]) => second - first)
    : [];

  return (
    <section
      className="pulse-card-dark pulse-home-summary"
      aria-labelledby="pulse-average-title"
    >
      <div className="pulse-hero-top">
        <h2 className="pulse-hero-label">
          <span id="pulse-average-title">Monthly average</span> · {currency}
        </h2>
        {presentCurrencies.length > 1 && (
          <div className="pulse-seg pulse-seg-dark" role="group" aria-label="Summary currency">
            {presentCurrencies.map((code) => (
              <button
                key={code}
                type="button"
                className="pulse-seg-btn"
                aria-pressed={code === currency}
                onClick={() => onSelectCurrency(code)}
              >
                {code}
              </button>
            ))}
          </div>
        )}
      </div>

      <p className="pulse-hero-amount">
        {billMoney(activeTotal, currency)}
        <span className="pulse-hero-unit">/mo</span>
      </p>

      <div className="pulse-hero-subrow">
        <span>
          Next 30 days cash: <strong>{billMoney(activeNext30, currency)}</strong>
        </span>
        {otherCurrencies.map((code) => {
          const otherAvg = totals.get(code) ?? 0;
          return (
            <span key={code}>
              Also {billMoney(otherAvg, code)}/mo ({code})
            </span>
          );
        })}
      </div>

      {categoryRows.length > 0 && activeTotal > 0 && (
        <>
          <div className="pulse-cat-bar" aria-hidden="true">
            {categoryRows.map(([cat, amount], index) => {
              const pct = Math.max(4, Math.round((amount / activeTotal) * 100));
              return (
                <span
                  key={cat}
                  className="pulse-cat-bar-seg"
                  style={{
                    width: `${pct}%`,
                    backgroundColor: categoryBarColor(cat, index),
                  }}
                />
              );
            })}
          </div>
          <dl className="pulse-cat-legend">
            {categoryRows.slice(0, 6).map(([cat, amount], index) => (
              <div key={cat} className="pulse-cat-leg-item">
                <dt className="pulse-cat-leg-name">
                  <span
                    className="pulse-cat-leg-dot"
                    style={{
                      backgroundColor: categoryBarColor(cat, index),
                    }}
                    aria-hidden="true"
                  />
                  <span>{cat}</span>
                </dt>
                <dd className="pulse-cat-leg-val">{billMoney(amount, currency)}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </section>
  );
}

function ForecastCard({
  bills,
  today,
  currency,
}: {
  bills: readonly Bill[];
  today: string;
  currency: Bill["currency"];
}) {
  const months = useMemo(() => forecastMonths(bills, today), [bills, today]);
  const amounts = months.map(({ totals }) => totals.get(currency) ?? 0);
  const ceiling = Math.max(1, ...amounts);
  const peak = useMemo(
    () => forecastPeakSummary(months, currency, billMoney),
    [months, currency],
  );
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);

  useEffect(() => {
    const saved = readSelectedForecastMonth();
    if (saved && months.some((m) => m.month === saved)) {
      setSelectedMonth(saved);
    }
  }, [months]);

  const activeIndex = useMemo(() => {
    if (selectedMonth) {
      const idx = months.findIndex((m) => m.month === selectedMonth);
      if (idx >= 0) return idx;
    }
    return peak.peakIndex !== null && peak.peakIndex >= 0 ? peak.peakIndex : 0;
  }, [selectedMonth, months, peak.peakIndex]);

  const activeMonthData = months[activeIndex];
  const activeAmount = amounts[activeIndex] ?? 0;

  return (
    <section
      className="pulse-card pulse-home-forecast"
      aria-labelledby="pulse-forecast-title"
    >
      <div className="pulse-section-head">
        <div>
          <h2 id="pulse-forecast-title" className="pulse-section-title">
            12-month forecast
          </h2>
          <p className="pulse-section-sub">{peak.headline}</p>
        </div>
        <span className="pulse-badge pulse-badge-soft">{currency}</span>
      </div>

      <ol className="pulse-forecast-bars">
        {months.map(({ month }, index) => {
          const amount = amounts[index];
          const isPeak = peak.peakIndex === index;
          const isCurrent = index === 0;
          const isActive = index === activeIndex;
          const heightPct = amount === 0 ? 12 : Math.round(18 + (amount / ceiling) * 82);
          return (
            <li key={month} data-month={month} className="pulse-f-item">
              <Link
                href={`/app/calendar/?month=${month}`}
                className="pulse-f-col"
                data-peak={isPeak || undefined}
                data-current={!isPeak && isCurrent ? true : undefined}
                data-active={isActive || undefined}
                title={`${monthYear.format(utc(month))}: ${billMoney(amount, currency)} ${currency}`}
                aria-label={`${monthYear.format(utc(month))}, ${billMoney(amount, currency)} ${currency}${isPeak ? ", heaviest month" : ""}`}
                onMouseEnter={() => setSelectedMonth(month)}
                onFocus={() => setSelectedMonth(month)}
                onClick={() => writeSelectedForecastMonth(month)}
              >
                <span className="pulse-f-bar-wrap" aria-hidden="true">
                  <span className="pulse-f-peak-tag">{slipMoney(amount, currency)}</span>
                  <span
                    className="pulse-f-bar"
                    style={{ height: `${heightPct}%` } as CSSProperties}
                  />
                </span>
                <time className="pulse-f-month" dateTime={month.slice(0, 7)}>
                  {shortMonth.format(utc(month))}
                </time>
              </Link>
            </li>
          );
        })}
      </ol>

      {activeMonthData && (
        <div className="pulse-forecast-readout pulse-tabular">
          <span>
            {monthYear.format(utc(activeMonthData.month))}:{" "}
            <strong>{billMoney(activeAmount, currency)}</strong>
          </span>
          <Link
            href={`/app/calendar/?month=${activeMonthData.month}`}
            className="pulse-section-link"
            onClick={() => writeSelectedForecastMonth(activeMonthData.month)}
          >
            View month
          </Link>
        </div>
      )}
    </section>
  );
}

function ScheduleColumn({
  bills,
  today,
  agenda,
  lastSavedBillId,
  onReceipt,
}: {
  bills: readonly TrackerBill[];
  today: string;
  agenda: BillOccurrence<TrackerBill>[];
  lastSavedBillId?: string | null;
  onReceipt: OpenReceipt;
}) {
  const [weekMonday, setWeekMonday] = useState(() => weekStart(today));
  const [weekDirection, setWeekDirection] = useState<"next" | "previous" | undefined>();
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const weekStripRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const prevRowTops = useRef<Map<string, number>>(new Map());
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
    const overdueMatch = agenda.filter(
      (entry) =>
        entry.date === selectedDay &&
        !dayItems.some((item) => item.bill.id === entry.bill.id && item.date === entry.date),
    );
    return [...overdueMatch, ...dayItems];
  }, [selectedDay, agenda, bills]);

  // M06: cancel stale week transition immediately on direction reversal
  useEffect(() => {
    const el = weekStripRef.current;
    if (!el || !weekDirection || prefersReducedMotion()) return;
    el.getAnimations().forEach((anim) => anim.cancel());
  }, [weekMonday, weekDirection]);

  // M11: smoothly reposition affected rows over 180ms when order changes
  useLayoutEffect(() => {
    const nextTops = new Map<string, number>();
    const reduced = prefersReducedMotion();
    for (const [key, el] of rowRefs.current.entries()) {
      if (!el.isConnected) continue;
      const top = el.getBoundingClientRect().top;
      nextTops.set(key, top);
      const prevTop = prevRowTops.current.get(key);
      if (!reduced && prevTop !== undefined) {
        const dy = prevTop - top;
        if (Math.abs(dy) >= 4 && Math.abs(dy) < 600) {
          el.getAnimations().forEach((anim) => anim.cancel());
          el.animate(
            [{ transform: `translateY(${dy}px)` }, { transform: "none" }],
            { duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
          );
        }
      }
    }
    prevRowTops.current = nextTops;
  }, [visibleEntries]);

  const firstUpcomingIdx = useMemo(
    () => visibleEntries.findIndex((entry) => entry.date >= today),
    [visibleEntries, today],
  );
  const hasOverdueBeforeNow = !selectedDay && firstUpcomingIdx > 0;
  const onlyOverdue = !selectedDay && visibleEntries.length > 0 && firstUpcomingIdx === -1;

  function selectDay(iso: string) {
    setSelectedDay((prev) => (prev === iso ? null : iso));
  }

  function shiftWeek(deltaDays: number) {
    setWeekDirection(deltaDays > 0 ? "next" : "previous");
    setWeekMonday((prev) => shiftCalendarDays(prev, deltaDays));
  }

  function jumpToday() {
    const currentMonday = weekStart(today);
    setWeekDirection(
      currentMonday === weekMonday
        ? undefined
        : currentMonday > weekMonday
          ? "next"
          : "previous",
    );
    setWeekMonday(currentMonday);
    setSelectedDay(null);
  }

  return (
    <section
      className="pulse-home-schedule"
      aria-label="Upcoming schedule"
    >
      <div className="pulse-section-head" style={{ marginBottom: 0 }}>
        <div>
          <h2 className="pulse-section-title">
            This week · {shortMonthYear.format(utc(weekMonday))}
          </h2>
        </div>
        <div className="pulse-week-controls">
          <div className="pulse-week-controls" role="group" aria-label="Week navigation">
            <button
              type="button"
              className="pulse-btn-icon"
              aria-label="Previous week"
              onClick={() => shiftWeek(-7)}
            >
              <CaretLeftIcon size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="pulse-btn pulse-btn-sm pulse-btn-surface"
              onClick={jumpToday}
            >
              Today
            </button>
            <button
              type="button"
              className="pulse-btn-icon"
              aria-label="Next week"
              onClick={() => shiftWeek(7)}
            >
              <CaretRightIcon size={15} aria-hidden="true" />
            </button>
          </div>
          <Link
            href={`/app/calendar/?month=${monthStart(activeDay)}`}
            className="pulse-section-link"
            aria-label="Open full calendar"
          >
            Full calendar
            <ArrowRightIcon size={14} weight="bold" aria-hidden="true" />
          </Link>
        </div>
      </div>

      <div className="pulse-week-window">
        <div
          ref={weekStripRef}
          key={weekMonday}
          className="pulse-week-strip"
          data-direction={weekDirection}
          role="group"
          aria-label="Week days"
        >
          {days.map((iso) => {
            const isToday = iso === today;
            const isSelected = selectedDay ? iso === selectedDay : isToday;
            const dayItems = dotsByDay.get(iso) ?? [];
            return (
              <button
                key={iso}
                type="button"
                className="pulse-day-chip"
                aria-pressed={isSelected}
                aria-current={isToday ? "date" : undefined}
                data-today={isToday || undefined}
                aria-label={`${billDate(iso)}${dayItems.length ? `, ${dayItems.length} ${dayItems.length === 1 ? "bill" : "bills"}` : ""}`}
                onClick={() => selectDay(iso)}
              >
                <span className="pulse-day-dow">{shortWeekday.format(utc(iso))}</span>
                <strong className="pulse-day-num">{Number(iso.slice(-2))}</strong>
                <span className="pulse-day-dots" aria-hidden="true">
                  {dayItems.slice(0, 3).map((item, idx) => (
                    <i
                      key={item.bill.id + idx}
                      className="pulse-day-dot"
                      data-tone={entryTone(item, today)}
                    />
                  ))}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {selectedDay && (
        <div className="pulse-day-filter-bar">
          <span>Showing {billDate(selectedDay)}</span>
          <button
            type="button"
            className="pulse-section-link"
            onClick={() => setSelectedDay(null)}
          >
            Show next 30 days
          </button>
        </div>
      )}

      {bills.length === 0 ? (
        <div className="pulse-card" style={{ textAlign: "center", padding: "28px 20px" }}>
          <p className="pulse-page-sub" style={{ margin: 0 }}>
            Add your first bill to see what you’ll owe each month.
          </p>
        </div>
      ) : visibleEntries.length === 0 ? (
        <div className="pulse-card" style={{ textAlign: "center", padding: "24px 18px" }}>
          <p className="pulse-page-sub" style={{ margin: 0 }}>
            {selectedDay
              ? `Nothing due on ${billDate(selectedDay)}.`
              : "Quiet stretch — nothing due in the next 30 days."}
          </p>
        </div>
      ) : (
        <div className="pulse-stack">
          {!selectedDay && !hasOverdueBeforeNow && !onlyOverdue && (
            <div className="pulse-now-divider" aria-hidden="true">
              Now · {weekdayDayMonth.format(utc(today))}
            </div>
          )}

          {visibleEntries.map((entry, index) => {
            const tone = entryTone(entry, today);
            const isNextUp = !selectedDay && index === firstUpcomingIdx;
            const showNowBefore = hasOverdueBeforeNow && index === firstUpcomingIdx;
            const statusText = humanEntryTiming(entry, today);
            const rowKey = entry.bill.id + entry.date + (entry.trialEnds ? "-t" : "");
            const isJustSaved = lastSavedBillId === entry.bill.id;
            return (
              <Fragment key={rowKey}>
                {showNowBefore && (
                  <div className="pulse-now-divider" aria-hidden="true">
                    Now · {weekdayDayMonth.format(utc(today))}
                  </div>
                )}
                <button
                  ref={(el) => {
                    if (el) rowRefs.current.set(rowKey, el);
                    else rowRefs.current.delete(rowKey);
                  }}
                  type="button"
                  className={`pulse-bill-card${isJustSaved ? " pulse-row-saved" : ""}`}
                  data-tone={tone}
                  data-next={isNextUp || undefined}
                  aria-haspopup="dialog"
                  aria-label={`View ${entry.bill.name} on ${billDate(entry.date)}`}
                  onClick={(event) => onReceipt(entry, event.currentTarget)}
                >
                  <BillLogo name={entry.bill.name} logo={entry.bill.logo} />
                  <div className="pulse-bill-mid">
                    <div className="pulse-bill-name-row">
                      <span className="pulse-bill-name">{entry.bill.name}</span>
                      {tone === "late" && (
                        <span className="pulse-badge pulse-badge-overdue">{statusText}</span>
                      )}
                      {tone === "trial" && (
                        <span className="pulse-badge pulse-badge-trial">
                          Trial ends {dayMonth.format(utc(entry.date))}
                        </span>
                      )}
                      {isNextUp && tone !== "trial" && (
                        <span className="pulse-badge pulse-badge-lime">Next up</span>
                      )}
                    </div>
                    <div className="pulse-bill-meta">
                      {dayMonth.format(utc(entry.date))} · {billCategory(entry.bill)}
                      {isEstimatedBill(entry.bill) ? " · Est." : ""}
                    </div>
                  </div>
                  <div className="pulse-bill-right">
                    {entry.amountInMinorUnits !== null ? (
                      <>
                        <span className="pulse-bill-price">
                          {billMoney(entry.amountInMinorUnits, entry.bill.currency)}
                        </span>
                        <span className="pulse-bill-subprice">{entry.bill.currency}</span>
                      </>
                    ) : (
                      <span className="pulse-badge pulse-badge-trial">Free trial</span>
                    )}
                  </div>
                </button>
              </Fragment>
            );
          })}

          {onlyOverdue && (
            <div className="pulse-now-divider" aria-hidden="true">
              Now · {weekdayDayMonth.format(utc(today))}
            </div>
          )}
        </div>
      )}

      {bills.length > 0 && (
        <Link
          href="/app/bills/"
          className="pulse-btn pulse-btn-surface pulse-btn-full"
        >
          View all {bills.length} {bills.length === 1 ? "bill" : "bills"}
        </Link>
      )}
    </section>
  );
}

export function BillDashboard({
  bills,
  today,
  busy,
  lastSavedBillId,
  onEditBill,
  onDeleteBill,
  onMarkPaid,
  onUndoPayment,
}: {
  bills: readonly TrackerBill[];
  today: string;
  busy?: boolean;
  lastSavedBillId?: string | null;
  onEditBill?: (bill: TrackerBill, trigger: HTMLButtonElement) => void;
  onDeleteBill?: (bill: TrackerBill) => Promise<void> | void;
  onMarkPaid?: (bill: TrackerBill, input: MarkPaidInput) => Promise<MarkPaidOutcome | null>;
  onUndoPayment?: (bill: TrackerBill, paymentId?: string) => Promise<TrackerBill | null>;
}) {
  const [selectedDetail, setSelectedDetail] = useState<ReceiptSelection | null>(null);
  const presentCurrencies = useMemo(
    () => currencies.filter((code) => bills.some((bill) => bill.currency === code)),
    [bills],
  );
  const [selectedCurrency, setSelectedCurrency] = useState<Bill["currency"] | null>(null);
  const activeCurrency: Bill["currency"] =
    selectedCurrency && presentCurrencies.includes(selectedCurrency)
      ? selectedCurrency
      : presentCurrencies[0] ?? "THB";

  const agenda = useMemo(() => agendaEntries(bills, today), [bills, today]);
  const onReceipt: OpenReceipt = (entry, trigger) => setSelectedDetail({ entry, trigger });
  const activeDetailBill = selectedDetail
    ? bills.find((item) => item.id === selectedDetail.entry.bill.id) ?? selectedDetail.entry.bill
    : null;

  return (
    <>
      <div className="pulse-home-grid">
        <SpendingSummaryCard
          bills={bills}
          agenda={agenda}
          currency={activeCurrency}
          presentCurrencies={presentCurrencies}
          onSelectCurrency={setSelectedCurrency}
        />
        <ForecastCard bills={bills} today={today} currency={activeCurrency} />
        <ScheduleColumn
          bills={bills}
          today={today}
          agenda={agenda}
          lastSavedBillId={lastSavedBillId}
          onReceipt={onReceipt}
        />
      </div>

      {selectedDetail && activeDetailBill && (
        <BillDetail
          selection={selectedDetail}
          currentBill={activeDetailBill}
          today={today}
          busy={busy}
          onClose={() => setSelectedDetail(null)}
          onEditBill={onEditBill}
          onDeleteBill={onDeleteBill}
          onMarkPaid={onMarkPaid}
          onUndoPayment={onUndoPayment}
        />
      )}
    </>
  );
}
