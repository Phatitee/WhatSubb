"use client";
import Link from "next/link";
import { useMemo, useState, type CSSProperties } from "react";
import { PlusIcon } from "@phosphor-icons/react";
import type { Bill } from "../lib/bills";
import { shiftCalendarDays } from "../lib/cycles";
import { useCatalog, useLocale } from "../lib/i18n/react";
import { paymentMethodsCatalog } from "../lib/i18n/messages/payment-methods";
import { comingByMethod, forecastByMethod, type MethodAmount } from "../lib/payment-methods";
import { MethodName, PaymentMethodDialog } from "./payment-methods";
import { usePaymentMethods } from "./use-payment-methods";

const NOTHING: { total: number; rows: MethodAmount[] } = { total: 0, rows: [] };

/**
 * C-26: which card or account the coming charges leave from. The 30-day total is the same number
 * as "Due in the next 30 days", and the 12 columns are the months of the forecast.
 */
export function MethodBreakdownCard({
  bills,
  today,
  currency,
  formatAmount,
}: {
  bills: readonly Bill[];
  today: string;
  currency: Bill["currency"];
  formatAmount: (amountInMinorUnits: number, currency: Bill["currency"]) => string;
}) {
  const t = useCatalog(paymentMethodsCatalog);
  const { formatDayMonth, formatMonthYear } = useLocale();
  const { methods, available } = usePaymentMethods();
  const [range, setRange] = useState<"next30" | "next12">("next30");
  const [adding, setAdding] = useState(false);
  const known = useMemo(() => new Set((methods ?? []).map((m) => m.id)), [methods]);
  const coming = useMemo(() => comingByMethod(bills, today, known).get(currency), [bills, today, known, currency]);
  const year = useMemo(() => forecastByMethod(bills, today, known).get(currency), [bills, today, known, currency]);
  if (!available || !methods) return null;

  const split = (range === "next30" ? coming : year) ?? NOTHING;
  const colorOf = (id: string | null) => methods.find((m) => m.id === id)?.color ?? "none";
  const ceiling = Math.max(1, ...(year?.months.map((m) => m.total) ?? []));
  const segments = (rows: readonly MethodAmount[]) =>
    rows.map((row) => (
      <span
        key={row.methodId ?? "none"}
        data-color={colorOf(row.methodId)}
        style={{ flexGrow: row.amountInMinorUnits / 100 } as CSSProperties}
      />
    ));

  return (
    <section className="pulse-card pulse-home-methods" aria-labelledby="pulse-methods-title">
      <div className="pulse-section-head">
        <h2 id="pulse-methods-title" className="pulse-section-title">{t.breakdownTitle}</h2>
        <div className="pulse-seg" role="group" aria-label={t.rangeLabel}>
          {(["next30", "next12"] as const).map((key) => (
            <button key={key} type="button" className="pulse-seg-btn" aria-pressed={range === key} onClick={() => setRange(key)}>
              {t[key]}
            </button>
          ))}
        </div>
      </div>

      <p className="pulse-methods-total pulse-tabular" aria-live="polite">
        {split.total > 0 ? formatAmount(split.total, currency) : range === "next30" ? t.nothingDue : t.nothingYear}
      </p>

      {/* The rows below say the same in text. */}
      <div className="pulse-methods-viz" aria-hidden="true">
        {range === "next30" ? (
          <div key={`30-${currency}`} className="pulse-methods-strip">{segments(split.rows)}</div>
        ) : (
          <div key={`12-${currency}`} className="pulse-methods-columns">
            {(year?.months ?? []).map((month, index) => (
              <span key={month.month} className="pulse-methods-slot">
                <span
                  className="pulse-methods-column"
                  style={{ height: `${(month.total / ceiling) * 100}%`, animationDelay: `${index * 18}ms` }}
                >
                  {segments(month.rows)}
                </span>
              </span>
            ))}
          </div>
        )}
        <p className="pulse-methods-axis">
          <span>{range === "next30" ? formatDayMonth(today) : formatMonthYear(today, "short")}</span>
          <span>
            {range === "next30"
              ? formatDayMonth(shiftCalendarDays(today, 29))
              : formatMonthYear(year?.months[11]?.month ?? today, "short")}
          </span>
        </p>
      </div>

      {split.rows.length > 0 && (
        <ul className="pulse-methods-rows">
          {split.rows.map((row) => (
            <li key={row.methodId ?? "none"}>
              <MethodName method={methods.find((m) => m.id === row.methodId) ?? null} />
              <strong className="pulse-tabular">{formatAmount(row.amountInMinorUnits, currency)}</strong>
            </li>
          ))}
        </ul>
      )}

      <div className="pulse-methods-foot">
        {methods.length === 0 ? (
          <>
            <p className="pulse-field-hint">{t.emptyHint}</p>
            <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={() => setAdding(true)}>
              <PlusIcon size={14} weight="bold" aria-hidden="true" />
              {t.add}
            </button>
          </>
        ) : (
          <>
            <p className="pulse-field-hint">{split.rows.some((r) => r.methodId === null) ? t.breakdownHint : ""}</p>
            <Link href="/app/account/#payment-methods" className="pulse-section-link">{t.manage}</Link>
          </>
        )}
      </div>
      {adding && <PaymentMethodDialog method={null} onClose={() => setAdding(false)} onSaved={() => {}} />}
    </section>
  );
}
