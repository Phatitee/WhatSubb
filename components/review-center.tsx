"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ArrowLeftIcon,
  ArrowSquareOutIcon,
  BellIcon,
  CheckIcon,
  EnvelopeSimpleIcon,
  LinkIcon,
  PencilSimpleIcon,
  ReceiptIcon,
  WarningCircleIcon,
  XIcon,
} from "@phosphor-icons/react";
import {
  DISCOVERY_CYCLES,
  validateConfirmationFields,
  type ConfirmationErrors,
  type DiscoveryCycle,
  type DismissReason,
} from "../lib/discovery";
import { documentContentUrl } from "../lib/receipts-api";
import {
  announceReviewChange,
  gmailMessageUrl,
  REVIEW_CHANGED_EVENT,
  reviewApi,
  ReviewApiError,
  type NotificationItem,
  type PossibleDuplicate,
  type ReviewCandidate,
  type ReviewSummary,
} from "../lib/review-api";
import { api, type ApiSubscriptionRow } from "../lib/tracker-api";
import { useCatalog, useLocale, useMessages } from "../lib/i18n/react";
import { billsCatalog } from "../lib/i18n/messages/bills";
import { receiptsCatalog } from "../lib/i18n/messages/receipts";
import { BillLogo, billDate, billMoney } from "./bill-dashboard";
import { ActionLabel } from "./loading-ui";
import { reloadVehicles, useVehicles } from "./use-vehicles";
import { VEHICLE_RENEWAL_TYPES, type VehicleRenewalType } from "../lib/vehicles";

type VehicleChoice = { relatedTo: "none" | "vehicle"; vehicleId: string; renewalType: VehicleRenewalType | "" };

/**
 * Optional vehicle for a reviewed item (C-10). Nothing is linked unless the user picks it here;
 * the merchant name or a plate on the receipt never chooses a vehicle.
 */
