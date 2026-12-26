"use client";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { paymentMethodsCatalog } from "../lib/i18n/messages/payment-methods";
import { MethodBreakdownCard } from "./method-breakdown";
import { MethodName } from "./payment-methods";
import { usePaymentMethods } from "./use-payment-methods";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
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
  getNextDueAmountInMinorUnits,
  isBillClosed,
  isValidMinorAmount,
  money,
  monthlyAverageMinorUnits,
  monthlyTotalMinorUnitsByCurrency,
  parseMinorUnits,
  type Bill,
} from "../lib/bills";
import { isEstimatedBill, isValidIsoDate, shiftCalendarDays, shiftCalendarMonths } from "../lib/cycles";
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
  scheduleRangeLabel,
  scheduleStripDays,
  type BillOccurrence,
} from "../lib/dashboard";
import {
  formatDate,
  formatDayMonth,
  formatMoney,
  formatMonthYear,
  formatWeekday,
  pickCatalog,
  type Locale,
} from "../lib/i18n";
import { commonCatalog } from "../lib/i18n/messages/common";
import { scheduleCatalog } from "../lib/i18n/messages/schedule";
import { useCatalog, useLocale, useMessages } from "../lib/i18n/react";
import {
  readSelectedForecastMonth,
  writeSelectedForecastMonth,
} from "../lib/session-cache";
import { api, type PaymentRecord, type TrackerBill } from "../lib/tracker-api";
import { BillAttachmentsCard } from "./bill-attachments";
import { BillSplitCard } from "./bill-split";
import { ActionLabel, prefersReducedMotion } from "./loading-ui";
import { VehicleLabel } from "./vehicle-label";
import { useVehicles } from "./use-vehicles";

