"use client";
import { useEffect, useState } from "react";
import { ArrowClockwiseIcon } from "@phosphor-icons/react";
import { scheduleCatalog } from "../lib/i18n/messages/schedule";
import { useCatalog } from "../lib/i18n/react";

export function useDelayedVisible(active: boolean, delayMs = 250): boolean {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!active) {
      setVisible(false);
      return;
    }
    if (delayMs <= 0) {
      setVisible(true);
      return;
    }
    const timer = window.setTimeout(() => setVisible(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [active, delayMs]);

  return active && visible;
}

export function useSlowWait(active: boolean, delayMs = 5000): boolean {
  return useDelayedVisible(active, delayMs);
}

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function ActionLabel({
  idle,
  busy,
  isBusy,
}: {
  idle: string;
  busy: string;
  isBusy: boolean;
}) {
  return (
    <span className="pulse-action-label" data-busy={isBusy || undefined}>
      <span className="pulse-action-label-text" aria-hidden={isBusy || undefined}>
        {idle}
      </span>
      <span className="pulse-action-label-busy" aria-hidden={!isBusy || undefined}>
        {busy}
      </span>
    </span>
  );
}

export function InlineRetryCard({
  message,
  onRetry,
  retrying = false,
  retryLabel,
}: {
  message: string;
  onRetry: () => void;
  retrying?: boolean;
  retryLabel?: string;
}) {
  const t = useCatalog(scheduleCatalog).loading;
  return (
    <div role="alert" className="pulse-error-card">
      <p className="pulse-error-card-msg">{message}</p>
      <button
        type="button"
        className="pulse-btn pulse-btn-sm pulse-btn-surface"
        disabled={retrying}
        onClick={onRetry}
      >
        <ArrowClockwiseIcon size={15} weight="bold" aria-hidden="true" />
        <ActionLabel idle={retryLabel ?? t.retry} busy={t.retrying} isBusy={retrying} />
      </button>
    </div>
  );
}

export function ScheduleSkeleton({ slowWait = false }: { slowWait?: boolean }) {
  const t = useCatalog(scheduleCatalog).loading;
  return (
    <div className="pulse-home-grid pulse-skeleton-region" data-testid="schedule-skeleton">
      <div className="pulse-card-dark pulse-home-summary" aria-hidden="true">
        <div className="pulse-skel-row-between">
          <span className="pulse-skel pulse-skel-dark" style={{ width: "42%", height: 14 }} />
          <span className="pulse-skel pulse-skel-dark" style={{ width: 76, height: 28, borderRadius: 999 }} />
        </div>
        <div className="pulse-skel pulse-skel-dark" style={{ width: "54%", height: 38, marginTop: 14 }} />
        <div className="pulse-skel pulse-skel-dark" style={{ width: "68%", height: 14, marginTop: 12 }} />
        <div className="pulse-skel pulse-skel-dark" style={{ width: "100%", height: 10, marginTop: 18, borderRadius: 999 }} />
      </div>

      <div className="pulse-home-schedule" aria-hidden="true">
        <div className="pulse-skel-row-between">
          <span className="pulse-skel" style={{ width: 150, height: 18 }} />
          <span className="pulse-skel" style={{ width: 120, height: 32, borderRadius: 999 }} />
        </div>
        <div className="pulse-week-strip">
          {Array.from({ length: 7 }, (_, i) => (
            <div key={i} className="pulse-day-chip pulse-skel-chip">
              <span className="pulse-skel" style={{ width: 22, height: 10 }} />
              <span className="pulse-skel" style={{ width: 20, height: 16 }} />
              <span className="pulse-skel" style={{ width: 12, height: 6 }} />
            </div>
          ))}
        </div>
        <div className="pulse-stack">
          {Array.from({ length: 3 }, (_, i) => (
            <div key={i} className="pulse-bill-card pulse-skel-row-card">
              <span className="pulse-skel" style={{ width: 44, height: 44, borderRadius: 14, flexShrink: 0 }} />
              <div className="pulse-skel-col" style={{ flex: 1 }}>
                <span className="pulse-skel" style={{ width: i === 1 ? "46%" : "60%", height: 15 }} />
                <span className="pulse-skel" style={{ width: "38%", height: 12 }} />
              </div>
              <div className="pulse-skel-col" style={{ alignItems: "flex-end" }}>
                <span className="pulse-skel" style={{ width: 64, height: 16 }} />
                <span className="pulse-skel" style={{ width: 32, height: 11 }} />
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="pulse-card pulse-home-forecast" aria-hidden="true">
        <div className="pulse-skel-row-between">
          <div className="pulse-skel-col" style={{ flex: 1 }}>
            <span className="pulse-skel" style={{ width: 140, height: 16 }} />
            <span className="pulse-skel" style={{ width: 200, height: 12 }} />
          </div>
          <span className="pulse-skel" style={{ width: 42, height: 22, borderRadius: 999 }} />
        </div>
        <div className="pulse-skel-bars">
          {[32, 48, 28, 36, 44, 30, 56, 34, 40, 28, 42, 72].map((h, i) => (
            <div key={i} className="pulse-skel-bar-col">
              <span className="pulse-skel" style={{ width: "100%", maxWidth: 24, height: `${h}%`, borderRadius: 8 }} />
              <span className="pulse-skel" style={{ width: 18, height: 10 }} />
            </div>
          ))}
        </div>
      </div>

      {slowWait && (
        <p className="pulse-slow-note pulse-form-span-2" role="status">
          {t.scheduleSlow}
        </p>
      )}
    </div>
  );
}

export function BillsListSkeleton({
  rows = 5,
  slowWait = false,
}: {
  rows?: number;
  slowWait?: boolean;
}) {
  const t = useCatalog(scheduleCatalog).loading;
  return (
    <div className="pulse-bills-list pulse-skeleton-region" data-testid="bills-skeleton">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="pulse-bill-card pulse-skel-row-card" aria-hidden="true">
          <span className="pulse-skel" style={{ width: 44, height: 44, borderRadius: 14, flexShrink: 0 }} />
          <div className="pulse-skel-col" style={{ flex: 1 }}>
            <span className="pulse-skel" style={{ width: i % 2 === 0 ? "48%" : "36%", height: 15 }} />
            <span className="pulse-skel" style={{ width: "58%", height: 12 }} />
          </div>
          <div className="pulse-skel-col" style={{ alignItems: "flex-end" }}>
            <span className="pulse-skel" style={{ width: 72, height: 16 }} />
            <span className="pulse-skel" style={{ width: 44, height: 11 }} />
          </div>
        </div>
      ))}
      {slowWait && (
        <p className="pulse-slow-note" role="status">
          {t.billsSlow}
        </p>
      )}
    </div>
  );
}

