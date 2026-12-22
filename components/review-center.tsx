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
  BULK_SKIP_LABELS,
  DISMISS_LABELS,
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
import { BillLogo, billDate, billMoney } from "./bill-dashboard";
import { ActionLabel } from "./loading-ui";
import { reloadVehicles, useVehicles } from "./use-vehicles";
import { VEHICLE_RENEWAL_LABELS, VEHICLE_RENEWAL_TYPES, type VehicleRenewalType } from "../lib/vehicles";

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
  const { vehicles, loading, error: loadError, refresh } = useVehicles(value.relatedTo === "vehicle");
  const active = (vehicles ?? []).filter((v) => v.archivedAt === null);
  return (
    <section className="pulse-card pulse-review-vehicle" aria-label="Related to">
      <div className="pulse-review-row-2">
        <label className="pulse-field" htmlFor={`${idBase}-related`}>
          <span id={`${idBase}-related-label`}>Related to (optional)</span>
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
            <option value="none">None</option>
            <option value="vehicle">Vehicle</option>
          </select>
        </label>
        {value.relatedTo === "vehicle" && (
          <label className="pulse-field" htmlFor={`${idBase}-vehicle`}>
            <span id={`${idBase}-vehicle-label`}>Vehicle</span>
            <select
              id={`${idBase}-vehicle`}
              aria-labelledby={`${idBase}-vehicle-label`}
              className="pulse-input"
              value={value.vehicleId}
              disabled={loading}
              aria-invalid={Boolean(error) || undefined}
              onChange={(e) => onChange({ ...value, vehicleId: e.target.value })}
            >
              <option value="">{loading ? "Loading vehicles…" : active.length ? "Choose a vehicle" : "No vehicles yet"}</option>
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
          <span id={`${idBase}-renewal-type-label`}>Renewal type</span>
          <select
            id={`${idBase}-renewal-type`}
            aria-labelledby={`${idBase}-renewal-type-label`}
            className="pulse-input"
            value={value.renewalType}
            onChange={(e) => onChange({ ...value, renewalType: e.target.value as VehicleRenewalType | "" })}
          >
            <option value="">Choose a type</option>
            {VEHICLE_RENEWAL_TYPES.map((type) => (
              <option key={type} value={type}>
                {VEHICLE_RENEWAL_LABELS[type]}
              </option>
            ))}
          </select>
        </label>
      )}
      {value.relatedTo === "vehicle" && !loading && !loadError && active.length === 0 && (
        <p className="pulse-section-sub">Add a vehicle in Bills, then come back to link this item.</p>
      )}
      {loadError && value.relatedTo === "vehicle" && (
        <p className="pulse-field-error" role="alert">
          Couldn’t load your vehicles.{" "}
          <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={() => void refresh()}>
            Try again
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
  if (!review) return null;
  const pending = review.summary?.pendingCount ?? 0;
  const unread = review.summary?.unreadNotifications ?? 0;
  const parts = [
    pending > 0 ? `${pending} subscription${pending === 1 ? "" : "s"} to review` : null,
    unread > 0 ? `${unread} unread notification${unread === 1 ? "" : "s"}` : null,
  ].filter(Boolean);
  return (
    <button
      type="button"
      className="pulse-bell"
      aria-label={`Notifications${parts.length ? `: ${parts.join(", ")}` : ""}`}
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
  const pending = review?.summary?.pendingCount ?? 0;
  if (!review || pending === 0) return null;
  const estimates = review.summary?.unconfirmedMonthlyEstimates ?? [];
  return (
    <section className="pulse-review-banner" aria-labelledby="review-banner-title" role="region">
      <div>
        <h2 id="review-banner-title">
          {pending} subscription{pending === 1 ? "" : "s"} need{pending === 1 ? "s" : ""} your review
        </h2>
        <p>
          Found in your receipts or email. Nothing is tracked until you confirm it.
          {estimates.length > 0 && (
            <> Unconfirmed estimate: {estimates.map((e) => `${billMoney(e.amountInMinorUnits, e.currency)}/mo`).join(" and ")}.</>
          )}
        </p>
      </div>
      <button type="button" className="pulse-btn pulse-btn-dark" onClick={() => review.open({ tab: "pending" })}>
        Review now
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
    { key: "pending", label: `Pending Review (${pending})` },
    { key: "notifications", label: "Notifications" },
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
          <h2 id={titleId} className="pulse-center-title">Notification Center</h2>
          <button type="button" className="pulse-btn-icon" aria-label="Close notifications" onClick={() => dialogRef.current?.close()}>
            <XIcon size={17} aria-hidden="true" />
          </button>
        </div>
        <div role="tablist" aria-label="Notification Center" className="pulse-center-tabs">
          {tabs.map((t) => (
            <button
              key={t.key}
              id={`${titleId}-tab-${t.key}`}
              type="button"
              role="tab"
              aria-selected={tab === t.key}
              aria-controls={`${titleId}-panel-${t.key}`}
              tabIndex={tab === t.key ? 0 : -1}
              className="pulse-center-tab"
              onKeyDown={onTabKey}
              onClick={() => {
                setTab(t.key);
                setSelected(null);
              }}
            >
              {t.label}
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

function sourceSummary(candidate: Pick<ReviewCandidate, "sources">): string {
  const parts: string[] = [];
  if (candidate.sources.ocr) parts.push(`${candidate.sources.ocr} receipt${candidate.sources.ocr === 1 ? "" : "s"}`);
  if (candidate.sources.gmail) parts.push(`${candidate.sources.gmail} email${candidate.sources.gmail === 1 ? "" : "s"}`);
  return parts.join(" · ") || "No evidence";
}

function cycleLabel(cycle: DiscoveryCycle | null, interval: number | null): string {
  if (!cycle) return "Billing cycle unknown";
  if (cycle === "every_n_months") return `Every ${interval ?? "?"} months`;
  if (cycle === "every_n_years") return `Every ${interval ?? "?"} years`;
  return CYCLE_LABELS[cycle];
}

function PendingList({ onOpen }: { onOpen: (id: string) => void }) {
  const [items, setItems] = useState<ReviewCandidate[] | null>(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState("");
  const review = useReview();
  const summaryHeading = useRef<HTMLHeadingElement>(null);
  const load = useCallback(async () => {
    setError("");
    try {
      const next = await reviewApi.list("pending");
      setItems(next);
      // Keep a selection only while the card is still ready to confirm together.
      setSelected((prev) => new Set(next.filter((c) => prev.has(c.id) && !c.bulkBlockers.length).map((c) => c.id)));
    } catch {
      setError("Couldn’t load items to review.");
    }
  }, []);
  useEffect(() => {
    void load();
    const onChange = () => void load();
    window.addEventListener(REVIEW_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(REVIEW_CHANGED_EVENT, onChange);
  }, [load]);
  useEffect(() => {
    if (summaryOpen) summaryHeading.current?.focus();
  }, [summaryOpen]);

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
      const names = new Map(chosen.map((c) => [c.id, c.serviceName ?? "Unknown service"]));
      const approved = results.filter((r) => r.outcome === "approved").length;
      const resolved = results.filter((r) => r.outcome === "already_resolved").length;
      const skipped = results.flatMap((r) => (r.outcome === "skipped" ? [`${names.get(r.id)} (${BULK_SKIP_LABELS[r.reason] ?? "it needs a closer look"})`] : []));
      const parts = [approved === 1 ? "Confirmed 1 subscription." : `Confirmed ${approved} subscriptions.`];
      if (resolved) parts.push(`${resolved} had already been decided.`);
      if (skipped.length) parts.push(`Still in Pending Review: ${skipped.join("; ")}. Open each to check it.`);
      setOutcome(parts.join(" "));
      setSelected(new Set());
      setSummaryOpen(false);
      announceReviewChange({ billsChanged: approved > 0 });
      await review?.refresh();
      await load();
    } catch {
      setOutcome("Couldn’t confirm these subscriptions. Nothing was changed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (error) {
    return (
      <div className="pulse-center-empty" role="alert">
        <p>{error}</p>
        <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => void load()}>Try again</button>
      </div>
    );
  }
  if (!items) return <p className="pulse-center-empty" role="status">Loading items to review…</p>;

  if (summaryOpen && chosen.length) {
    return (
      <section className="pulse-bulk-summary" aria-labelledby="bulk-summary-heading">
        <h3 id="bulk-summary-heading" ref={summaryHeading} tabIndex={-1}>
          {chosen.length === 1 ? "Confirm 1 subscription?" : `Confirm ${chosen.length} subscriptions?`}
        </h3>
        <p className="pulse-review-note">Each one starts being tracked with the details below. A card that changed since you selected it, or that looks like a subscription you already track, stays in Pending Review.</p>
        <ul className="pulse-bulk-list">
          {chosen.map((c) => (
            <li key={c.id}>
              <strong>{c.serviceName}</strong>
              <span>
                {c.amountInMinorUnits !== null && c.currency ? billMoney(c.amountInMinorUnits, c.currency) : ""}
                {" · "}{cycleLabel(c.cycle, c.cycleInterval)}
                {c.billingAccount ? ` · ${c.billingAccount}` : ""}
              </span>
              <span>
                Renews {c.renewalDate ? billDate(c.renewalDate) : "on an unknown date"}
                {c.renewalDateSource === "estimated" && <span className="pulse-badge pulse-badge-soft">Estimate</span>}
              </span>
            </li>
          ))}
        </ul>
        <div className="pulse-review-actions">
          <button type="button" className="pulse-btn pulse-btn-primary" disabled={busy} onClick={() => void confirmSelected()}>
            <ActionLabel
              idle={chosen.length === 1 ? "Confirm 1 subscription" : `Confirm ${chosen.length} subscriptions`}
              busy="Confirming…"
              isBusy={busy}
            />
          </button>
          <button type="button" className="pulse-btn pulse-btn-surface" disabled={busy} onClick={() => setSummaryOpen(false)}>Back</button>
        </div>
        {outcome && <p className="pulse-review-note" role="alert">{outcome}</p>}
      </section>
    );
  }

  const readyCount = items.filter((c) => !c.bulkBlockers.length).length;
  return (
    <>
      <p className="pulse-center-status" role="status">{outcome}</p>
      {!items.length ? (
        <div className="pulse-center-empty">
          <p><strong>Nothing to review.</strong></p>
          <p>Subscriptions found in scanned receipts or Gmail appear here until you decide what to track.</p>
        </div>
      ) : (
        <>
          {readyCount > 1 && (
            <div className="pulse-bulk-bar">
              <span>Tick the complete cards you want to confirm together.</span>
              <button
                type="button"
                className="pulse-btn pulse-btn-surface"
                disabled={!chosen.length}
                onClick={() => setSummaryOpen(true)}
              >
                Confirm selected ({chosen.length})
              </button>
            </div>
          )}
          <ul className="pulse-review-list" aria-label="Subscriptions to review">
            {items.map((item) => (
              <li key={item.id} className={readyCount > 1 ? "pulse-review-row" : undefined}>
                {readyCount > 1 && (
                  <span className="pulse-review-select">
                    {!item.bulkBlockers.length && (
                      <input
                        type="checkbox"
                        checked={selected.has(item.id)}
                        onChange={(event) => toggle(item.id, event.target.checked)}
                        aria-label={`Select ${item.serviceName ?? "this subscription"} to confirm together`}
                      />
                    )}
                  </span>
                )}
                <button type="button" className="pulse-review-card" onClick={() => onOpen(item.id)}>
                  <BillLogo name={item.serviceName ?? item.initials} size="md" />
                  <span className="pulse-review-card-body">
                    <span className="pulse-review-card-title">
                      {item.serviceName ?? "Unknown service"}
                      {item.kind === "price_change" && <span className="pulse-badge pulse-badge-warn">Price change</span>}
                      {item.missingFields.length > 0 && <span className="pulse-badge pulse-badge-soft">Missing details</span>}
                    </span>
                    <span className="pulse-review-card-meta">
                      {item.billingAccount ? `${item.billingAccount} · ` : ""}{sourceSummary(item)}
                      {item.periodCount > 1 ? ` · ${item.periodCount} billing periods` : ""}
                    </span>
                    <span className="pulse-review-card-meta">
                      {item.amountInMinorUnits !== null && item.currency ? billMoney(item.amountInMinorUnits, item.currency) : "Price unknown"}
                      {" · "}{cycleLabel(item.cycle, item.cycleInterval)}
                      {item.latestPaidOn ? ` · Paid ${billDate(item.latestPaidOn)}` : ""}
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
  const [items, setItems] = useState<NotificationItem[] | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const review = useReview();
  const load = useCallback(async () => {
    setError("");
    try {
      setItems(await reviewApi.notifications());
    } catch {
      setError("Couldn’t load notifications.");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function markOne(id: string) {
    try {
      await reviewApi.markRead(id);
      setItems((prev) => prev?.map((n) => (n.id === id ? { ...n, readAt: new Date().toISOString() } : n)) ?? null);
      setStatus("Marked as read.");
      await review?.refresh();
    } catch {
      setStatus("Couldn’t mark this notification as read. Try again.");
    }
  }

  async function markAll() {
    try {
      const { marked } = await reviewApi.markAllRead();
      setItems((prev) => prev?.map((n) => ({ ...n, readAt: n.readAt ?? new Date().toISOString() })) ?? null);
      setStatus(marked ? `Marked ${marked} notification${marked === 1 ? "" : "s"} as read.` : "Everything was already read.");
      await review?.refresh();
    } catch {
      setStatus("Couldn’t mark notifications as read. Try again.");
    }
  }

  if (error) {
    return (
      <div className="pulse-center-empty" role="alert">
        <p>{error}</p>
        <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => void load()}>Try again</button>
      </div>
    );
  }
  if (!items) return <p className="pulse-center-empty" role="status">Loading notifications…</p>;
  const unread = items.filter((n) => !n.readAt).length;
  return (
    <div>
      <div className="pulse-center-toolbar">
        <p role="status" className="pulse-section-sub">{status || (unread ? `${unread} unread` : "All caught up")}</p>
        <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" disabled={!unread} onClick={() => void markAll()}>
          Mark all as read
        </button>
      </div>
      {!items.length ? (
        <p className="pulse-center-empty">Upcoming charges, trial endings, price changes and monthly summaries appear here.</p>
      ) : (
        <ul className="pulse-note-list" aria-label="Notifications">
          {items.map((n) => (
            <li key={n.id} className="pulse-note" data-unread={!n.readAt || undefined}>
              <div>
                <p className="pulse-note-title">{!n.readAt && <span className="sr">Unread: </span>}{n.title}</p>
                {n.body && <p className="pulse-note-body">{n.body}</p>}
              </div>
              {!n.readAt && (
                <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={() => void markOne(n.id)} aria-label={`Mark “${n.title}” as read`}>
                  Mark as read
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
  backLabel = "Back to list",
  showBack = true,
}: {
  candidateId: string;
  onBack: () => void;
  onDone: (message: string) => void;
  backLabel?: string;
  /** False where the surrounding overlay already has its own Back button. */
  showBack?: boolean;
}) {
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
  const chosenVehicle = vehicles?.find((v) => v.id === vehicleChoice.vehicleId)?.name ?? "the vehicle";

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
      setLoadError("Couldn’t load this item. It may have been removed.");
    }
  }, [candidateId]);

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
      .catch(() => setMessage("Couldn’t load your subscriptions to link."));
  }, [mode, bills, linkTarget]);

  if (loadError) {
    return (
      <div className="pulse-center-empty" role="alert">
        <p>{loadError}</p>
        <button type="button" className="pulse-btn pulse-btn-surface" onClick={onBack}>{backLabel}</button>
      </div>
    );
  }
  if (!candidate || !form) return <p className="pulse-center-empty" role="status">Loading details…</p>;

  const resolved = candidate.state !== "pending";

  function finish(result: { alreadyResolved: boolean; candidate: ReviewCandidate }, success: string) {
    announceReviewChange({ billsChanged: true });
    if (result.alreadyResolved) {
      onDone(`This item was already ${result.candidate.state} on another device or tab. Nothing else changed.`);
    } else {
      onDone(success);
    }
  }

  /** The server refused the chosen vehicle: unchoose it and fetch the current list. */
  function dropVehicle(message: string) {
    setVehicleChoice((choice) => ({ ...choice, vehicleId: "" }));
    setVehicleError(message);
    reloadVehicles();
  }

  async function submitConfirm(allowDuplicate = false) {
    if (!candidate || !form) return;
    setMessage("");
    const fields = toFields(form);
    if (vehicleChoice.relatedTo === "vehicle") {
      if (!vehicleChoice.vehicleId || !vehicleChoice.renewalType) {
        setVehicleError("Choose a vehicle and a renewal type, or set Related to None.");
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
      setMessage("Some details are missing. Fill them in, then confirm.");
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      const result = await reviewApi.confirm(candidate.id, fields, allowDuplicate);
      finish(result, `Now tracking ${check.value.name}. ${check.value.renewalDate ? `Reminders follow the renewal date ${billDate(check.value.renewalDate)}.` : "Reminders start once you add a renewal date."}`);
    } catch (error) {
      if (error instanceof ReviewApiError && error.status === 409 && error.code === "possible_duplicate") {
        setDuplicates(error.matches);
        setMode("duplicate");
      } else if (error instanceof ReviewApiError && error.status === 422) {
        if (error.fieldErrors.vehicleId) dropVehicle(error.fieldErrors.vehicleId);
        setErrors(error.fieldErrors);
        setMode("edit");
        setMessage("Some details need attention.");
      } else {
        // Input stays as typed so the user can retry.
        setMessage(error instanceof ReviewApiError && !error.message.startsWith("HTTP ") ? error.message : "Couldn’t save. Your changes are kept; try again.");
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
      finish(result, `Your forecast now uses ${billMoney(candidate.amountInMinorUnits ?? 0, candidate.currency ?? "THB")}.`);
    } catch (error) {
      setMessage(error instanceof ReviewApiError && !error.message.startsWith("HTTP ") ? error.message : "Couldn’t accept the new price. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const targetName = (targetId: string) =>
    bills?.find((b) => b.id === targetId)?.name ??
    duplicates.find((d) => d.subscriptionId === targetId)?.name ??
    candidate?.match?.name ??
    "the subscription";

  /** `onMove` answers the question asked when the chosen vehicle would move the bill. */
  async function submitLink(targetId = linkTarget, onMove?: "move" | "keep") {
    if (!candidate || !targetId) return;
    let vehicle: Parameters<typeof reviewApi.link>[2];
    if (vehicleChoice.relatedTo === "vehicle" && onMove !== "keep") {
      const { vehicleId, renewalType } = vehicleChoice;
      if (!vehicleId || !renewalType) {
        setVehicleError("Choose a vehicle and a renewal type, or set Related to None.");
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
      finish(result, `Linked the evidence to ${target}. No new subscription was created.`);
    } catch (error) {
      if (error instanceof ReviewApiError && error.code === "bill_would_move") {
        setMove({ targetId, currentPlace: error.currentPlace ?? "its current place" });
      } else if (error instanceof ReviewApiError && error.code === "vehicle_unavailable") {
        dropVehicle("That vehicle is no longer available. Choose another vehicle.");
      } else {
        setMessage("Couldn’t link this item. Try again.");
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
      finish(result, candidate.kind === "price_change" ? "Kept the current price in your forecast." : `Dismissed: ${DISMISS_LABELS[reason].title.toLowerCase()}.`);
    } catch {
      setMessage("Couldn’t dismiss this item. Try again.");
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
            <ArrowLeftIcon size={15} aria-hidden="true" /> {backLabel}
          </button>
        </div>
      )}

      <header className="pulse-detail-hero">
        <BillLogo name={candidate.serviceName ?? candidate.initials} size="lg" />
        <div>
          <h3 ref={headingRef} tabIndex={-1} className="pulse-detail-heading">{candidate.serviceName ?? "Unknown service"}</h3>
          <p className="pulse-section-sub">
            {candidate.billingAccount ? `Account ${candidate.billingAccount} · ` : "Account not shown on the evidence · "}
            {sourceSummary(candidate)} · {candidate.evidenceCount} piece{candidate.evidenceCount === 1 ? "" : "s"} of evidence
            {candidate.periodCount > 1 ? ` · ${candidate.periodCount} billing periods` : ""}
          </p>
        </div>
      </header>

      {candidate.kind === "price_change" ? (
        <section className="pulse-card" aria-label="Price change">
          <p className="pulse-detail-lead">
            The latest payment for {candidate.match?.name ?? "this subscription"} was charged at a new price. Payment history
            already shows what you paid. Your recurring forecast keeps the current price until you accept the change.
          </p>
          <dl className="pulse-compare">
            <div><dt>Current price</dt><dd>{billMoney(candidate.previousAmountInMinorUnits ?? 0, candidate.currency ?? "THB")}</dd></div>
            <div><dt>New price</dt><dd>{billMoney(candidate.amountInMinorUnits ?? 0, candidate.currency ?? "THB")}</dd></div>
            {candidate.latestPaidOn && <div><dt>Charged on</dt><dd>{billDate(candidate.latestPaidOn)}</dd></div>}
          </dl>
        </section>
      ) : (
        <section className="pulse-card" aria-label="Details">
          {mode === "edit" ? (
            <div className="pulse-review-fields">
              <Field id={`${fieldId}-name`} label="Service" error={errors.name} missing={missing.has("name")} meta={metaFor("name")}>
                <input id={`${fieldId}-name`} className="pulse-input" value={form.name} onChange={(e) => set("name", e.target.value)} aria-invalid={Boolean(errors.name) || undefined} />
              </Field>
              <div className="pulse-review-row-2">
                <Field id={`${fieldId}-amount`} label="Price" error={errors.amountInMinorUnits} missing={missing.has("amountInMinorUnits")} meta={metaFor("amountInMinorUnits")}>
                  <input id={`${fieldId}-amount`} className="pulse-input pulse-tabular" inputMode="decimal" value={form.amount} onChange={(e) => set("amount", e.target.value)} aria-invalid={Boolean(errors.amountInMinorUnits) || undefined} />
                </Field>
                <Field id={`${fieldId}-currency`} label="Currency" error={errors.currency} missing={missing.has("currency")}>
                  <select id={`${fieldId}-currency`} className="pulse-input" value={form.currency} onChange={(e) => set("currency", e.target.value as "THB" | "USD")}>
                    <option value="THB">THB</option>
                    <option value="USD">USD</option>
                  </select>
                </Field>
              </div>
              <div className="pulse-review-row-2">
                <Field id={`${fieldId}-cycle`} label="Billing cycle" error={errors.cycle} missing={missing.has("cycle")} hint={candidate.cycleSource === "inferred" ? "Estimated from payment dates" : undefined} meta={metaFor("cycle")}>
                  <select id={`${fieldId}-cycle`} className="pulse-input" value={form.cycle} onChange={(e) => set("cycle", e.target.value as DiscoveryCycle | "")} aria-invalid={Boolean(errors.cycle) || undefined}>
                    <option value="">Choose…</option>
                    {DISCOVERY_CYCLES.map((c) => <option key={c} value={c}>{CYCLE_LABELS[c]}</option>)}
                  </select>
                </Field>
                {(form.cycle === "every_n_months" || form.cycle === "every_n_years") && (
                  <Field id={`${fieldId}-interval`} label={form.cycle === "every_n_months" ? "Months between renewals" : "Years between renewals"} error={errors.cycleInterval}>
                    <input id={`${fieldId}-interval`} className="pulse-input pulse-tabular" type="number" min={2} max={120} value={form.cycleInterval} onChange={(e) => set("cycleInterval", e.target.value)} />
                  </Field>
                )}
              </div>
              <Field id={`${fieldId}-account`} label="Billing account (optional)" error={errors.billingAccount}>
                <input id={`${fieldId}-account`} className="pulse-input" value={form.billingAccount} onChange={(e) => set("billingAccount", e.target.value)} />
              </Field>
              <Field id={`${fieldId}-renewal`} label="Renewal date" error={errors.renewalDate} missing={missing.has("renewalDate")} hint={candidate.renewalDateSource === "estimated" && form.renewalDate === candidate.renewalDate ? "Estimate: latest payment plus one billing cycle" : undefined}>
                <input id={`${fieldId}-renewal`} className="pulse-input pulse-tabular" type="date" value={form.renewalDate} disabled={form.renewalUnknown} onChange={(e) => set("renewalDate", e.target.value)} aria-invalid={Boolean(errors.renewalDate) || undefined} />
              </Field>
              <label className="pulse-check-row">
                <input type="checkbox" checked={form.renewalUnknown} onChange={(e) => set("renewalUnknown", e.target.checked)} />
                <span>I don’t know the renewal date yet. Reminders wait until I add one.</span>
              </label>
            </div>
          ) : (
            <dl className="pulse-compare">
              <div><dt>Price</dt><dd>{candidate.amountInMinorUnits !== null && candidate.currency ? billMoney(candidate.amountInMinorUnits, candidate.currency) : <Missing />}</dd></div>
              <div><dt>Billing cycle</dt><dd>{candidate.cycle ? <>{cycleLabel(candidate.cycle, candidate.cycleInterval)}{candidate.cycleSource === "inferred" && <span className="pulse-badge pulse-badge-soft">Estimated</span>}</> : <Missing />}</dd></div>
              <div><dt>Latest payment</dt><dd>{candidate.latestPaidOn ? billDate(candidate.latestPaidOn) : "Not on the evidence"}</dd></div>
              <div><dt>Renewal date</dt><dd>{candidate.renewalDate ? <>{billDate(candidate.renewalDate)}{candidate.renewalDateSource === "estimated" && <span className="pulse-badge pulse-badge-soft">Estimate</span>}</> : <Missing />}</dd></div>
              {candidate.trialEndDate && <div><dt>Trial ends</dt><dd>{billDate(candidate.trialEndDate)}</dd></div>}
            </dl>
          )}
          {candidate.match && mode !== "link" && (
            <p className="pulse-ocr-guardrail" role="note">
              <WarningCircleIcon size={14} aria-hidden="true" /> This may be {candidate.match.name} you already track.{" "}
              {candidate.match.reason} You can link it instead of adding another subscription.
            </p>
          )}
        </section>
      )}

      {mode === "link" && (
        <section className="pulse-card" aria-label="Link to an existing subscription">
          <label className="pulse-field" htmlFor={`${fieldId}-target`}>
            <span>Your subscription</span>
            <select id={`${fieldId}-target`} className="pulse-input" value={linkTarget} onChange={(e) => { setLinkTarget(e.target.value); setMove(null); }}>
              {(bills ?? []).map((b) => <option key={b.id} value={b.id}>{b.name} · {billMoney(b.amountInMinorUnits, b.currency)}</option>)}
            </select>
          </label>
          {linkBill && (
            <table className="pulse-compare-table">
              <caption className="sr">Side-by-side comparison</caption>
              <thead><tr><th scope="col"></th><th scope="col">Found</th><th scope="col">Your subscription</th></tr></thead>
              <tbody>
                <tr><th scope="row">Service</th><td>{candidate.serviceName ?? "Unknown"}</td><td>{linkBill.name}</td></tr>
                <tr><th scope="row">Price</th><td>{candidate.amountInMinorUnits !== null && candidate.currency ? billMoney(candidate.amountInMinorUnits, candidate.currency) : "Unknown"}</td><td>{billMoney(linkBill.amountInMinorUnits, linkBill.currency)}</td></tr>
                <tr><th scope="row">Cycle</th><td>{cycleLabel(candidate.cycle, candidate.cycleInterval)}</td><td>{CYCLE_LABELS[linkBill.cycle as DiscoveryCycle] ?? linkBill.cycle}</td></tr>
                <tr><th scope="row">Account</th><td>{candidate.billingAccount ?? "Not shown"}</td><td>{(linkBill as { billingAccount?: string | null }).billingAccount ?? "Not set"}</td></tr>
                <tr><th scope="row">Next date</th><td>{candidate.renewalDate ? billDate(candidate.renewalDate) : "Unknown"}</td><td>{linkBill.nextBillingDate ? billDate(linkBill.nextBillingDate) : "Not set"}</td></tr>
              </tbody>
            </table>
          )}
          <p className="pulse-section-sub">Linking attaches the receipts and emails and records their payments once. Your subscription’s price and dates stay as they are.</p>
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
          <legend>Why dismiss it?</legend>
          {(Object.keys(DISMISS_LABELS) as DismissReason[]).map((reason) => (
            <label key={reason} className="pulse-check-row">
              <input type="radio" name={`${fieldId}-dismiss`} value={reason} checked={dismissReason === reason} onChange={() => setDismissReason(reason)} />
              <span><strong>{DISMISS_LABELS[reason].title}</strong><br />{DISMISS_LABELS[reason].detail}</span>
            </label>
          ))}
          <p className="pulse-section-sub">Dismissing only changes what WhatSubb tracks. Your agreement with the provider stays as it is; cancel with them directly if you want to stop paying.</p>
        </fieldset>
      )}

      {mode === "duplicate" && (
        <section className="pulse-card" role="alert" aria-label="Possible duplicate">
          <p className="pulse-detail-lead">You may already track this. Link the evidence to it, or confirm that this is a separate contract.</p>
          <ul className="pulse-review-list">
            {duplicates.map((d) => (
              <li key={d.subscriptionId} className="pulse-dup-row">
                <span>{d.name} · {billMoney(d.amountInMinorUnits, d.currency)}{d.billingAccount ? ` · ${d.billingAccount}` : ""}</span>
                <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-dark" disabled={busy} onClick={() => void submitLink(d.subscriptionId)}>Link to this</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {candidate.evidence && candidate.evidence.length > 0 && (
        <details className="pulse-card pulse-evidence" open={candidate.evidence.length <= 3}>
          <summary>Evidence ({candidate.evidence.length})</summary>
          <ul>
            {candidate.evidence.map((e) => (
              <li key={e.id}>
                {e.sourceKind === "ocr" ? <ReceiptIcon size={15} aria-hidden="true" /> : <EnvelopeSimpleIcon size={15} aria-hidden="true" />}
                <span>
                  {e.label}
                  {e.occurredOn ? ` · ${billDate(e.occurredOn)}` : ""}
                  {e.amountInMinorUnits !== null && e.currency ? ` · ${billMoney(e.amountInMinorUnits, e.currency)}` : ""}
                  {e.countedAsPaymentOf ? " · same payment as another source, counted once" : ""}
                </span>
                {e.documentId && (
                  <a className="pulse-btn pulse-btn-sm pulse-btn-surface" href={documentContentUrl(e.documentId)} target="_blank" rel="noopener noreferrer">
                    <ArrowSquareOutIcon size={14} aria-hidden="true" /> Open receipt
                  </a>
                )}
                {e.emailMessageId && (
                  <a className="pulse-btn pulse-btn-sm pulse-btn-surface" href={gmailMessageUrl(e.emailMessageId)} target="_blank" rel="noopener noreferrer">
                    <ArrowSquareOutIcon size={14} aria-hidden="true" /> Open in Gmail
                  </a>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}

      {move && !resolved && (
        <section className="pulse-card" role="alert" aria-label="Move this bill?">
          <p className="pulse-detail-lead">
            {targetName(move.targetId)} is in {move.currentPlace}. Linking it to {chosenVehicle} moves it out of {move.currentPlace}.
          </p>
          <div className="pulse-candidate-actions">
            <button type="button" className="pulse-btn pulse-btn-dark" disabled={busy} onClick={() => void submitLink(move.targetId, "move")}>Move to {chosenVehicle} and link</button>
            <button type="button" className="pulse-btn pulse-btn-surface" disabled={busy} onClick={() => void submitLink(move.targetId, "keep")}>Keep in {move.currentPlace} and link</button>
          </div>
        </section>
      )}

      <p role="status" className={message ? "pulse-banner pulse-banner-alert" : "sr"}>{message}</p>

      {resolved ? (
        <p className="pulse-banner pulse-banner-notice">This item is already {candidate.state}.</p>
      ) : (
        <div className="pulse-candidate-actions">
          {candidate.kind === "price_change" ? (
            <>
              <button type="button" className="pulse-btn pulse-btn-accent" disabled={busy} onClick={() => void submitAcceptPrice()}>
                <CheckIcon size={16} weight="bold" aria-hidden="true" /> <ActionLabel idle="Accept new price" busy="Saving…" isBusy={busy} />
              </button>
              <button type="button" className="pulse-btn pulse-btn-surface" disabled={busy} onClick={() => void submitDismiss("evidence")}>Keep current price</button>
            </>
          ) : mode === "link" ? (
            <>
              <button type="button" className="pulse-btn pulse-btn-accent" disabled={busy || !linkTarget} onClick={() => void submitLink()}>
                <LinkIcon size={16} aria-hidden="true" /> <ActionLabel idle="Link evidence" busy="Linking…" isBusy={busy} />
              </button>
              <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => setMode("view")}>Cancel</button>
            </>
          ) : mode === "dismiss" ? (
            <>
              <button type="button" className="pulse-btn pulse-btn-dark" disabled={busy} onClick={() => void submitDismiss(dismissReason)}>
                <ActionLabel idle="Dismiss" busy="Dismissing…" isBusy={busy} />
              </button>
              <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => setMode("view")}>Cancel</button>
            </>
          ) : mode === "duplicate" ? (
            <>
              <button type="button" className="pulse-btn pulse-btn-surface" disabled={busy} onClick={() => void submitConfirm(true)}>It’s a separate contract</button>
              <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => setMode("view")}>Cancel</button>
            </>
          ) : (
            <>
              <button type="button" className="pulse-btn pulse-btn-accent" disabled={busy} onClick={() => void submitConfirm()}>
                <CheckIcon size={16} weight="bold" aria-hidden="true" /> <ActionLabel idle={mode === "edit" ? "Save & confirm" : "Confirm"} busy="Saving…" isBusy={busy} />
              </button>
              {mode !== "edit" && (
                <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => setMode("edit")}>
                  <PencilSimpleIcon size={15} aria-hidden="true" /> Edit &amp; Confirm
                </button>
              )}
              <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => setMode("link")}>
                <LinkIcon size={15} aria-hidden="true" /> Link Existing
              </button>
              <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => setMode("dismiss")}>Dismiss</button>
            </>
          )}
          <button type="button" className="pulse-btn pulse-btn-ghost" onClick={() => onDone("Saved for later. It stays in Pending Review.")}>Review later</button>
        </div>
      )}
    </div>
  );
}

function Missing() {
  return <span className="pulse-badge pulse-badge-warn">Missing</span>;
}

const UNCERTAINTY_REASONS: Record<string, string> = {
  low_confidence: "The scan was hard to read here.",
  missing_evidence: "No supporting text was found on the receipt.",
};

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
  const needsCheck = Boolean(meta?.uncertain);
  return (
    <div className="pulse-ocr-field-wrap" data-uncertain={missing || needsCheck || Boolean(error) || undefined}>
      <label className="pulse-field" htmlFor={id}>
        <span>
          {label}
          {missing && <span className="pulse-badge pulse-badge-warn">Not found</span>}
          {needsCheck && <span className="pulse-badge pulse-badge-warn">Needs check</span>}
        </span>
      </label>
      {children}
      {needsCheck && (
        <p className="pulse-section-sub">
          {UNCERTAINTY_REASONS[meta?.uncertaintyReason ?? ""] ?? "Check this value against the receipt."}
          {typeof meta?.confidence === "number" && meta.confidence > 0 ? ` Read with ${Math.round(meta.confidence * 100)}% confidence.` : ""}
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
  const ref = useRef<HTMLDialogElement>(null);
  const result = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className="pulse-dialog pulse-center"
      aria-label="Review scanned receipt"
      onClose={() => onClose(result.current)}
    >
      <div className="pulse-dialog-sheet pulse-center-sheet">
        <CandidateReview
          candidateId={candidateId}
          backLabel="Close"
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