function ReviewVehiclePicker({
  idBase,
  value,
  onChange,
  error,
}: {
  idBase: string;
  value: VehicleChoice;
  onChange: (value: VehicleChoice) => void;
  error?: string;
}) {
  const t = useCatalog(receiptsCatalog).review;
  const vt = useCatalog(billsCatalog).vehicles;
  const common = useMessages();
  const { vehicles, loading, error: loadError, refresh } = useVehicles(value.relatedTo === "vehicle");
  const active = (vehicles ?? []).filter((v) => v.archivedAt === null);
  return (
    <section className="pulse-card pulse-review-vehicle" aria-label={t.relatedToAria}>
      <div className="pulse-review-row-2">
        <label className="pulse-field" htmlFor={`${idBase}-related`}>
          <span id={`${idBase}-related-label`}>{t.relatedToLabel}</span>
          <select
            id={`${idBase}-related`}
            aria-labelledby={`${idBase}-related-label`}
            className="pulse-input"
            value={value.relatedTo}
            onChange={(e) =>
              onChange(
                e.target.value === "vehicle"
                  ? { ...value, relatedTo: "vehicle" }
                  : { relatedTo: "none", vehicleId: "", renewalType: "" },
              )
            }
          >
            <option value="none">{t.none}</option>
            <option value="vehicle">{t.vehicle}</option>
          </select>
        </label>
        {value.relatedTo === "vehicle" && (
          <label className="pulse-field" htmlFor={`${idBase}-vehicle`}>
            <span id={`${idBase}-vehicle-label`}>{t.vehicle}</span>
            <select
              id={`${idBase}-vehicle`}
              aria-labelledby={`${idBase}-vehicle-label`}
              className="pulse-input"
              value={value.vehicleId}
              disabled={loading}
              aria-invalid={Boolean(error) || undefined}
              onChange={(e) => onChange({ ...value, vehicleId: e.target.value })}
            >
              <option value="">{loading ? vt.loading : active.length ? vt.chooseVehicle : t.noVehiclesYet}</option>
              {active.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {value.relatedTo === "vehicle" && (
        <label className="pulse-field" htmlFor={`${idBase}-renewal-type`}>
          <span id={`${idBase}-renewal-type-label`}>{vt.renewalTypeLegend}</span>
          <select
            id={`${idBase}-renewal-type`}
            aria-labelledby={`${idBase}-renewal-type-label`}
            className="pulse-input"
            value={value.renewalType}
            onChange={(e) => onChange({ ...value, renewalType: e.target.value as VehicleRenewalType | "" })}
          >
            <option value="">{t.chooseType}</option>
            {VEHICLE_RENEWAL_TYPES.map((type) => (
              <option key={type} value={type}>
                {vt.renewalLabels[type]}
              </option>
            ))}
          </select>
        </label>
      )}
      {value.relatedTo === "vehicle" && !loading && !loadError && active.length === 0 && (
        <p className="pulse-section-sub">{t.addVehicleFirstHint}</p>
      )}
      {loadError && value.relatedTo === "vehicle" && (
        <p className="pulse-field-error" role="alert">
          {vt.loadError}{" "}
          <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={() => void refresh()}>
            {common.actions.retry}
          </button>
        </p>
      )}
      {error && (
        <p className="pulse-field-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

export const CYCLE_LABELS: Record<DiscoveryCycle, string> = {
  monthly: "Monthly",
  annual: "Yearly",
  weekly: "Weekly",
  every_n_months: "Every few months",
  every_n_years: "Every few years",
};

type CenterTab = "pending" | "notifications";

interface ReviewContextValue {
  summary: ReviewSummary | null;
  refresh: () => Promise<void>;
  open: (options?: { tab?: CenterTab; candidateId?: string }) => void;
}

const ReviewContext = createContext<ReviewContextValue | null>(null);

export function useReview() {
  return useContext(ReviewContext);
}

/**
 * Holds the pending count and unread notifications for the signed-in owner, and renders the
 * Notification Center. Every review decision announces a change, so the badge, the banner
 * and the totals refresh together.
 */
export function ReviewProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [summary, setSummary] = useState<ReviewSummary | null>(null);
  const [center, setCenter] = useState<{ tab: CenterTab; candidateId?: string } | null>(null);
  const seq = useRef(0);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    const id = ++seq.current;
    try {
      const next = await reviewApi.summary();
      if (id === seq.current) setSummary(next);
    } catch {
      // Keep the last known counts; the bell still opens and shows its own error.
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled) {
      setSummary(null);
      return;
    }
    void refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const onChange = () => void refresh();
    const timer = window.setInterval(onVisible, 60_000);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(REVIEW_CHANGED_EVENT, onChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(REVIEW_CHANGED_EVENT, onChange);
    };
  }, [enabled, refresh]);

  const open = useCallback(
    (options: { tab?: CenterTab; candidateId?: string } = {}) => {
      const pending = summary?.pendingCount ?? 0;
      setCenter({ tab: options.tab ?? (pending > 0 ? "pending" : "notifications"), candidateId: options.candidateId });
    },
    [summary],
  );

  const value = useMemo(() => ({ summary, refresh, open }), [summary, refresh, open]);
  return (
    <ReviewContext.Provider value={value}>
      {children}
      {center && enabled && (
        <NotificationCenter
          initialTab={center.tab}
          initialCandidateId={center.candidateId}
          summary={summary}
          onClose={() => setCenter(null)}
        />
      )}
    </ReviewContext.Provider>
  );
}

export function NotificationBell() {
  const review = useReview();
  const t = useCatalog(receiptsCatalog).review;
  if (!review) return null;
  const pending = review.summary?.pendingCount ?? 0;
  const unread = review.summary?.unreadNotifications ?? 0;
  const parts = [
    pending > 0 ? t.bellPending(pending) : null,
    unread > 0 ? t.bellUnread(unread) : null,
  ].filter(Boolean);
  return (
    <button
      type="button"
      className="pulse-bell"
      aria-label={t.bellAria(parts.join(", "))}
      aria-haspopup="dialog"
      onClick={() => review.open()}
    >
      <BellIcon size={20} aria-hidden="true" />
      {pending > 0 && (
        <span className="pulse-bell-count" data-testid="pending-badge" aria-hidden="true">
          {pending > 99 ? "99+" : pending}
        </span>
      )}
      {unread > 0 && <span className="pulse-bell-dot" data-testid="unread-dot" aria-hidden="true" />}
    </button>
  );
}

/** Dashboard banner. Hidden when nothing waits for review. */
export function ReviewBanner() {
  const review = useReview();
  const { locale } = useLocale();
  const t = useCatalog(receiptsCatalog).review;
  const common = useMessages();
  const pending = review?.summary?.pendingCount ?? 0;
  if (!review || pending === 0) return null;
  const estimates = review.summary?.unconfirmedMonthlyEstimates ?? [];
  const formattedEstimate = estimates
    .map((e) => `${billMoney(e.amountInMinorUnits, e.currency, locale)}${common.cycles.perMonth}`)
    .join(t.bannerAnd);
  return (
    <section className="pulse-review-banner" aria-labelledby="review-banner-title" role="region">
      <div>
        <h2 id="review-banner-title">
          {t.bannerTitle(pending)}
        </h2>
        <p>
          {t.bannerBody}
          {estimates.length > 0 && t.bannerEstimate(formattedEstimate)}
        </p>
      </div>
      <button type="button" className="pulse-btn pulse-btn-dark" onClick={() => review.open({ tab: "pending" })}>
        {t.reviewNow}
      </button>
    </section>
  );
}

function NotificationCenter({
  initialTab,
  initialCandidateId,
  summary,
  onClose,
}: {
  initialTab: CenterTab;
  initialCandidateId?: string;
  summary: ReviewSummary | null;
  onClose: () => void;
}) {
  const t = useCatalog(receiptsCatalog).review;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<CenterTab>(initialTab);
  const [selected, setSelected] = useState<string | null>(initialCandidateId ?? null);
  const [outcome, setOutcome] = useState("");
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const pending = summary?.pendingCount ?? 0;
  const tabs: { key: CenterTab; label: string }[] = [
    { key: "pending", label: t.tabPending(pending) },
    { key: "notifications", label: t.tabNotifications },
  ];

  function onTabKey(event: React.KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const next = tab === "pending" ? "notifications" : "pending";
    setTab(next);
    document.getElementById(`${titleId}-tab-${next}`)?.focus();
  }

  return (
    <dialog
      ref={dialogRef}
      className="pulse-dialog pulse-center"
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) dialogRef.current?.close();
      }}
    >
      <div className="pulse-dialog-sheet pulse-center-sheet">
        <div className="pulse-dialog-bar">
          <h2 id={titleId} className="pulse-center-title">{t.centerTitle}</h2>
          <button type="button" className="pulse-btn-icon" aria-label={t.closeNotificationsAria} onClick={() => dialogRef.current?.close()}>
            <XIcon size={17} aria-hidden="true" />
          </button>
        </div>
        <div role="tablist" aria-label={t.centerTitle} className="pulse-center-tabs">
          {tabs.map((item) => (
            <button
              key={item.key}
              id={`${titleId}-tab-${item.key}`}
              type="button"
              role="tab"
              aria-selected={tab === item.key}
              aria-controls={`${titleId}-panel-${item.key}`}
              tabIndex={tab === item.key ? 0 : -1}
              className="pulse-center-tab"
              onKeyDown={onTabKey}
              onClick={() => {
                setTab(item.key);
                setSelected(null);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
        <p role="status" className={outcome ? "pulse-banner pulse-banner-notice" : "sr"}>{outcome}</p>
        <div id={`${titleId}-panel-${tab}`} role="tabpanel" aria-labelledby={`${titleId}-tab-${tab}`} className="pulse-center-panel">
          {tab === "pending" ? (
            selected ? (
              <CandidateReview
                candidateId={selected}
                onBack={() => setSelected(null)}
                onDone={(message) => {
                  setOutcome(message);
                  setSelected(null);
                }}
              />
            ) : (
              <PendingList onOpen={(id) => { setOutcome(""); setSelected(id); }} />
            )
          ) : (
            <NotificationList />
          )}
        </div>
      </div>
    </dialog>
  );
}

type ReviewMessages = (typeof receiptsCatalog)["en"]["review"];

function sourceSummary(candidate: Pick<ReviewCandidate, "sources">, t: ReviewMessages): string {
  const parts: string[] = [];
  if (candidate.sources.ocr) parts.push(t.receiptCount(candidate.sources.ocr));
  if (candidate.sources.gmail) parts.push(t.emailCount(candidate.sources.gmail));
  return parts.join(" · ") || t.noEvidence;
}

function cycleLabel(cycle: DiscoveryCycle | null, interval: number | null, t: ReviewMessages): string {
  if (!cycle) return t.cycles.unknown;
  if (cycle === "every_n_months") return t.cycles.everyMonths(String(interval ?? "?"));
  if (cycle === "every_n_years") return t.cycles.everyYears(String(interval ?? "?"));
  return t.cycles[cycle];
}

// Matches the maximum batch accepted by the review API.
const MAX_BULK = 50;

function PendingList({ onOpen }: { onOpen: (id: string) => void }) {
  const { locale } = useLocale();
  const t = useCatalog(receiptsCatalog).review;
  const common = useMessages();
  const [items, setItems] = useState<ReviewCandidate[] | null>(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState("");
  const review = useReview();
  const result = useRef<HTMLParagraphElement>(null);
  const reviewSelection = useRef<HTMLButtonElement>(null);
  const summaryHeading = useRef<HTMLHeadingElement>(null);
  const load = useCallback(async () => {
    setError("");
    try {
      const next = await reviewApi.list("pending");
      setItems(next);
      // Keep a selection only while the card is still ready to confirm together.
      setSelected((prev) => new Set(next.filter((c) => prev.has(c.id) && !c.bulkBlockers.length).map((c) => c.id)));
    } catch {
      setError(t.loadPendingError);
    }
  }, [t.loadPendingError]);
  useEffect(() => {
    void load();
    const onChange = () => void load();
    window.addEventListener(REVIEW_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(REVIEW_CHANGED_EVENT, onChange);
  }, [load]);
  useEffect(() => {
    if (summaryOpen) summaryHeading.current?.focus();
    else if (outcome) result.current?.focus();
  }, [summaryOpen, outcome]);

  function toggle(id: string, checked: boolean) {
    setOutcome("");
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  const chosen = (items ?? []).filter((c) => selected.has(c.id));

  async function confirmSelected() {
    setBusy(true);
    try {
      const { results } = await reviewApi.bulkConfirm(chosen.map((c) => ({ id: c.id, version: c.version })));
      const names = new Map(chosen.map((c) => [c.id, c.serviceName ?? t.unknownService]));
      const approved = results.filter((r) => r.outcome === "approved").length;
      const resolved = results.filter((r) => r.outcome === "already_resolved").length;
      const skipMap = t.bulkSkipReasons as Record<string, string>;
      const skipped = results.flatMap((r) => (r.outcome === "skipped" ? [`${names.get(r.id)} (${skipMap[r.reason] ?? t.bulkNeedsLook})`] : []));
      const parts = [t.bulkConfirmed(approved)];
      if (resolved) parts.push(t.bulkAlreadyResolved(resolved));
      if (skipped.length) parts.push(t.bulkStillPending(skipped.join("; ")));
      setOutcome(parts.join(" "));
      setSelected(new Set());
      setSummaryOpen(false);
      announceReviewChange({ billsChanged: approved > 0 });
      await review?.refresh();
      await load();
    } catch {
      setOutcome(t.bulkFailed);
    } finally {
      setBusy(false);
    }
  }

  if (error) {
    return (
      <div className="pulse-center-empty" role="alert">
        <p>{error}</p>
        <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => void load()}>{common.actions.retry}</button>
      </div>
    );
  }
  if (!items) return <p className="pulse-center-empty" role="status">{t.loadingPending}</p>;

  if (summaryOpen && chosen.length) {
    return (
      <section className="pulse-bulk-summary" aria-labelledby="bulk-summary-heading">
        <h3 id="bulk-summary-heading" ref={summaryHeading} tabIndex={-1}>
          {t.bulkConfirmTitle(chosen.length)}
        </h3>
        <p className="pulse-review-note">{t.bulkConfirmNote}</p>
        <ul className="pulse-bulk-list">
          {chosen.map((c) => (
            <li key={c.id}>
              <strong>{c.serviceName}</strong>
              <span>
                {c.amountInMinorUnits !== null && c.currency ? billMoney(c.amountInMinorUnits, c.currency, locale) : ""}
                {" · "}{cycleLabel(c.cycle, c.cycleInterval, t)}
                {c.billingAccount ? ` · ${c.billingAccount}` : ""}
              </span>
              <span>
                {t.renewsPrefix}{c.renewalDate ? billDate(c.renewalDate, locale) : t.unknownDate}
                {c.renewalDateSource === "estimated" && <span className="pulse-badge pulse-badge-soft">{t.estimateBadge}</span>}
              </span>
            </li>
          ))}
        </ul>
        <div className="pulse-review-actions">
          <button type="button" className="pulse-btn pulse-btn-accent" disabled={busy} onClick={() => void confirmSelected()}>
            <ActionLabel
              idle={t.confirmBtn(chosen.length)}
              busy={t.confirming}
              isBusy={busy}
            />
          </button>
          <button type="button" className="pulse-btn pulse-btn-surface" disabled={busy} onClick={() => {
            setSummaryOpen(false);
            requestAnimationFrame(() => reviewSelection.current?.focus());
          }}>{common.actions.back}</button>
        </div>
        {outcome && <p className="pulse-review-note" role="alert">{outcome}</p>}
      </section>
    );
  }

  const ready = items.filter(c => !c.bulkBlockers.length);
  const readyCount = ready.length;
  return (
    <>
      <p ref={result} tabIndex={-1} className="pulse-center-status" role="status">{outcome}</p>
      {!items.length ? (
        <div className="pulse-center-empty">
          <p><strong>{t.nothingToReviewTitle}</strong></p>
          <p>{t.nothingToReviewBody}</p>
        </div>
      ) : (
        <>
          {readyCount > 1 && (
            <div className="pulse-bulk-bar">
              <span>{t.bulkTickHint}</span>
              <button
                type="button"
                className="pulse-btn pulse-btn-surface"
                onClick={() => {
                  setOutcome("");
                  setSelected(new Set(chosen.length ? [] : ready.slice(0, MAX_BULK).map(c => c.id)));
                }}
              >
                {chosen.length ? t.clearSelection : readyCount > MAX_BULK ? t.selectFirst(MAX_BULK) : t.selectReady(readyCount)}
              </button>
              <button
                ref={reviewSelection}
                type="button"
                className="pulse-btn pulse-btn-dark"
                disabled={!chosen.length}
                onClick={() => setSummaryOpen(true)}
              >
                {t.confirmSelected(chosen.length)}
              </button>
            </div>
          )}
          <ul className="pulse-review-list" aria-label={t.pendingListAria}>
            {items.map((item) => (
              <li key={item.id} className={readyCount > 1 ? "pulse-review-row" : undefined}>
                {readyCount > 1 && (
                  <span className="pulse-review-select">
                    {!item.bulkBlockers.length && (
                      <input
                        type="checkbox"
                        checked={selected.has(item.id)}
                        disabled={selected.size >= MAX_BULK && !selected.has(item.id)}
                        onChange={(event) => toggle(item.id, event.target.checked)}
                        aria-label={t.selectForBulkAria(item.serviceName ?? t.thisSubscription)}
                      />
                    )}
                  </span>
                )}
                <button type="button" className="pulse-review-card" onClick={() => onOpen(item.id)}>
                  <BillLogo name={item.serviceName ?? item.initials} size="md" />
                  <span className="pulse-review-card-body">
                    <span className="pulse-review-card-title">
                      {item.serviceName ?? t.unknownService}
                      {item.kind === "price_change" && <span className="pulse-badge pulse-badge-warn">{t.priceChangeBadge}</span>}
                      {item.missingFields.length > 0 && <span className="pulse-badge pulse-badge-soft">{t.missingDetailsBadge}</span>}
                    </span>
                    <span className="pulse-review-card-meta">
                      {item.billingAccount ? `${item.billingAccount} · ` : ""}{sourceSummary(item, t)}
                      {item.periodCount > 1 ? t.billingPeriods(item.periodCount) : ""}
                    </span>
                    <span className="pulse-review-card-meta">
                      {item.amountInMinorUnits !== null && item.currency ? billMoney(item.amountInMinorUnits, item.currency, locale) : t.priceUnknown}
                      {" · "}{cycleLabel(item.cycle, item.cycleInterval, t)}
                      {item.latestPaidOn ? t.paidOn(billDate(item.latestPaidOn, locale)) : ""}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function NotificationList() {
  const t = useCatalog(receiptsCatalog).review;
  const common = useMessages();
  const [items, setItems] = useState<NotificationItem[] | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const review = useReview();
  const load = useCallback(async () => {
    setError("");
    try {
      setItems(await reviewApi.notifications());
    } catch {
      setError(t.loadNotificationsError);
    }
  }, [t.loadNotificationsError]);
  useEffect(() => {
    void load();
  }, [load]);

  async function markOne(id: string) {
    try {
      await reviewApi.markRead(id);
      setItems((prev) => prev?.map((n) => (n.id === id ? { ...n, readAt: new Date().toISOString() } : n)) ?? null);
      setStatus(t.markedAsRead);
      await review?.refresh();
    } catch {
      setStatus(t.markReadFailed);
    }
  }

  async function markAll() {
    try {
      const { marked } = await reviewApi.markAllRead();
      setItems((prev) => prev?.map((n) => ({ ...n, readAt: n.readAt ?? new Date().toISOString() })) ?? null);
      setStatus(marked ? t.markedManyRead(marked) : t.alreadyRead);
      await review?.refresh();
    } catch {
      setStatus(t.markAllReadFailed);
    }
  }

  if (error) {
    return (
      <div className="pulse-center-empty" role="alert">
        <p>{error}</p>
        <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => void load()}>{common.actions.retry}</button>
      </div>
    );
  }
  if (!items) return <p className="pulse-center-empty" role="status">{t.loadingNotifications}</p>;
  const unread = items.filter((n) => !n.readAt).length;
  return (
    <div>
      <div className="pulse-center-toolbar">
        <p role="status" className="pulse-section-sub">{status || (unread ? t.unreadCount(unread) : t.allCaughtUp)}</p>
        <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" disabled={!unread} onClick={() => void markAll()}>
          {t.markAllAsRead}
        </button>
      </div>
      {!items.length ? (
        <p className="pulse-center-empty">{t.notificationsEmpty}</p>
      ) : (
        <ul className="pulse-note-list" aria-label={t.tabNotifications}>
          {items.map((n) => (
            <li key={n.id} className="pulse-note" data-unread={!n.readAt || undefined}>
              <div>
                <p className="pulse-note-title">{!n.readAt && <span className="sr">{t.unreadSr}</span>}{n.title}</p>
                {n.body && <p className="pulse-note-body">{n.body}</p>}
              </div>
              {!n.readAt && (
                <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={() => void markOne(n.id)} aria-label={t.markOneAria(n.title)}>
                  {t.markAsRead}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type Mode = "view" | "edit" | "link" | "dismiss" | "duplicate";

interface FormState {
  name: string;
  amount: string;
  currency: "THB" | "USD";
  cycle: DiscoveryCycle | "";
  cycleInterval: string;
  renewalDate: string;
  renewalUnknown: boolean;
  billingAccount: string;
}

function formFrom(candidate: ReviewCandidate): FormState {
  return {
    name: candidate.serviceName ?? "",
    amount: candidate.amountInMinorUnits !== null ? (candidate.amountInMinorUnits / 100).toFixed(2) : "",
    currency: candidate.currency ?? "THB",
    cycle: candidate.cycle ?? "",
    cycleInterval: candidate.cycleInterval ? String(candidate.cycleInterval) : "3",
    renewalDate: candidate.renewalDate ?? "",
    renewalUnknown: false,
    billingAccount: candidate.billingAccount ?? "",
  };
}

function toFields(form: FormState): Record<string, unknown> {
  const amount = Number(form.amount);
  return {
    name: form.name,
    amountInMinorUnits: form.amount.trim() && Number.isFinite(amount) ? Math.round(amount * 100) : null,
    currency: form.currency,
    cycle: form.cycle || null,
    cycleInterval: form.cycle === "every_n_months" || form.cycle === "every_n_years" ? Number(form.cycleInterval) : null,
    renewalDate: form.renewalUnknown ? null : form.renewalDate || null,
    renewalDateUnknown: form.renewalUnknown,
    billingAccount: form.billingAccount.trim() || null,
  };
}

/**
 * One review card with every action. The same component serves the OCR preview right after a
 * scan and the Pending Review queue, and the server repeats every check it makes.
 */
export function CandidateReview({
  candidateId,
  onBack,
  onDone,
  backLabel,
  showBack = true,
}: {
  candidateId: string;
  onBack: () => void;
  onDone: (message: string) => void;
  backLabel?: string;
  /** False where the surrounding overlay already has its own Back button. */
  showBack?: boolean;
}) {
  const { locale } = useLocale();
  const t = useCatalog(receiptsCatalog).review;
  const common = useMessages();
  const resolvedBackLabel = backLabel ?? t.backToList;
  const [candidate, setCandidate] = useState<ReviewCandidate | null>(null);
  const [loadError, setLoadError] = useState("");
  const [mode, setMode] = useState<Mode>("view");
  const [vehicleChoice, setVehicleChoice] = useState<VehicleChoice>({ relatedTo: "none", vehicleId: "", renewalType: "" });
  const [vehicleError, setVehicleError] = useState("");
  const [form, setForm] = useState<FormState | null>(null);
  const [errors, setErrors] = useState<ConfirmationErrors>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [bills, setBills] = useState<ApiSubscriptionRow[] | null>(null);
  const [linkTarget, setLinkTarget] = useState("");
  const [dismissReason, setDismissReason] = useState<DismissReason>("evidence");
  const [duplicates, setDuplicates] = useState<PossibleDuplicate[]>([]);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const fieldId = useId();
  /** Set when linking would move the target bill; the user then says whether to move it. */
  const [move, setMove] = useState<{ targetId: string; currentPlace: string } | null>(null);
  const { vehicles } = useVehicles(vehicleChoice.relatedTo === "vehicle");
  const chosenVehicle = vehicles?.find((v) => v.id === vehicleChoice.vehicleId)?.name ?? t.theVehicle;

  const load = useCallback(async () => {
    setLoadError("");
    try {
      const next = await reviewApi.get(candidateId);
      setCandidate(next);
      setForm(formFrom(next));
      setLinkTarget(next.match?.subscriptionId ?? "");
      const meta = next.evidence?.find((e) => e.fieldsMeta)?.fieldsMeta ?? {};
      const needsCheck = Object.values(meta).some((m) => m?.uncertain);
      if (next.kind === "new" && (next.missingFields.length || needsCheck)) setMode("edit");
    } catch {
      setLoadError(t.loadCandidateError);
    }
  }, [candidateId, t.loadCandidateError]);

  useEffect(() => {
    void load();
  }, [load]);

  const fieldOrder: [string, string][] = [
    ["name", "name"],
    ["amountInMinorUnits", "amount"],
    ["currency", "currency"],
    ["cycle", "cycle"],
    ["renewalDate", "renewal"],
  ];
  const ocrMeta = candidate?.evidence?.find((e) => e.fieldsMeta)?.fieldsMeta ?? {};
  const metaFor = (key: string) => ocrMeta[key === "renewalDate" ? "dueDate" : key];

  // Focus the first field that needs a look, or the heading when nothing does.
  const focusedOnce = useRef(false);
  useEffect(() => {
    if (!candidate || focusedOnce.current) return;
    focusedOnce.current = true;
    if (mode === "edit") {
      const first = fieldOrder.find(([key]) => candidate.missingFields.includes(key) || metaFor(key)?.uncertain);
      const target = first ? document.getElementById(`${fieldId}-${first[1]}`) : null;
      if (target) {
        target.focus();
        return;
      }
    }
    headingRef.current?.focus();
  });

  useEffect(() => {
    if (mode !== "link" || bills) return;
    api("/subscriptions")
      .then((r) => r.json())
      .then((rows: ApiSubscriptionRow[]) => {
        setBills(rows);
        if (!linkTarget && rows[0]) setLinkTarget(rows[0].id);
      })
      .catch(() => setMessage(t.loadSubsError));
  }, [mode, bills, linkTarget, t.loadSubsError]);

  if (loadError) {
    return (
      <div className="pulse-center-empty" role="alert">
        <p>{loadError}</p>
        <button type="button" className="pulse-btn pulse-btn-surface" onClick={onBack}>{resolvedBackLabel}</button>
      </div>
    );
  }
  if (!candidate || !form) return <p className="pulse-center-empty" role="status">{t.loadingDetails}</p>;

  const resolved = candidate.state !== "pending";

  function finish(result: { alreadyResolved: boolean; candidate: ReviewCandidate }, success: string) {
    announceReviewChange({ billsChanged: true });
    if (result.alreadyResolved) {
      onDone(t.alreadyResolved(result.candidate.state));
    } else {
      onDone(success);
    }
  }

  /** The server refused the chosen vehicle: unchoose it and fetch the current list. */
  function dropVehicle(msg: string) {
    setVehicleChoice((choice) => ({ ...choice, vehicleId: "" }));
    setVehicleError(msg);
    reloadVehicles();
  }

  async function submitConfirm(allowDuplicate = false) {
    if (!candidate || !form) return;
    setMessage("");
    const fields = toFields(form);
    if (vehicleChoice.relatedTo === "vehicle") {
      if (!vehicleChoice.vehicleId || !vehicleChoice.renewalType) {
        setVehicleError(t.chooseVehicleOrNone);
        return;
      }
      fields.vehicleId = vehicleChoice.vehicleId;
      fields.vehicleRenewalType = vehicleChoice.renewalType;
    }
    setVehicleError("");
    const check = validateConfirmationFields(fields);
    if (!check.ok) {
      setErrors(check.errors);
      setMode("edit");
      setMessage(t.missingDetailsAlert);
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      const result = await reviewApi.confirm(candidate.id, fields, allowDuplicate);
      const renewalPart = check.value.renewalDate
        ? t.remindersFollowDate(billDate(check.value.renewalDate, locale))
        : t.remindersWaitDate;
      finish(result, t.nowTracking(check.value.name, renewalPart));
    } catch (error) {
      if (error instanceof ReviewApiError && error.status === 409 && error.code === "possible_duplicate") {
        setDuplicates(error.matches);
        setMode("duplicate");
      } else if (error instanceof ReviewApiError && error.status === 422) {
        if (error.fieldErrors.vehicleId) dropVehicle(error.fieldErrors.vehicleId);
        setErrors(error.fieldErrors);
        setMode("edit");
        setMessage(t.detailsNeedAttention);
      } else {
        // Input stays as typed so the user can retry.
        setMessage(
          locale === "en" && error instanceof ReviewApiError && !error.message.startsWith("HTTP ")
            ? error.message
            : t.saveKeepChanges,
        );
      }
    } finally {
      setBusy(false);
    }
  }

  async function submitAcceptPrice() {
    if (!candidate) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await reviewApi.acceptPrice(candidate.id);
      finish(result, t.forecastNewPrice(billMoney(candidate.amountInMinorUnits ?? 0, candidate.currency ?? "THB", locale)));
    } catch (error) {
      setMessage(
        locale === "en" && error instanceof ReviewApiError && !error.message.startsWith("HTTP ")
          ? error.message
          : t.acceptPriceFailed,
      );
    } finally {
      setBusy(false);
    }
  }

  const targetName = (targetId: string) =>
    bills?.find((b) => b.id === targetId)?.name ??
    duplicates.find((d) => d.subscriptionId === targetId)?.name ??
    candidate?.match?.name ??
    t.theSubscription;

  /** `onMove` answers the question asked when the chosen vehicle would move the bill. */
  async function submitLink(targetId = linkTarget, onMove?: "move" | "keep") {
    if (!candidate || !targetId) return;
    let vehicle: Parameters<typeof reviewApi.link>[2];
    if (vehicleChoice.relatedTo === "vehicle" && onMove !== "keep") {
      const { vehicleId, renewalType } = vehicleChoice;
      if (!vehicleId || !renewalType) {
        setVehicleError(t.chooseVehicleOrNone);
        return;
      }
      vehicle = { vehicleId, vehicleRenewalType: renewalType, ...(onMove === "move" ? { moveBill: true } : {}) };
    }
    setVehicleError("");
    setBusy(true);
    setMessage("");
    try {
      const result = await reviewApi.link(candidate.id, targetId, vehicle);
      const target = targetName(targetId);
      finish(result, t.linkedNoNew(target));
    } catch (error) {
      if (error instanceof ReviewApiError && error.code === "bill_would_move") {
        setMove({ targetId, currentPlace: error.currentPlace ?? t.currentPlaceFallback });
      } else if (error instanceof ReviewApiError && error.code === "vehicle_unavailable") {
        dropVehicle(t.vehicleGone);
      } else {
        setMessage(t.linkFailed);
      }
    } finally {
      setBusy(false);
    }
  }

  async function submitDismiss(reason: DismissReason) {
    if (!candidate) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await reviewApi.dismiss(candidate.id, reason);
      finish(
        result,
        candidate.kind === "price_change"
          ? t.keptCurrentPrice
          : t.dismissedResult(locale === "en" ? t.dismissReasons[reason].title.toLowerCase() : t.dismissReasons[reason].title),
      );
    } catch {
      setMessage(t.dismissFailed);
    } finally {
      setBusy(false);
    }
  }

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((prev) => (prev ? { ...prev, [key]: value } : prev));
  const missing = new Set(candidate.missingFields);
  const linkBill = bills?.find((b) => b.id === linkTarget);

  return (
    <div className="pulse-candidate">
      {showBack && (
        <div className="pulse-dialog-bar">
          <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={onBack}>
            <ArrowLeftIcon size={15} aria-hidden="true" /> {resolvedBackLabel}
          </button>
        </div>
      )}

      <header className="pulse-detail-hero">
        <BillLogo name={candidate.serviceName ?? candidate.initials} size="lg" />
        <div>
          <h3 ref={headingRef} tabIndex={-1} className="pulse-detail-heading">{candidate.serviceName ?? t.unknownService}</h3>
          <p className="pulse-section-sub">
            {candidate.billingAccount ? t.accountShown(candidate.billingAccount) : t.accountNotShown}
            {sourceSummary(candidate, t)} · {t.evidenceCount(candidate.evidenceCount)}
            {candidate.periodCount > 1 ? t.billingPeriods(candidate.periodCount) : ""}
          </p>
        </div>
      </header>

      {candidate.kind === "price_change" ? (
        <section className="pulse-card" aria-label={t.priceChangeBadge}>
          <p className="pulse-detail-lead">
            {t.priceChangeLead(candidate.match?.name ?? t.thisSubscription)}
          </p>
          <dl className="pulse-compare">
            <div><dt>{t.currentPrice}</dt><dd>{billMoney(candidate.previousAmountInMinorUnits ?? 0, candidate.currency ?? "THB", locale)}</dd></div>
            <div><dt>{t.newPrice}</dt><dd>{billMoney(candidate.amountInMinorUnits ?? 0, candidate.currency ?? "THB", locale)}</dd></div>
            {candidate.latestPaidOn && <div><dt>{t.chargedOn}</dt><dd>{billDate(candidate.latestPaidOn, locale)}</dd></div>}
          </dl>
        </section>
      ) : (
        <section className="pulse-card" aria-label={t.detailsAria}>
          {mode === "edit" ? (
            <div className="pulse-review-fields">
              <Field id={`${fieldId}-name`} label={t.serviceLabel} error={errors.name} missing={missing.has("name")} meta={metaFor("name")}>
                <input id={`${fieldId}-name`} className="pulse-input" value={form.name} onChange={(e) => set("name", e.target.value)} aria-invalid={Boolean(errors.name) || undefined} />
              </Field>
              <div className="pulse-review-row-2">
                <Field id={`${fieldId}-amount`} label={t.priceLabel} error={errors.amountInMinorUnits} missing={missing.has("amountInMinorUnits")} meta={metaFor("amountInMinorUnits")}>
                  <input id={`${fieldId}-amount`} className="pulse-input pulse-tabular" inputMode="decimal" value={form.amount} onChange={(e) => set("amount", e.target.value)} aria-invalid={Boolean(errors.amountInMinorUnits) || undefined} />
                </Field>
                <Field id={`${fieldId}-currency`} label={t.currencyLabel} error={errors.currency} missing={missing.has("currency")}>
                  <select id={`${fieldId}-currency`} className="pulse-input" value={form.currency} onChange={(e) => set("currency", e.target.value as "THB" | "USD")}>
                    <option value="THB">THB</option>
                    <option value="USD">USD</option>
                  </select>
                </Field>
              </div>
              <div className="pulse-review-row-2">
                <Field id={`${fieldId}-cycle`} label={t.billingCycleLabel} error={errors.cycle} missing={missing.has("cycle")} hint={candidate.cycleSource === "inferred" ? t.inferredCycleHint : undefined} meta={metaFor("cycle")}>
                  <select id={`${fieldId}-cycle`} className="pulse-input" value={form.cycle} onChange={(e) => set("cycle", e.target.value as DiscoveryCycle | "")} aria-invalid={Boolean(errors.cycle) || undefined}>
                    <option value="">{t.chooseOption}</option>
                    {DISCOVERY_CYCLES.map((c) => <option key={c} value={c}>{t.cycles[c]}</option>)}
                  </select>
                </Field>
                {(form.cycle === "every_n_months" || form.cycle === "every_n_years") && (
                  <Field id={`${fieldId}-interval`} label={form.cycle === "every_n_months" ? t.monthsBetween : t.yearsBetween} error={errors.cycleInterval}>
                    <input id={`${fieldId}-interval`} className="pulse-input pulse-tabular" type="number" min={2} max={120} value={form.cycleInterval} onChange={(e) => set("cycleInterval", e.target.value)} />
                  </Field>
                )}
              </div>
              <Field id={`${fieldId}-account`} label={t.billingAccountLabel} error={errors.billingAccount}>
                <input id={`${fieldId}-account`} className="pulse-input" value={form.billingAccount} onChange={(e) => set("billingAccount", e.target.value)} />
              </Field>
              <Field id={`${fieldId}-renewal`} label={t.renewalDateLabel} error={errors.renewalDate} missing={missing.has("renewalDate")} hint={candidate.renewalDateSource === "estimated" && form.renewalDate === candidate.renewalDate ? t.estimatedRenewalHint : undefined}>
                <input id={`${fieldId}-renewal`} className="pulse-input pulse-tabular" type="date" value={form.renewalDate} disabled={form.renewalUnknown} onChange={(e) => set("renewalDate", e.target.value)} aria-invalid={Boolean(errors.renewalDate) || undefined} />
              </Field>
              <label className="pulse-check-row">
                <input type="checkbox" checked={form.renewalUnknown} onChange={(e) => set("renewalUnknown", e.target.checked)} />
                <span>{t.renewalUnknownLabel}</span>
              </label>
            </div>
          ) : (
            <dl className="pulse-compare">
              <div><dt>{t.priceLabel}</dt><dd>{candidate.amountInMinorUnits !== null && candidate.currency ? billMoney(candidate.amountInMinorUnits, candidate.currency, locale) : <Missing />}</dd></div>
              <div><dt>{t.billingCycleLabel}</dt><dd>{candidate.cycle ? <>{cycleLabel(candidate.cycle, candidate.cycleInterval, t)}{candidate.cycleSource === "inferred" && <span className="pulse-badge pulse-badge-soft">{t.estimatedBadge}</span>}</> : <Missing />}</dd></div>
              <div><dt>{t.latestPayment}</dt><dd>{candidate.latestPaidOn ? billDate(candidate.latestPaidOn, locale) : t.notOnEvidence}</dd></div>
              <div><dt>{t.renewalDateLabel}</dt><dd>{candidate.renewalDate ? <>{billDate(candidate.renewalDate, locale)}{candidate.renewalDateSource === "estimated" && <span className="pulse-badge pulse-badge-soft">{t.estimateBadge}</span>}</> : <Missing />}</dd></div>
              {candidate.trialEndDate && <div><dt>{t.trialEnds}</dt><dd>{billDate(candidate.trialEndDate, locale)}</dd></div>}
            </dl>
          )}
          {candidate.match && mode !== "link" && (
            <p className="pulse-ocr-guardrail" role="note">
              <WarningCircleIcon size={14} aria-hidden="true" /> {t.possibleMatchNote(candidate.match.name, candidate.match.reason ?? "")}
            </p>
          )}
        </section>
      )}

      {mode === "link" && (
        <section className="pulse-card" aria-label={t.linkSectionAria}>
          <label className="pulse-field" htmlFor={`${fieldId}-target`}>
            <span>{t.yourSubscription}</span>
            <select id={`${fieldId}-target`} className="pulse-input" value={linkTarget} onChange={(e) => { setLinkTarget(e.target.value); setMove(null); }}>
              {(bills ?? []).map((b) => <option key={b.id} value={b.id}>{b.name} · {billMoney(b.amountInMinorUnits, b.currency, locale)}</option>)}
            </select>
          </label>
          {linkBill && (
            <table className="pulse-compare-table">
              <caption className="sr">{t.compareCaption}</caption>
              <thead><tr><th scope="col"></th><th scope="col">{t.foundCol}</th><th scope="col">{t.yourSubscription}</th></tr></thead>
              <tbody>
                <tr><th scope="row">{t.serviceLabel}</th><td>{candidate.serviceName ?? t.unknown}</td><td>{linkBill.name}</td></tr>
                <tr><th scope="row">{t.priceLabel}</th><td>{candidate.amountInMinorUnits !== null && candidate.currency ? billMoney(candidate.amountInMinorUnits, candidate.currency, locale) : t.unknown}</td><td>{billMoney(linkBill.amountInMinorUnits, linkBill.currency, locale)}</td></tr>
                <tr><th scope="row">{t.cycleCol}</th><td>{cycleLabel(candidate.cycle, candidate.cycleInterval, t)}</td><td>{t.cycles[linkBill.cycle as DiscoveryCycle] ?? linkBill.cycle}</td></tr>
                <tr><th scope="row">{t.accountCol}</th><td>{candidate.billingAccount ?? t.notShown}</td><td>{(linkBill as { billingAccount?: string | null }).billingAccount ?? t.notSet}</td></tr>
                <tr><th scope="row">{t.nextDateCol}</th><td>{candidate.renewalDate ? billDate(candidate.renewalDate, locale) : t.unknown}</td><td>{linkBill.nextBillingDate ? billDate(linkBill.nextBillingDate, locale) : t.notSet}</td></tr>
              </tbody>
            </table>
          )}
          <p className="pulse-section-sub">{t.linkExplanation}</p>
        </section>
      )}

      {candidate.kind !== "price_change" && !resolved && mode !== "dismiss" && (
        <ReviewVehiclePicker
          idBase={`${fieldId}-veh`}
          value={vehicleChoice}
          onChange={(next) => {
            setVehicleChoice(next);
            setVehicleError("");
            setMove(null);
          }}
          error={vehicleError}
        />
      )}

      {mode === "dismiss" && (
        <fieldset className="pulse-card pulse-dismiss">
          <legend>{t.whyDismiss}</legend>
          {(Object.keys(t.dismissReasons) as DismissReason[]).map((reason) => (
            <label key={reason} className="pulse-check-row">
              <input type="radio" name={`${fieldId}-dismiss`} value={reason} checked={dismissReason === reason} onChange={() => setDismissReason(reason)} />
              <span><strong>{t.dismissReasons[reason].title}</strong><br />{t.dismissReasons[reason].detail}</span>
            </label>
          ))}
          <p className="pulse-section-sub">{t.dismissDisclaimer}</p>
        </fieldset>
      )}

      {mode === "duplicate" && (
        <section className="pulse-card" role="alert" aria-label={t.possibleDuplicateAria}>
          <p className="pulse-detail-lead">{t.duplicateLead}</p>
          <ul className="pulse-review-list">
            {duplicates.map((d) => (
              <li key={d.subscriptionId} className="pulse-dup-row">
                <span>{d.name} · {billMoney(d.amountInMinorUnits, d.currency, locale)}{d.billingAccount ? ` · ${d.billingAccount}` : ""}</span>
                <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-dark" disabled={busy} onClick={() => void submitLink(d.subscriptionId)}>{t.linkToThis}</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {candidate.evidence && candidate.evidence.length > 0 && (
        <details className="pulse-card pulse-evidence" open={candidate.evidence.length <= 3}>
          <summary>{t.evidenceHeading(candidate.evidence.length)}</summary>
          <ul>
            {candidate.evidence.map((e) => (
              <li key={e.id}>
                {e.sourceKind === "ocr" ? <ReceiptIcon size={15} aria-hidden="true" /> : <EnvelopeSimpleIcon size={15} aria-hidden="true" />}
                <span>
                  {e.label}
                  {e.occurredOn ? ` · ${billDate(e.occurredOn, locale)}` : ""}
                  {e.amountInMinorUnits !== null && e.currency ? ` · ${billMoney(e.amountInMinorUnits, e.currency, locale)}` : ""}
                  {e.countedAsPaymentOf ? t.countedOnceNote : ""}
                </span>
                {e.documentId && (
                  <a className="pulse-btn pulse-btn-sm pulse-btn-surface" href={documentContentUrl(e.documentId)} target="_blank" rel="noopener noreferrer">
                    <ArrowSquareOutIcon size={14} aria-hidden="true" /> {t.openReceipt}
                  </a>
                )}
                {e.emailMessageId && (
                  <a className="pulse-btn pulse-btn-sm pulse-btn-surface" href={gmailMessageUrl(e.emailMessageId)} target="_blank" rel="noopener noreferrer">
                    <ArrowSquareOutIcon size={14} aria-hidden="true" /> {t.openInGmail}
                  </a>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}

      {move && !resolved && (
        <section className="pulse-card" role="alert" aria-label={t.moveBillAria}>
          <p className="pulse-detail-lead">
            {t.moveBillLead(targetName(move.targetId), move.currentPlace, chosenVehicle)}
          </p>
          <div className="pulse-candidate-actions">
            <button type="button" className="pulse-btn pulse-btn-dark" disabled={busy} onClick={() => void submitLink(move.targetId, "move")}>{t.moveToAndLink(chosenVehicle)}</button>
            <button type="button" className="pulse-btn pulse-btn-surface" disabled={busy} onClick={() => void submitLink(move.targetId, "keep")}>{t.keepInAndLink(move.currentPlace)}</button>
          </div>
        </section>
      )}

      <p role="status" className={message ? "pulse-banner pulse-banner-alert" : "sr"}>{message}</p>

      {resolved ? (
        <p className="pulse-banner pulse-banner-notice">{t.alreadyState(candidate.state)}</p>
      ) : (
        <div className="pulse-candidate-actions">
          {candidate.kind === "price_change" ? (
            <>
              <button type="button" className="pulse-btn pulse-btn-accent" disabled={busy} onClick={() => void submitAcceptPrice()}>
                <CheckIcon size={16} weight="bold" aria-hidden="true" /> <ActionLabel idle={t.acceptNewPrice} busy={common.actions.saving} isBusy={busy} />
              </button>
              <button type="button" className="pulse-btn pulse-btn-surface" disabled={busy} onClick={() => void submitDismiss("evidence")}>{t.keepCurrentPrice}</button>
            </>
          ) : mode === "link" ? (
            <>
              <button type="button" className="pulse-btn pulse-btn-accent" disabled={busy || !linkTarget} onClick={() => void submitLink()}>
                <LinkIcon size={16} aria-hidden="true" /> <ActionLabel idle={t.linkEvidence} busy={t.linking} isBusy={busy} />
              </button>
              <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => setMode("view")}>{common.actions.cancel}</button>
            </>
          ) : mode === "dismiss" ? (
            <>
              <button type="button" className="pulse-btn pulse-btn-dark" disabled={busy} onClick={() => void submitDismiss(dismissReason)}>
                <ActionLabel idle={common.actions.dismiss} busy={t.dismissing} isBusy={busy} />
              </button>
              <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => setMode("view")}>{common.actions.cancel}</button>
            </>
          ) : mode === "duplicate" ? (
            <>
              <button type="button" className="pulse-btn pulse-btn-surface" disabled={busy} onClick={() => void submitConfirm(true)}>{t.separateContract}</button>
              <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => setMode("view")}>{common.actions.cancel}</button>
            </>
          ) : (
            <>
              <button type="button" className="pulse-btn pulse-btn-accent" disabled={busy} onClick={() => void submitConfirm()}>
                <CheckIcon size={16} weight="bold" aria-hidden="true" /> <ActionLabel idle={mode === "edit" ? t.saveAndConfirm : common.actions.confirm} busy={common.actions.saving} isBusy={busy} />
              </button>
              {mode !== "edit" && (
                <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => setMode("edit")}>
                  <PencilSimpleIcon size={15} aria-hidden="true" /> {t.editAndConfirm}
                </button>
              )}
              <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => setMode("link")}>
                <LinkIcon size={15} aria-hidden="true" /> {t.linkExisting}
              </button>
              <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => setMode("dismiss")}>{common.actions.dismiss}</button>
            </>
          )}
          <button type="button" className="pulse-btn pulse-btn-ghost" onClick={() => onDone(t.savedForLater)}>{t.reviewLater}</button>
        </div>
      )}
    </div>
  );
}

function Missing() {
  const t = useCatalog(receiptsCatalog).review;
  return <span className="pulse-badge pulse-badge-warn">{t.missingBadge}</span>;
}

function Field({
  id,
  label,
  error,
  missing,
  hint,
  meta,
  children,
}: {
  id: string;
  label: string;
  error?: string;
  missing?: boolean;
  hint?: string;
  meta?: { confidence?: number; evidence?: string | null; uncertain?: boolean; uncertaintyReason?: string | null };
  children: ReactNode;
}) {
  const t = useCatalog(receiptsCatalog).review;
  const needsCheck = Boolean(meta?.uncertain);
  const uncertaintyText =
    meta?.uncertaintyReason === "low_confidence"
      ? t.uncertaintyLow
      : meta?.uncertaintyReason === "missing_evidence"
        ? t.uncertaintyMissing
        : t.uncertaintyDefault;
  return (
    <div className="pulse-ocr-field-wrap" data-uncertain={missing || needsCheck || Boolean(error) || undefined}>
      <label className="pulse-field" htmlFor={id}>
        <span>
          {label}
          {missing && <span className="pulse-badge pulse-badge-warn">{t.notFoundBadge}</span>}
          {needsCheck && <span className="pulse-badge pulse-badge-warn">{t.needsCheckBadge}</span>}
        </span>
      </label>
      {children}
      {needsCheck && (
        <p className="pulse-section-sub">
          {uncertaintyText}
          {typeof meta?.confidence === "number" && meta.confidence > 0 ? t.readConfidence(Math.round(meta.confidence * 100)) : ""}
        </p>
      )}
      {meta?.evidence && <p className="pulse-ocr-quote"><span>{meta.evidence}</span></p>}
      {hint && <p className="pulse-section-sub">{hint}</p>}
      {error && <p className="pulse-field-error" id={`${id}-error`}>{error}</p>}
    </div>
  );
}

/** Standalone dialog used for the OCR preview right after a scan. */
export function CandidateReviewDialog({ candidateId, onClose }: { candidateId: string; onClose: (message?: string) => void }) {
  const t = useCatalog(receiptsCatalog).review;
  const common = useMessages();
  const ref = useRef<HTMLDialogElement>(null);
  const result = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className="pulse-dialog pulse-center"
      aria-label={t.dialogAria}
      onClose={() => onClose(result.current)}
    >
      <div className="pulse-dialog-sheet pulse-center-sheet">
        <CandidateReview
          candidateId={candidateId}
          backLabel={common.actions.close}
          onBack={() => ref.current?.close()}
          onDone={(message) => {
            result.current = message;
            ref.current?.close();
          }}
        />
      </div>
    </dialog>
  );
}
