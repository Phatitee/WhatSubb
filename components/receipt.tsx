"use client";
import { useEffect, useState } from "react";
import {
  ArrowCounterClockwiseIcon,
  PlusIcon,
} from "@phosphor-icons/react";
import { examples, money } from "../lib/bills";
import { shiftCalendarDays } from "../lib/cycles";
import { landingCatalog } from "../lib/i18n/messages/landing";
import { useCatalog, useLocale, useMessages } from "../lib/i18n/react";
import { localToday } from "./use-bill-mutations";

const BAR_COLORS = ["#C6FF3D", "#5EEAD4", "#94A3B8"] as const;

export function Receipt() {
  const { locale, formatDayMonth, formatWeekday, formatMajorMoney } = useLocale();
  const t = useCatalog(landingCatalog).demo;
  const common = useMessages();
  const [added, setAdded] = useState(false);
  const [today, setToday] = useState("");
  useEffect(() => {
    const sync = () => setToday(localToday());
    sync();
    const timer = window.setInterval(sync, 60_000);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);

  const formatAmount = (amount: number) =>
    locale === "th" ? formatMajorMoney(amount, "THB") : money(amount, "THB");

  const visibleItems = examples.slice(0, added ? 3 : 2).map((item, index) => {
    if (!today) return { ...item, due: null };
    const iso = shiftCalendarDays(today, 1 + index * 2);
    const relative = index === 0 ? t.tomorrow : formatWeekday(iso, "short");
    return {
      ...item,
      due: { iso, relative, label: formatDayMonth(iso, "short") },
    };
  });
  const total = visibleItems.reduce((sum, item) => sum + item.amount, 0);

  return (
    <div
      id="demo"
      tabIndex={-1}
      className="pulse-preview-stage"
      aria-label={t.ariaLabel}
    >
      <div className="pulse-card-dark pulse-preview-summary">
        <div className="pulse-hero-top">
          <p className="pulse-hero-label">{t.monthlyAvgLabel}</p>
          <span className="pulse-preview-pill">{t.examplePill}</span>
        </div>
        <p className="pulse-hero-amount" aria-live="polite">
          {formatAmount(total)}
          <span className="pulse-hero-unit">{common.cycles.perMonth}</span>
        </p>
        <div className="pulse-hero-subrow">
          <span>
            {t.activeBills} <strong>{visibleItems.length}</strong>
          </span>
          <span>
            {t.nextUp}{" "}
            <strong>
              {visibleItems[0].name}
              {visibleItems[0].due && ` · ${visibleItems[0].due.label}`}
            </strong>
          </span>
        </div>
        <div className="pulse-cat-bar" aria-hidden="true">
          {examples.slice(0, 3).map((item, index) => {
            const isVisible = index < visibleItems.length;
            const pct = isVisible
              ? Math.max(12, Math.round((item.amount / total) * 100))
              : 0;
            return (
              <span
                key={item.slug}
                className="pulse-cat-bar-seg"
                style={{
                  width: `${pct}%`,
                  minWidth: isVisible ? 6 : 0,
                  opacity: isVisible ? 1 : 0,
                  backgroundColor: BAR_COLORS[index % BAR_COLORS.length],
                }}
              />
            );
          })}
        </div>
        <div className="pulse-demo-action">
          <button
            type="button"
            className="pulse-btn pulse-btn-accent pulse-preview-action"
            onClick={() => setAdded((prev) => !prev)}
          >
            {added ? (
              <ArrowCounterClockwiseIcon size={17} aria-hidden="true" />
            ) : (
              <PlusIcon size={17} aria-hidden="true" />
            )}
            {added ? t.removeYoutube : t.addYoutube}
          </button>
          <strong className={added ? "pulse-preview-delta pulse-tabular" : undefined}>
            {added && "+" + formatAmount(examples[2].amount)}
          </strong>
        </div>
      </div>

      <div className="pulse-card pulse-preview-list-card">
        <div className="pulse-section-head">
          <p className="pulse-section-title">{t.upcomingSchedule}</p>
          <span className="pulse-badge pulse-badge-soft">{common.currencies.THB}</span>
        </div>

        <div className="pulse-stack pulse-preview-rows">
          {visibleItems.map((item, index) => (
            <div
              key={item.slug}
              className={`pulse-bill-card pulse-preview-row${index === 2 ? " pulse-preview-row-enter" : ""}`}
              data-next={index === 0 || undefined}
            >
              <span className="pulse-logo" aria-hidden="true">
                <img
                  src={`/brands/${item.slug}.svg`}
                  alt=""
                  width={22}
                  height={22}
                />
              </span>
              <div className="pulse-bill-mid">
                <div className="pulse-bill-name-row">
                  <span className="pulse-bill-name">{item.name}</span>
                </div>
                <div className="pulse-bill-meta">{item.plan}</div>
              </div>
              <div className="pulse-bill-right">
                <span className="pulse-bill-price">
                  {formatAmount(item.amount)}
                </span>
                {item.due && (
                  <time dateTime={item.due.iso}>
                    {item.due.relative} · {item.due.label}
                  </time>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