export function CalendarDaySkeleton({ slowWait = false }: { slowWait?: boolean }) {
  const t = useCatalog(scheduleCatalog).loading;
  return (
    <div className="pulse-stack pulse-skeleton-region" data-testid="calendar-day-skeleton">
      {Array.from({ length: 2 }, (_, i) => (
        <div key={i} className="pulse-bill-card pulse-skel-row-card" aria-hidden="true">
          <span className="pulse-skel" style={{ width: 40, height: 40, borderRadius: 12, flexShrink: 0 }} />
          <div className="pulse-skel-col" style={{ flex: 1 }}>
            <span className="pulse-skel" style={{ width: i === 0 ? "58%" : "44%", height: 14 }} />
            <span className="pulse-skel" style={{ width: "42%", height: 11 }} />
          </div>
          <span className="pulse-skel" style={{ width: 58, height: 15 }} />
        </div>
      ))}
      {slowWait && (
        <p className="pulse-slow-note" role="status">
          {t.calendarSlow}
        </p>
      )}
    </div>
  );
}

export function SectionRowsSkeleton({
  rows = 2,
  testId,
  slowWait = false,
  slowLabel,
}: {
  rows?: number;
  testId?: string;
  slowWait?: boolean;
  slowLabel?: string;
}) {
  const t = useCatalog(scheduleCatalog).loading;
  return (
    <div className="pulse-stack pulse-skeleton-region" data-testid={testId}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="pulse-attach-row pulse-skel-row-card" aria-hidden="true">
          <div className="pulse-attach-info">
            <span className="pulse-skel" style={{ width: 34, height: 34, borderRadius: 10, flexShrink: 0 }} />
            <div className="pulse-skel-col" style={{ flex: 1 }}>
              <span className="pulse-skel" style={{ width: i === 0 ? "56%" : "44%", height: 14 }} />
              <span className="pulse-skel" style={{ width: "38%", height: 11 }} />
            </div>
          </div>
          <span className="pulse-skel" style={{ width: 72, height: 32, borderRadius: 999 }} />
        </div>
      ))}
      {slowWait && (
        <p className="pulse-slow-note" role="status">
          {slowLabel ?? t.sectionSlow}
        </p>
      )}
    </div>
  );
}