const currencies = ["THB", "USD"] as const;
const STABLE_CATEGORY_COLORS: Record<string, string> = {
  Subscriptions: "#C6FF3D",
  "สมาชิกและบริการ": "#C6FF3D",
  "Home & utilities": "#5EEAD4",
  "บ้านและสาธารณูปโภค": "#5EEAD4",
  Vehicle: "#FDE047",
  Vehicles: "#FDE047",
  "รถยนต์และพาหนะ": "#FDE047",
  Insurance: "#86EFAC",
  "Insurance & health": "#86EFAC",
  "ประกันและสุขภาพ": "#86EFAC",
  Education: "#A7F3D0",
  "การศึกษา": "#A7F3D0",
  "Debt & installments": "#94A3B8",
  Installments: "#94A3B8",
  "ผ่อนชำระ": "#94A3B8",
  Other: "#CBD5E1",
  "อื่นๆ": "#CBD5E1",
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

const utc = (date: string) => new Date(date + "T00:00:00Z");

export const billDate = (date: string, locale: Locale = "en") =>
  formatDate(date, locale, { day: "numeric", month: "long", year: "numeric" });
export const billShortDate = (date: string, locale: Locale = "en") =>
  formatDayMonth(date, locale, "short");
export const deskStampDate = (date: string, locale: Locale = "en") =>
  formatDate(date, locale, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
export const billMoney = (amount: number, currency: Bill["currency"], locale: Locale = "en") =>
  locale === "th" ? formatMoney(amount, currency, "th") : money(amount / 100, currency);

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

export function cycleLabel(bill: Bill, locale: Locale = "en"): string {
  const common = pickCatalog(commonCatalog, locale).cycles;
  const detail = pickCatalog(scheduleCatalog, locale).detail;
  switch (bill.cycle) {
    case "monthly":
      return common.monthly;
    case "annual":
      return common.annual;
    case "weekly":
      return common.weekly;
    case "every_n_months":
      return common.everyMonths(bill.cycleInterval ?? 2);
    case "every_n_years":
      return common.everyYears(bill.cycleInterval ?? 2);
    case "installments":
      return detail.cycleInstallments(bill.installmentsPaid ?? 0, bill.installmentsTotal ?? 0);
    case "variable":
      return detail.cycleMonthlyEstimate;
    case "custom_dates":
      return detail.cycleCustomDates(bill.customDates?.length ?? 0);
    case "one_time":
      return common.one_time;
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

export function parseAmountInput(raw: string): number | null {
  const minor = parseMinorUnits(raw);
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
  const { locale } = useLocale();
  const common = useMessages();
  const t = useCatalog(scheduleCatalog).detail;
  const paymentState = usePaymentMethods();
  const paymentText = useCatalog(paymentMethodsCatalog);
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
    if (recorded) return;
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
  }, [bill.id, recorded]);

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
  const nextDueAfterPayment = recordedForOccurrence ? currentScheduledDue : null;

  const reminderSummary = currentScheduledDue ? billReminder(bill, t) : t.noScheduledCharge;

  async function handleMarkPaid() {
    if (!onMarkPaid || paying) return;
    setLocalError("");
    let amountOverride: number | undefined;
    if (isEstimatedBill(bill)) {
      const parsed = parseAmountInput(actualAmount);
      if (parsed === null) {
        setLocalError(t.invalidPaidAmount);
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
    ? t.paidBadge(billShortDate(recordedForOccurrence.paidOn, locale))
    : humanEntryTiming(entry, today, locale);

  const fmtAmount = (minor: number, code: Bill["currency"]) => billMoney(minor, code, locale);

  return (
    <dialog
      className="pulse-dialog pulse-bill-detail"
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
            aria-label={t.closeDetailAria}
            autoFocus
            onClick={() => dialog.current?.close()}
          >
            <ArrowLeftIcon size={15} aria-hidden="true" />
            {common.actions.back}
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
                {t.editBill}
              </button>
            )}
            <button
              type="button"
              className="pulse-btn-icon"
              aria-label={common.actions.close}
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
                {billCategory(bill, locale)} · {cycleLabel(bill, locale)}
                {bill.vehicleId && <VehicleLabel vehicleId={bill.vehicleId} />}
              </p>
            </div>
          </div>

          {entry.amountInMinorUnits !== null && (
            <p className="pulse-detail-price">
              {billMoney(
                recordedForOccurrence?.amountInMinorUnits ?? entry.amountInMinorUnits,
                currency,
                locale,
              )}
              {locale === "en" && <span>{currency}</span>}
            </p>
          )}
          {!recordedForOccurrence && (
            <p className="pulse-detail-lead">
              {currentScheduledDue || entry.trialEnds
                ? humanReceiptLead(entry, today, fmtAmount, locale)
                : t.noScheduledChargePeriod}
              {canPayOccurrence && t.markPaidNote}
            </p>
          )}

          {recordedForOccurrence && (
            <div className="pulse-paid-confirm pulse-paid-reveal" role="status">
              <div>
                <span>{t.recordedPaidOn(billShortDate(recordedForOccurrence.paidOn, locale))}</span>
                <strong>
                  {nextDueAfterPayment
                    ? t.nextDue(billDate(nextDueAfterPayment, locale))
                    : t.noFurtherPayment}
                </strong>
              </div>
              {onUndoPayment && payments[0]?.id === recordedForOccurrence.id && (
                <button
                  type="button"
                  className="pulse-btn pulse-btn-sm pulse-btn-surface"
                  disabled={busy || paying}
                  onClick={() => void handleUndo(recordedForOccurrence.id)}
                >
                  <ArrowCounterClockwiseIcon size={15} aria-hidden="true" />
                  <ActionLabel idle={t.undoPayment} busy={t.undoing} isBusy={paying} />
                </button>
              )}
            </div>
          )}

          {canPayOccurrence && isEstimatedBill(bill) && (
            <label className="pulse-field" style={{ marginBottom: 12 }}>
              <span>{t.actualAmountLabel(currency)}</span>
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
                <ActionLabel idle={t.markAsPaid} busy={t.recording} isBusy={paying} />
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
                {common.actions.delete}
              </button>
            )}
          </div>

          <dl className="pulse-info-grid">
            {!recordedForOccurrence && (
              <div className="pulse-info-cell">
                <dt>{t.dueDate}</dt>
                <dd>{currentScheduledDue || entry.trialEnds
                  ? <time dateTime={entry.date}>{billDate(entry.date, locale)}</time>
                  : t.noDateSet}</dd>
              </div>
            )}
            <div className="pulse-info-cell">
              <dt>{t.billingCycle}</dt>
              <dd>{cycleLabel(bill, locale)}</dd>
            </div>
            <div className="pulse-info-cell">
              <dt>{t.reminder}</dt>
              <dd>{reminderSummary}</dd>
            </div>
            <div className="pulse-info-cell">
              <dt>{t.category}</dt>
              <dd>{billCategory(bill, locale)}</dd>
            </div>
            {paymentState.available && (
              <div className="pulse-info-cell pulse-info-cell-wide">
                <dt>{paymentText.cell}</dt>
                <dd><MethodName method={paymentState.methods?.find((m) => m.id === bill.paymentMethodId) ?? null} /></dd>
              </div>
            )}
          </dl>
        </div>

        {payments.length > 0 && (
          <div className="pulse-card">
            <div className="pulse-section-head" style={{ marginBottom: 4 }}>
              <h3 className="pulse-section-title">{t.paymentHistory}</h3>
              <span className="pulse-badge pulse-badge-soft">
                {t.recordCount(payments.length)}
              </span>
            </div>
            <ul className="pulse-history-list">
              {payments.slice(0, 6).map((payment, index) => (
                <li key={payment.id} className="pulse-history-row">
                  <div className="pulse-history-date">
                    <strong>
                      <time dateTime={payment.paidOn}>{billDate(payment.paidOn, locale)}</time>
                    </strong>
                    {payment.scheduledDueDate && (
                      <small>{t.scheduledFor(billShortDate(payment.scheduledDueDate, locale))}</small>
                    )}
                    {payment.evidence && (
                      <small>
                        {t.verifiedBy(
                          [
                            payment.evidence.ocr ? t.receiptCount(payment.evidence.ocr) : null,
                            payment.evidence.gmail ? t.emailCount(payment.evidence.gmail) : null,
                          ].filter(Boolean).join(t.andJoiner),
                        )}
                      </small>
                    )}
                  </div>
                  <div className="pulse-history-right">
                    <div style={{ textAlign: "right" }}>
                      <strong className="pulse-tabular" style={{ display: "block", fontSize: 15 }}>
                        {billMoney(payment.amountInMinorUnits, payment.currency, locale)}
                      </strong>
                      <span className="pulse-badge pulse-badge-paid">
                        <CheckIcon size={11} weight="bold" aria-hidden="true" />
                        {common.status.paid}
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
                          {common.actions.undo}
                        </button>
                      )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        <BillSplitCard bill={bill} disabled={busy || paying} />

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
  pendingIndicators = false,
}: {
  month: string;
  today: string;
  entries: BillOccurrence<TrackerBill>[];
  selectedDate: string;
  onSelectDate: (date: string, reveal?: boolean) => void;
  direction: "next" | "previous" | undefined;
  onNavigate: (month: string) => void;
  pendingIndicators?: boolean;
}) {
  const { locale } = useLocale();
  const t = useCatalog(scheduleCatalog).calendar;
  const sheetRef = useRef<HTMLDivElement>(null);
  const focusDay = useRef(false);
  const selected = useRef<HTMLButtonElement>(null);
  // Vehicle names make the same renewal on two cars distinguishable in a day's label.
  const { vehicles } = useVehicles(entries.some((e) => e.bill.vehicleId));
  const entryLabel = (e: BillOccurrence<TrackerBill>) => {
    const vehicle = e.bill.vehicleId ? vehicles?.find((v) => v.id === e.bill.vehicleId) : undefined;
    return vehicle ? `${e.bill.name} (${vehicle.name})` : e.bill.name;
  };
  useEffect(() => {
    if (focusDay.current) {
      selected.current?.focus();
      focusDay.current = false;
    }
  }, [selectedDate]);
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
  const earlier = agendaTotalsByCurrency(entries.filter(e => e.date < today));
  const currentMonth = month === monthStart(today);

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
            {formatMonthYear(month, locale)}
          </h2>
          <p className="pulse-section-sub pulse-tabular">
            {pendingIndicators ? (
              t.loadingScheduled
            ) : (
              <>
                <strong>{currentMonth ? t.allChargesThisMonth : t.allCharges}</strong>
                <br />{billShortDate(month, locale)} – {billShortDate(shiftCalendarDays(next, -1), locale)}
                {totals.size === 0 && t.noCharges}
                {[...totals].map(([code, amount]) => (
                  <span key={code} className="pulse-calendar-total">
                    {billMoney(amount, code, locale)}{locale === "en" ? ` ${code}` : ""}
                    {currentMonth && earlier.has(code) && (
                      <>{t.includesBeforeToday(billMoney(earlier.get(code)!, code, locale))}</>
                    )}
                  </span>
                ))}
              </>
            )}
          </p>
        </div>
        <div className="pulse-week-controls" aria-label={t.navAria} role="group">
          <button
            type="button"
            className="pulse-btn-icon"
            aria-label={t.previousMonth}
            onClick={() => onNavigate(shiftCalendarMonths(month, -1))}
          >
            <CaretLeftIcon size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="pulse-btn pulse-btn-sm pulse-btn-surface"
            onClick={() => {
              onNavigate(monthStart(today));
              onSelectDate(today, true);
            }}
          >
            {t.today}
          </button>
          <button
            type="button"
            className="pulse-btn-icon"
            aria-label={t.nextMonth}
            onClick={() => onNavigate(next)}
          >
            <CaretRightIcon size={16} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="pulse-cal-window">
        <div ref={sheetRef} className="pulse-cal-sheet" key={month} data-direction={direction}>
          <div className="pulse-cal-weekdays" aria-hidden="true">
            {t.weekdays.map((day) => (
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
                <button
                  key={date}
                  type="button"
                  ref={isSelected ? selected : undefined}
                  tabIndex={isSelected ? 0 : -1}
                  disabled={outside}
                  aria-pressed={isSelected}
                  aria-label={[billDate(date, locale), ...(items ?? []).map(entryLabel)].join(", ")}
                  className="pulse-cal-cell"
                  data-outside={outside || undefined}
                  data-today={isToday || undefined}
                  data-selected={isSelected || undefined}
                  aria-hidden={outside || undefined}
                  onClick={() => onSelectDate(date, true)}
                  onKeyDown={event => {
                    const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
                    const delta = offsets[event.key];
                    if (!delta) return;
                    event.preventDefault();
                    focusDay.current = true;
                    onSelectDate(shiftCalendarDays(date, delta));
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
                      <span className="pulse-cal-icons" aria-hidden="true">
                        {items.map((entry) => (
                          <span
                            key={entry.bill.id + (entry.trialEnds ? "-trial" : "")}
                            className="pulse-cal-chip"
                            data-tone={entryTone(entry, today)}
                          >
                            <BillLogo name={entry.bill.name} logo={entry.bill.logo} size="xs" />
                          </span>
                        ))}
                      </span>
                    )
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <details className="pulse-cal-key">
        <summary>{t.keySummary}</summary>
        <div className="pulse-cal-legend">
        <span>
          <i data-tone="today" /> {t.keyToday}
        </span>
        <span>
          <i data-tone="late" /> {t.keyOverdue}
        </span>
        <span>
          <i data-tone="trial" /> {t.keyTrial}
        </span>
        </div>
      </details>
    </section>
  );
}

function SpendingSummaryCard({
  today,
  bills,
  agenda,
  remaining,
  currency,
  presentCurrencies,
  onSelectCurrency,
}: {
  bills: readonly Bill[];
  today: string;
  agenda: readonly BillOccurrence[];
  remaining: number;
  currency: Bill["currency"];
  presentCurrencies: readonly Bill["currency"][];
  onSelectCurrency: (currency: Bill["currency"]) => void;
}) {
  const { locale } = useLocale();
  const common = useMessages();
  const t = useCatalog(scheduleCatalog).summary;
  const averages = useMemo(() => categoryAverages(bills, locale), [bills, locale]);
  const totals = useMemo(() => monthlyTotalMinorUnitsByCurrency(bills), [bills]);
  const activeTotal = totals.get(currency) ?? 0;
  const overdue = agendaTotalsByCurrency(agenda.filter(e => e.date < today)).get(currency) ?? 0;
  const upcoming = agendaTotalsByCurrency(agenda.filter(e => e.date >= today)).get(currency) ?? 0;
  const categoriesMap = averages.get(currency);
  const categoryRows = categoriesMap
    ? [...categoriesMap].sort(([, first], [, second]) => second - first)
    : [];

  return (
    <section
      className="pulse-card-dark pulse-home-summary"
      aria-labelledby="pulse-remaining-title pulse-average-title"
    >
      <div className="pulse-hero-top">
        <h2 className="pulse-hero-label">
          <span id="pulse-remaining-title">{t.remaining}</span>{presentCurrencies.length === 1 && ` · ${common.currencies[currency]}`}
        </h2>
        {presentCurrencies.length > 1 && (
          <div className="pulse-seg pulse-seg-dark" role="group" aria-label={t.summaryCurrency}>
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

      <div className="pulse-month-figures" key={currency}>
        <p className="pulse-hero-amount">{billMoney(remaining, currency, locale)}</p>
        <div className="pulse-month-average">
          <span id="pulse-average-title">{t.monthlyAverage}</span>
          <strong>{billMoney(activeTotal, currency, locale)}</strong>
        </div>
      </div>

      <dl className="pulse-cash">
        <div><dt>{t.dueNext30}
          <small>{billShortDate(today, locale)} – {billShortDate(shiftCalendarDays(today, 29), locale)}</small>
        </dt><dd>{billMoney(upcoming, currency, locale)}</dd></div>
        {overdue > 0 && <>
          <div><dt>{t.overdue}</dt><dd>{billMoney(overdue, currency, locale)}</dd></div>
          <div className="pulse-cash-total"><dt>{t.totalToSetAside}</dt><dd>{billMoney(upcoming + overdue, currency, locale)}</dd></div>
        </>}
      </dl>

      {categoryRows.length > 0 && activeTotal > 0 && (
        <details className="pulse-breakdown">
          <summary>{t.categories}</summary>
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
            {categoryRows.map(([cat, amount], index) => (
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
                <dd className="pulse-cat-leg-val">{billMoney(amount, currency, locale)}</dd>
              </div>
            ))}
          </dl>
          <p>{t.yearlyNote}</p>
          <ul>
            {bills.filter(b => b.currency === currency && b.cycle !== "one_time" && !isBillClosed(b)).map(b => (
              <li key={b.id}>
                <span>{b.name}{b.cycle === "annual" && <small>{billMoney(b.amountInMinorUnits, currency, locale)} ÷ 12</small>}</span>
                <strong>{billMoney(monthlyAverageMinorUnits(b), currency, locale)}{isEstimatedBill(b) && t.estSuffix}</strong>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function ForecastCard({
  months,
  bills,
  today,
  currency,
}: {
  months: ReturnType<typeof forecastMonths>;
  bills: readonly Bill[];
  today: string;
  currency: Bill["currency"];
}) {
  const { locale } = useLocale();
  const common = useMessages();
  const { forecast: t, summary } = useCatalog(scheduleCatalog);
  const amounts = months.map(({ totals }) => totals.get(currency) ?? 0);
  const remaining = useMemo(() => rangeEntries(bills, today, months[1].month)
    .filter(e => e.bill.currency === currency && e.amountInMinorUnits !== null), [bills, today, months, currency]);
  const ceiling = Math.max(1, ...amounts);
  const peak = useMemo(
    () => forecastPeakSummary(months, currency, (m, c) => billMoney(m, c, locale), locale),
    [months, currency, locale],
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
            {t.title}
          </h2>
          <p className="pulse-section-sub">{peak.headline}</p>
        </div>
        <span className="pulse-badge pulse-badge-soft">{common.currencies[currency]}</span>
      </div>

      <details className="pulse-breakdown">
        <summary>{summary.remaining} · {billMoney(amounts[0], currency, locale)}
          <small>{billShortDate(today, locale)} – {billShortDate(shiftCalendarDays(months[1].month, -1), locale)}</small>
        </summary>
        <p>{t.earlierNote}</p>
        <ul>{remaining.map(e => (
          <li key={e.bill.id + e.date}><span>{billShortDate(e.date, locale)} · {e.bill.name}</span>
            <strong>{billMoney(e.amountInMinorUnits!, currency, locale)}</strong></li>
        ))}</ul>
      </details>
      <ol className="pulse-forecast-bars">
        {months.map(({ month }, index) => {
          const amount = amounts[index];
          const isPeak = peak.peakIndex === index;
          const isCurrent = index === 0;
          const isActive = index === activeIndex;
          const heightPct = amount === 0 ? 12 : Math.round(18 + (amount / ceiling) * 82);
          const monthLabel = formatMonthYear(month, locale);
          const formattedAmount = billMoney(amount, currency, locale);
          const amountWithCode = locale === "en" ? `${formattedAmount} ${currency}` : formattedAmount;
          return (
            <li key={month} data-month={month} className="pulse-f-item">
              <Link
                href={`/app/calendar/?month=${month}`}
                className="pulse-f-col"
                data-peak={isPeak || undefined}
                data-current={!isPeak && isCurrent ? true : undefined}
                data-active={isActive || undefined}
                title={`${monthLabel}: ${amountWithCode}`}
                aria-label={`${monthLabel}, ${amountWithCode}${isPeak ? t.heaviestSuffix : ""}`}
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
                  {formatDate(month, locale, { month: "short" })}
                </time>
              </Link>
            </li>
          );
        })}
      </ol>

      {activeMonthData && (
        <div className="pulse-forecast-readout pulse-tabular">
          <span>
            {formatMonthYear(activeMonthData.month, locale)}:{" "}
            <strong>{billMoney(activeAmount, currency, locale)}</strong>
          </span>
          <Link
            href={`/app/calendar/?month=${activeMonthData.month}`}
            className="pulse-section-link"
            onClick={() => writeSelectedForecastMonth(activeMonthData.month)}
          >
            {t.viewMonth}
          </Link>
        </div>
      )}
    </section>
  );
}

/** The day carried by `?date=`; anything that is not a real calendar date is ignored. */
function readAddressDate(): string | null {
  if (typeof window === "undefined") return null;
  const raw = new URLSearchParams(window.location.search).get("date");
  return raw && isValidIsoDate(raw) ? raw : null;
}

function writeAddressDate(date: string | null) {
  const url = new URL(window.location.href);
  if (date) url.searchParams.set("date", date);
  else url.searchParams.delete("date");
  // Without Next's own state object, the router notices the change and the Month link follows it.
  window.history.replaceState(null, "", url);
}

/** How many seven-day steps bring this date into the strip that starts three days before today. */
function stripOffsetFor(date: string | null, today: string): number {
  if (!date) return 0;
  const days = Math.round((utc(date).getTime() - utc(today).getTime()) / 86_400_000);
  return Math.floor((days + 3) / 7);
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
  const { locale } = useLocale();
  const common = useMessages();
  const t = useCatalog(scheduleCatalog).strip;
  // Offset 0 shows three days before today, today, and three days after; each arrow moves the
  // strip by seven days. The dates follow `today`, which the page refreshes after midnight and
  // when the app comes back, so today stays in slot four.
  const [stripOffset, setStripOffset] = useState(() => stripOffsetFor(readAddressDate(), today));
  const [weekDirection, setWeekDirection] = useState<"next" | "previous" | undefined>();
  const [selectedDay, setSelectedDay] = useState<string | null>(readAddressDate);
  const addressDate = useRef(selectedDay);
  const searchParams = useSearchParams();
  const weekStripRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const prevRowTops = useRef<Map<string, number>>(new Map());
  const days = useMemo(() => scheduleStripDays(today, stripOffset), [today, stripOffset]);
  const stripStart = days[0];
  const weekEndExclusive = shiftCalendarDays(stripStart, 7);
  const rangeLabel = scheduleRangeLabel(stripStart, days[6], locale);

  const weekEntries = useMemo(
    () => rangeEntries(bills, stripStart, weekEndExclusive),
    [bills, stripStart, weekEndExclusive],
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

  // The chosen day lives in the address, so Month opens on it and Back returns to it.
  useEffect(() => {
    if (addressDate.current === selectedDay) return;
    addressDate.current = selectedDay;
    writeAddressDate(selectedDay);
  }, [selectedDay]);

  // The Schedule tab and browser history can change the address while this page stays open.
  useEffect(() => {
    const date = readAddressDate();
    if (date === addressDate.current) return;
    addressDate.current = date;
    setWeekDirection(undefined);
    setSelectedDay(date);
    setStripOffset(stripOffsetFor(date, today));
  }, [searchParams, today]);

  // M06: cancel stale week transition immediately on direction reversal
  useEffect(() => {
    const el = weekStripRef.current;
    if (!el || !weekDirection || prefersReducedMotion()) return;
    el.getAnimations().forEach((anim) => anim.cancel());
  }, [stripStart, weekDirection]);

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
  const groupFor = (date: string) =>
    date < today ? t.groupOverdue : date === today ? t.groupToday : t.groupLater;

  function selectDay(iso: string) {
    setSelectedDay((prev) => (prev === iso ? null : iso));
  }

  function pageWeek(step: 1 | -1) {
    setWeekDirection(step > 0 ? "next" : "previous");
    setStripOffset((offset) => offset + step);
    setSelectedDay((day) => day && shiftCalendarDays(day, step * 7));
  }

  function jumpToday() {
    setWeekDirection(stripOffset === 0 ? undefined : stripOffset < 0 ? "next" : "previous");
    setStripOffset(0);
    setSelectedDay(today);
  }

  return (
    <section
      className="pulse-home-schedule"
      aria-label={t.sectionAria}
    >
      <div className="pulse-section-head pulse-schedule-head" style={{ marginBottom: 0 }}>
        <div className="pulse-schedule-head-title">
          <h2 className="pulse-section-title" aria-live="polite">
            <span aria-hidden="true">{stripOffset === 0 ? t.thisWeek : rangeLabel.short}</span>
            <span className="pulse-sr-only">
              {stripOffset === 0 ? t.thisWeekSr(rangeLabel.full) : rangeLabel.full}
            </span>
          </h2>
        </div>
        <div className="pulse-week-controls">
          <div className="pulse-week-controls" role="group" aria-label={t.weekNavAria}>
            <button
              type="button"
              className="pulse-btn-icon"
              aria-label={t.previousWeek}
              onClick={() => pageWeek(-1)}
            >
              <CaretLeftIcon size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="pulse-btn pulse-btn-sm pulse-btn-surface"
              onClick={jumpToday}
            >
              {t.today}
            </button>
            <button
              type="button"
              className="pulse-btn-icon"
              aria-label={t.nextWeek}
              onClick={() => pageWeek(1)}
            >
              <CaretRightIcon size={15} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      <div className="pulse-week-window">
        <div
          ref={weekStripRef}
          key={stripStart}
          className="pulse-week-strip"
          data-direction={weekDirection}
          role="group"
          aria-label={t.weekDaysAria}
        >
          {days.map((iso) => {
            const isToday = iso === today;
            // aria-pressed keeps its meaning (today counts as chosen until the user picks a day);
            // only an explicit pick shows the selection ring. The black card is today's alone.
            const isSelected = selectedDay ? iso === selectedDay : isToday;
            const isPicked = selectedDay === iso;
            const dayItems = dotsByDay.get(iso) ?? [];
            return (
              <button
                key={iso}
                type="button"
                className="pulse-day-chip"
                aria-pressed={isSelected}
                aria-current={isToday ? "date" : undefined}
                data-today={isToday || undefined}
                data-selected={isPicked || undefined}
                aria-label={t.dayBillsAria(billDate(iso, locale), dayItems.length)}
                onClick={() => selectDay(iso)}
              >
                <span className="pulse-day-dow">
                  {formatWeekday(iso, locale, locale === "th" ? "narrow" : "short")}
                </span>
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
          <span>{t.showingDate(billDate(selectedDay, locale))}</span>
          <button
            type="button"
            className="pulse-section-link"
            onClick={() => setSelectedDay(null)}
          >
            {t.showNext30}
          </button>
        </div>
      )}

      {visibleEntries.length === 0 ? (
        <div className="pulse-card" style={{ textAlign: "center", padding: "24px 18px" }}>
          <p className="pulse-page-sub" style={{ margin: 0 }}>
            {selectedDay
              ? t.nothingOnDate(billDate(selectedDay, locale))
              : bills.some(b => !isBillClosed(b) && !getNextDueDate(b, today))
                ? t.noNext30WithUndated
                : t.quietStretch}
          </p>
        </div>
      ) : (
        <div className="pulse-stack">
          {visibleEntries.map((entry, index) => {
            const tone = entryTone(entry, today);
            const isNextUp = !selectedDay && index === firstUpcomingIdx;
            // Normal timing includes the estimate. A trial badge replaces that timing.
            const showNextTiming = isNextUp && tone !== "trial";
            const estimated = isEstimatedBill(entry.bill);
            const trialEstimate = isNextUp && tone === "trial" && estimated;
            const group = groupFor(entry.date);
            const showGroup = !selectedDay && (!index || groupFor(visibleEntries[index - 1].date) !== group);
            const statusText = humanEntryTiming(entry, today, locale);
            const rowKey = entry.bill.id + entry.date + (entry.trialEnds ? "-t" : "");
            const isJustSaved = lastSavedBillId === entry.bill.id;
            return (
              <Fragment key={rowKey}>
                {showGroup && <h3 className="pulse-now-divider">{group}</h3>}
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
                  aria-label={t.viewBillAria(entry.bill.name, billDate(entry.date, locale))}
                  aria-description={estimated ? common.cycles.estimate : undefined}
                  onFocus={event => {
                    const row = event.currentTarget;
                    if (row.matches(":focus-visible")) row.scrollIntoView({ block: "nearest", behavior: "instant" });
                  }}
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
                          {t.trialEndsShort(billShortDate(entry.date, locale))}
                        </span>
                      )}
                      {showNextTiming && (
                        <span className="pulse-badge pulse-badge-lime">{t.nextUp}</span>
                      )}
                    </div>
                    <div className="pulse-bill-meta">
                      {showNextTiming && <><strong className="pulse-next-timing">{statusText}</strong> · </>}
                      {trialEstimate ? common.cycles.estimate : <time dateTime={entry.date}>{billShortDate(entry.date, locale)}</time>}
                      <span className="pulse-agenda-category"> · {billCategory(entry.bill, locale)}</span>
                      {entry.bill.vehicleId && <VehicleLabel vehicleId={entry.bill.vehicleId} />}
                      {!isNextUp && estimated ? ` · ${common.cycles.estimate}` : ""}
                    </div>
                  </div>
                  <div className="pulse-bill-right">
                    {entry.amountInMinorUnits !== null ? (
                      <>
                        <span className="pulse-bill-price">
                          {billMoney(entry.amountInMinorUnits, entry.bill.currency, locale)}
                        </span>
                        {locale === "en" && <span className="pulse-bill-subprice">{entry.bill.currency}</span>}
                      </>
                    ) : (
                      <span className="pulse-badge pulse-badge-trial">{t.freeTrial}</span>
                    )}
                  </div>
                </button>
              </Fragment>
            );
          })}
        </div>
      )}

      {bills.length > 0 && (
        <Link
          href="/app/bills/"
          className="pulse-btn pulse-btn-surface pulse-btn-full"
        >
          {t.viewAllBills(bills.length)}
        </Link>
      )}
    </section>
  );
}

function billReminder(bill: Bill, t: (typeof scheduleCatalog)[Locale]["detail"]) {
  if (bill.remindersEnabled === false) return t.reminderPaused;
  const offset = bill.reminderOffsets?.[0] ?? 3;
  return offset === 0 ? t.reminderOnDueDate : t.reminderDaysBefore(offset);
}

export function SavedBillNotice({ bill, today, updated, onView, onEdit, accountReminders }: {
  accountReminders: boolean;
  bill: TrackerBill;
  today: string;
  updated: boolean;
  onView: OpenReceipt;
  onEdit?: (bill: TrackerBill, trigger: HTMLButtonElement) => void;
}) {
  const { locale } = useLocale();
  const { savedNotice: t, detail } = useCatalog(scheduleCatalog);
  const summary = useRef<HTMLParagraphElement>(null);
  const due = getNextDueDate(bill, today);
  const closed = isBillClosed(bill);
  const average = monthlyAverageMinorUnits(bill);
  useEffect(() => {
    summary.current?.focus({ preventScroll: true });
    summary.current?.closest(".pulse-save-result")?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [bill]);

  return (
    <div className="pulse-save-result pulse-card-lime">
      <div>
        <p ref={summary} tabIndex={-1} aria-describedby={due ? "saved-reminder" : undefined}>
          {due ? t.dueSummary(bill.name, updated, billShortDate(due, locale))
            : closed ? t.closedSummary(bill.name)
            : bill.cycle === "one_time" ? t.oneTimeSummary(bill.name)
            : t.avgSummary(bill.name, billMoney(average, bill.currency, locale), isEstimatedBill(bill))}
        </p>
        {due && (
          <small id="saved-reminder">
            {accountReminders
              ? <>{detail.reminder} · {billReminder(bill, detail)}</>
              : <Link href="/app/account/#notifications">{t.accountPaused}</Link>}
          </small>
        )}
        {!due && !closed && <small>{t.noDateHint}</small>}
      </div>
      {due ? (
        <button type="button" className="pulse-btn pulse-btn-dark" onClick={event => onView({
          bill, date: due, amountInMinorUnits: getNextDueAmountInMinorUnits(bill, today),
          trialEnds: due === bill.trialEndDate,
        }, event.currentTarget)}>{t.viewBill}</button>
      ) : !closed && onEdit && (
        <button type="button" className="pulse-btn pulse-btn-dark"
          onClick={event => onEdit(bill, event.currentTarget)}>{t.setReminderDate}</button>
      )}
    </div>
  );
}

export function BillDashboard({
  accountReminders,
  savedBill,
  updated,
  bills,
  today,
  busy,
  lastSavedBillId,
  onEditBill,
  onDeleteBill,
  onMarkPaid,
  onUndoPayment,
}: {
  accountReminders: boolean;
  savedBill: TrackerBill | null;
  updated: boolean;
  bills: readonly TrackerBill[];
  today: string;
  busy?: boolean;
  lastSavedBillId?: string | null;
  onEditBill?: (bill: TrackerBill, trigger: HTMLButtonElement) => void;
  onDeleteBill?: (bill: TrackerBill) => Promise<void> | void;
  onMarkPaid?: (bill: TrackerBill, input: MarkPaidInput) => Promise<MarkPaidOutcome | null>;
  onUndoPayment?: (bill: TrackerBill, paymentId?: string) => Promise<TrackerBill | null>;
}) {
  const { locale } = useLocale();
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
  const months = useMemo(() => forecastMonths(bills, today), [bills, today]);
  const onReceipt: OpenReceipt = (entry, trigger) => setSelectedDetail({ entry, trigger });
  const activeDetailBill = selectedDetail
    ? bills.find((item) => item.id === selectedDetail.entry.bill.id) ?? selectedDetail.entry.bill
    : null;

  return (
    <>
      {savedBill && <SavedBillNotice accountReminders={accountReminders} bill={savedBill} today={today} updated={updated}
        onView={onReceipt} onEdit={onEditBill} />}
      <div className="pulse-home-grid">
        <SpendingSummaryCard
          bills={bills}
          today={today}
          agenda={agenda}
          remaining={months[0].totals.get(activeCurrency) ?? 0}
          currency={activeCurrency}
          presentCurrencies={presentCurrencies}
          onSelectCurrency={setSelectedCurrency}
        />
        <ForecastCard months={months} bills={bills} today={today} currency={activeCurrency} />
        <MethodBreakdownCard
          bills={bills}
          today={today}
          currency={activeCurrency}
          formatAmount={(amount, cur) => billMoney(amount, cur, locale)}
        />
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
