"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftIcon,
  ArrowSquareOutIcon,
  CheckIcon,
  QuotesIcon,
  WarningCircleIcon,
  XIcon,
} from "@phosphor-icons/react";
import {
  BILL_CATEGORIES,
  BILLING_CYCLES,
  formatMinorUnits,
  type BillCategory,
  type BillingCycle,
} from "../lib/bills";
import { billCategoryLabel } from "../lib/dashboard";
import {
  suggestCategoryFromDocumentType,
  type ExtractionFieldKey,
  type ValidatedFieldMeta,
} from "../lib/receipt-ocr";
import {
  documentContentUrl,
  submitCandidateDecision,
  type ReceiptCandidate,
} from "../lib/receipts-api";
import { ApiError, type ApiSubscriptionRow, type TrackerBill } from "../lib/tracker-api";
import { ActionLabel, prefersReducedMotion } from "./loading-ui";

const CYCLE_LABELS: Record<BillingCycle, string> = {
  monthly: "Monthly",
  annual: "Yearly",
  weekly: "Weekly",
  every_n_months: "Every N months",
  every_n_years: "Every N years",
  installments: "Installments",
  variable: "Variable",
  custom_dates: "Custom dates",
  one_time: "One-time",
};

const DOC_TYPE_LABELS: Record<string, string> = {
  receipt: "Receipt",
  insurance_policy: "Insurance policy",
  vehicle_tax: "Vehicle tax",
  other: "Document",
};

function FieldEvidence({
  meta,
  emptyLabel,
}: {
  meta?: ValidatedFieldMeta;
  emptyLabel?: string;
}) {
  if (!meta) return null;
  const pct = meta.confidence > 0 ? `${Math.round(meta.confidence * 100)}%` : null;

  return (
    <div className="pulse-ocr-field-meta">
      <div className="pulse-ocr-field-badges">
        {meta.uncertain && (
          <span className="pulse-badge pulse-badge-warn" data-uncertain="true">
            <WarningCircleIcon size={12} weight="bold" aria-hidden="true" />
            Needs check
          </span>
        )}
        {pct && (
          <span className="pulse-badge pulse-badge-soft pulse-tabular">
            {pct} confidence
          </span>
        )}
        {!pct && !meta.uncertain && emptyLabel && (
          <span className="pulse-ocr-empty-note">{emptyLabel}</span>
        )}
      </div>
      {meta.evidence && (
        <p className="pulse-ocr-quote">
          <QuotesIcon size={12} aria-hidden="true" />
          <span>{meta.evidence}</span>
        </p>
      )}
    </div>
  );
}

export function ReceiptReviewDialog({
  candidate,
  bills,
  onClose,
  onDecided,
}: {
  candidate: ReceiptCandidate;
  bills: readonly TrackerBill[];
  onClose: () => void;
  onDecided: (result: {
    action: "create" | "update" | "skip";
    candidate: ReceiptCandidate;
    subscription: ApiSubscriptionRow | null;
    paymentRecorded: boolean;
  }) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const fieldRefs = useRef<Partial<Record<ExtractionFieldKey, HTMLInputElement | HTMLSelectElement | null>>>({});

  const defaultMatch = candidate.suggestedMatches[0] ?? null;
  const [action, setAction] = useState<"create" | "update" | "skip">(
    defaultMatch ? "update" : "create",
  );
  const [targetBillId, setTargetBillId] = useState<string>(
    defaultMatch?.subscriptionId ?? bills[0]?.id ?? "",
  );

  // Editable fields — missing fields stay empty (never guessed!)
  const [name, setName] = useState(candidate.extracted.name ?? "");
  const [amountInput, setAmountInput] = useState(
    candidate.extracted.amountInMinorUnits !== null
      ? (candidate.extracted.amountInMinorUnits / 100).toFixed(2)
      : "",
  );
  const [currency, setCurrency] = useState<"THB" | "USD">(
    candidate.extracted.currency ?? "THB",
  );
  const [cycle, setCycle] = useState<BillingCycle>(
    candidate.extracted.cycle ?? "monthly",
  );
  const [cycleInterval, setCycleInterval] = useState<string>(
    candidate.extracted.cycleInterval ? String(candidate.extracted.cycleInterval) : "3",
  );
  const [category, setCategory] = useState<BillCategory>(
    suggestCategoryFromDocumentType(candidate.documentType),
  );
  // C-31: dueDate starts strictly from extracted.dueDate — NEVER copied from paidDate!
  const [dueDate, setDueDate] = useState(candidate.extracted.dueDate ?? "");
  const [paidDate, setPaidDate] = useState(candidate.extracted.paidDate ?? "");
  const [recordPayment, setRecordPayment] = useState(Boolean(candidate.extracted.paidDate));
  const [trialEndDate, setTrialEndDate] = useState(candidate.extracted.trialEndDate ?? "");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const dialog = dialogRef.current;
    const sheet = sheetRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
    // M12: focus the first field needing review when opening the review dialog
    const reviewOrder: ExtractionFieldKey[] = [
      "name",
      "amountInMinorUnits",
      "currency",
      "cycle",
      "dueDate",
      "paidDate",
      "trialEndDate",
    ];
    const firstUncertain = reviewOrder.find((key) => candidate.fieldsMeta[key]?.uncertain);
    if (firstUncertain) {
      fieldRefs.current[firstUncertain]?.focus();
    }
    if (sheet && !prefersReducedMotion()) {
      const anim = sheet.animate(
        [
          { transform: "translateY(10px)", opacity: 0.45 },
          { transform: "none", opacity: 1 },
        ],
        { duration: 150, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
      return () => anim.cancel();
    }
  }, [candidate.fieldsMeta]);

  const selectedTargetBill = useMemo(
    () => bills.find((b) => b.id === targetBillId) ?? null,
    [bills, targetBillId],
  );

  const uncertainCount = useMemo(() => {
    const keys: ExtractionFieldKey[] = [
      "name",
      "amountInMinorUnits",
      "currency",
      "cycle",
      "dueDate",
      "paidDate",
      "trialEndDate",
    ];
    return keys.filter((k) => candidate.fieldsMeta[k]?.uncertain).length;
  }, [candidate.fieldsMeta]);

  async function handleConfirm(event: React.FormEvent) {
    event.preventDefault();
    setError("");

    if (action === "skip") {
      setSubmitting(true);
      try {
        const res = await submitCandidateDecision(candidate.id, {
          action: "skip",
          candidateVersion: candidate.version,
        });
        dialogRef.current?.close();
        onDecided({ action: "skip", ...res });
      } catch (err) {
        setError(
          err instanceof ApiError && err.message
            ? err.message
            : "Couldn’t skip this receipt. Try again.",
        );
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!name.trim()) {
      setError("Enter a bill name before saving.");
      return;
    }
    const parsedAmount = Number(amountInput);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError("Enter a valid positive amount.");
      return;
    }
    const amountInMinorUnits = Math.round(parsedAmount * 100);

    if (action === "update" && !selectedTargetBill) {
      setError("Choose an existing bill to update.");
      return;
    }

    const parsedInterval =
      cycle === "every_n_months" || cycle === "every_n_years"
        ? Number(cycleInterval)
        : null;
    if (
      parsedInterval !== null &&
      (!Number.isSafeInteger(parsedInterval) || parsedInterval < 2)
    ) {
      setError("Enter an interval of at least 2.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await submitCandidateDecision(candidate.id, {
        action,
        candidateVersion: candidate.version,
        ...(action === "update" && selectedTargetBill
          ? {
              targetSubscriptionId: selectedTargetBill.id,
              targetSubscriptionVersion: selectedTargetBill.version ?? 1,
            }
          : {}),
        fields: {
          name: name.trim(),
          amountInMinorUnits,
          currency,
          cycle,
          category,
          nextBillingDate: dueDate.trim() || null,
          trialEndDate: trialEndDate.trim() || null,
          cycleInterval: parsedInterval,
          recordPayment: Boolean(recordPayment && paidDate.trim()),
          paidOn: paidDate.trim() || null,
        },
      });
      dialogRef.current?.close();
      onDecided({ action, ...res });
    } catch (err) {
      if (err instanceof ApiError && err.status === 412) {
        setError("This bill or receipt changed elsewhere. Close and reload to continue.");
      } else if (err instanceof ApiError && err.message && !err.message.startsWith("HTTP ")) {
        setError(err.message);
      } else {
        setError("Couldn’t save your changes. Check the fields and try again.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="pulse-dialog"
      aria-labelledby="receipt-review-title"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) dialogRef.current?.close();
      }}
    >
      <div ref={sheetRef} className="pulse-dialog-sheet">
        <div className="pulse-dialog-bar">
          <button
            type="button"
            className="pulse-btn pulse-btn-sm pulse-btn-surface"
            onClick={() => dialogRef.current?.close()}
          >
            <ArrowLeftIcon size={15} aria-hidden="true" />
            Back
          </button>
          <div style={{ display: "flex", gap: 8 }}>
            <a
              href={documentContentUrl(candidate.documentId)}
              target="_blank"
              rel="noopener noreferrer"
              className="pulse-btn pulse-btn-sm pulse-btn-surface"
            >
              <ArrowSquareOutIcon size={15} aria-hidden="true" />
              Open file
            </a>
            <button
              type="button"
              className="pulse-btn-icon"
              aria-label="Close review"
              onClick={() => dialogRef.current?.close()}
            >
              <XIcon size={17} aria-hidden="true" />
            </button>
          </div>
        </div>

        <form className="pulse-card" onSubmit={(e) => void handleConfirm(e)}>
          <div className="pulse-review-head">
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 6 }}>
              <span className="pulse-badge pulse-badge-lime">Ready to review</span>
              {candidate.documentType && (
                <span className="pulse-badge pulse-badge-soft">
                  {DOC_TYPE_LABELS[candidate.documentType] ?? "Document"}
                </span>
              )}
              {uncertainCount > 0 && (
                <span className="pulse-badge pulse-badge-warn">
                  {uncertainCount} {uncertainCount === 1 ? "field needs" : "fields need"} check
                </span>
              )}
            </div>
            <h2 id="receipt-review-title" className="pulse-detail-heading">
              Review extracted bill
            </h2>
            <p className="pulse-section-sub">
              {candidate.documentFilename} · Nothing is saved or changed until you confirm.
            </p>
          </div>

          {/* Action chooser: create / update / skip */}
          <fieldset className="pulse-review-action-group">
            <legend className="pulse-eyebrow-label" style={{ marginTop: 0 }}>
              Choose what to do
            </legend>
            <div className="pulse-review-seg" role="radiogroup" aria-label="Review action">
              <button
                type="button"
                role="radio"
                aria-checked={action === "create"}
                className="pulse-review-seg-btn"
                data-active={action === "create" || undefined}
                onClick={() => setAction("create")}
              >
                Create new bill
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={action === "update"}
                className="pulse-review-seg-btn"
                data-active={action === "update" || undefined}
                disabled={bills.length === 0}
                onClick={() => setAction("update")}
              >
                Update existing
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={action === "skip"}
                className="pulse-review-seg-btn"
                data-active={action === "skip" || undefined}
                onClick={() => setAction("skip")}
              >
                Skip
              </button>
            </div>
          </fieldset>

          {action === "update" && bills.length > 0 && (
            <div className="pulse-review-match-box">
              {candidate.suggestedMatches.length > 0 && (
                <div style={{ marginBottom: 8 }}>
                  <span className="pulse-eyebrow-label" style={{ marginTop: 0 }}>
                    Suggested matches
                  </span>
                  <div className="pulse-match-chips">
                    {candidate.suggestedMatches.map((match) => (
                      <button
                        key={match.subscriptionId}
                        type="button"
                        className="pulse-match-chip"
                        data-selected={targetBillId === match.subscriptionId || undefined}
                        onClick={() => setTargetBillId(match.subscriptionId)}
                      >
                        <strong>{match.name}</strong>
                        <span>
                          {formatMinorUnits(match.amountInMinorUnits, match.currency)} ·{" "}
                          {match.reasons.join(", ")}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <label className="pulse-field">
                <span>Bill to update</span>
                <select
                  className="pulse-select"
                  value={targetBillId}
                  onChange={(e) => setTargetBillId(e.target.value)}
                >
                  {bills.map((bill) => (
                    <option key={bill.id} value={bill.id}>
                      {bill.name} ({formatMinorUnits(bill.amountInMinorUnits, bill.currency)})
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}

          {action !== "skip" && (
            <div className="pulse-review-fields">
              <div
                className="pulse-ocr-field-wrap"
                data-uncertain={candidate.fieldsMeta.name?.uncertain || undefined}
              >
                <label className="pulse-field">
                  <span>Bill or service name</span>
                  <input
                    ref={(el) => {
                      fieldRefs.current.name = el;
                    }}
                    className="pulse-input"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Not found — enter name"
                    required
                  />
                </label>
                <FieldEvidence
                  meta={candidate.fieldsMeta.name}
                  emptyLabel="Not found in document — left empty"
                />
              </div>

              <div className="pulse-review-row-2">
                <div
                  className="pulse-ocr-field-wrap"
                  data-uncertain={
                    candidate.fieldsMeta.amountInMinorUnits?.uncertain || undefined
                  }
                >
                  <label className="pulse-field">
                    <span>Amount</span>
                    <input
                      ref={(el) => {
                        fieldRefs.current.amountInMinorUnits = el;
                      }}
                      className="pulse-input pulse-tabular"
                      type="number"
                      min="0.01"
                      step="0.01"
                      value={amountInput}
                      onChange={(e) => setAmountInput(e.target.value)}
                      placeholder="0.00"
                      required
                    />
                  </label>
                  <FieldEvidence
                    meta={candidate.fieldsMeta.amountInMinorUnits}
                    emptyLabel="Amount not found"
                  />
                </div>

                <div
                  className="pulse-ocr-field-wrap"
                  data-uncertain={candidate.fieldsMeta.currency?.uncertain || undefined}
                >
                  <label className="pulse-field">
                    <span>Currency</span>
                    <select
                      ref={(el) => {
                        fieldRefs.current.currency = el;
                      }}
                      className="pulse-select"
                      value={currency}
                      onChange={(e) => setCurrency(e.target.value as "THB" | "USD")}
                    >
                      <option value="THB">THB (฿)</option>
                      <option value="USD">USD ($)</option>
                    </select>
                  </label>
                  <FieldEvidence
                    meta={candidate.fieldsMeta.currency}
                    emptyLabel="Currency not found — defaulted to THB"
                  />
                </div>
              </div>

              <div className="pulse-review-row-2">
                <div
                  className="pulse-ocr-field-wrap"
                  data-uncertain={candidate.fieldsMeta.cycle?.uncertain || undefined}
                >
                  <label className="pulse-field">
                    <span>Billing cycle</span>
                    <select
                      ref={(el) => {
                        fieldRefs.current.cycle = el;
                      }}
                      className="pulse-select"
                      value={cycle}
                      onChange={(e) => setCycle(e.target.value as BillingCycle)}
                    >
                      {BILLING_CYCLES.filter(
                        (c) => c !== "custom_dates" && c !== "installments",
                      ).map((c) => (
                        <option key={c} value={c}>
                          {CYCLE_LABELS[c]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <FieldEvidence
                    meta={candidate.fieldsMeta.cycle}
                    emptyLabel="Cycle not found — choose manually"
                  />
                </div>

                <div className="pulse-ocr-field-wrap">
                  <label className="pulse-field">
                    <span>Category</span>
                    <select
                      className="pulse-select"
                      value={category}
                      onChange={(e) => setCategory(e.target.value as BillCategory)}
                    >
                      {BILL_CATEGORIES.map((slug) => (
                        <option key={slug} value={slug}>
                          {billCategoryLabel(slug)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>

              {(cycle === "every_n_months" || cycle === "every_n_years") && (
                <div className="pulse-ocr-field-wrap">
                  <label className="pulse-field">
                    <span>
                      Every how many {cycle === "every_n_months" ? "months" : "years"}?
                    </span>
                    <input
                      className="pulse-input pulse-tabular"
                      type="number"
                      min="2"
                      max="120"
                      value={cycleInterval}
                      onChange={(e) => setCycleInterval(e.target.value)}
                    />
                  </label>
                </div>
              )}

              {/* C-31: Due date vs Paid date strictly separated */}
              <div className="pulse-review-row-2">
                <div
                  className="pulse-ocr-field-wrap"
                  data-uncertain={candidate.fieldsMeta.dueDate?.uncertain || undefined}
                >
                  <label className="pulse-field">
                    <span>Next due date</span>
                    <input
                      ref={(el) => {
                        fieldRefs.current.dueDate = el;
                      }}
                      className="pulse-input pulse-tabular"
                      type="date"
                      value={dueDate}
                      onChange={(e) => setDueDate(e.target.value)}
                    />
                  </label>
                  <FieldEvidence
                    meta={candidate.fieldsMeta.dueDate}
                    emptyLabel="Not found in document — left empty"
                  />
                </div>

                <div
                  className="pulse-ocr-field-wrap"
                  data-uncertain={candidate.fieldsMeta.paidDate?.uncertain || undefined}
                >
                  <label className="pulse-field">
                    <span>Paid date (separate)</span>
                    <input
                      ref={(el) => {
                        fieldRefs.current.paidDate = el;
                      }}
                      className="pulse-input pulse-tabular"
                      type="date"
                      value={paidDate}
                      onChange={(e) => setPaidDate(e.target.value)}
                    />
                  </label>
                  <FieldEvidence
                    meta={candidate.fieldsMeta.paidDate}
                    emptyLabel="No payment date found"
                  />
                </div>
              </div>

              {paidDate && !dueDate && (
                <p role="note" className="pulse-ocr-guardrail">
                  A paid date ({paidDate}) was found without a next due date. Next due date
                  stays empty so a paid date never becomes the next due date on its own.
                </p>
              )}

              {paidDate && (
                <label className="pulse-check-row">
                  <input
                    type="checkbox"
                    checked={recordPayment}
                    onChange={(e) => setRecordPayment(e.target.checked)}
                  />
                  <span>Record payment on {paidDate} in payment history</span>
                </label>
              )}

              {(trialEndDate || candidate.fieldsMeta.trialEndDate?.uncertain) && (
                <div
                  className="pulse-ocr-field-wrap"
                  data-uncertain={candidate.fieldsMeta.trialEndDate?.uncertain || undefined}
                >
                  <label className="pulse-field">
                    <span>Free trial end date</span>
                    <input
                      ref={(el) => {
                        fieldRefs.current.trialEndDate = el;
                      }}
                      className="pulse-input pulse-tabular"
                      type="date"
                      value={trialEndDate}
                      onChange={(e) => setTrialEndDate(e.target.value)}
                    />
                  </label>
                  <FieldEvidence meta={candidate.fieldsMeta.trialEndDate} />
                </div>
              )}
            </div>
          )}

          {action === "skip" && (
            <p className="pulse-section-sub" style={{ margin: "12px 0" }}>
              Skipping leaves your existing bills untouched. The file remains attached in your
              receipt inbox until you delete it.
            </p>
          )}

          {error && (
            <p role="alert" className="pulse-banner pulse-banner-alert" style={{ marginTop: 12 }}>
              {error}
            </p>
          )}

          <div className="pulse-detail-actions" style={{ marginTop: 16 }}>
            <button
              type="submit"
              className={
                action === "skip"
                  ? "pulse-btn pulse-btn-surface pulse-btn-full"
                  : "pulse-btn pulse-btn-accent pulse-btn-full"
              }
              disabled={submitting}
            >
              <CheckIcon size={16} weight="bold" aria-hidden="true" />
              <ActionLabel
                idle={
                  action === "create"
                    ? "Confirm & create bill"
                    : action === "update"
                      ? "Confirm & update bill"
                      : "Skip this receipt"
                }
                busy="Saving…"
                isBusy={submitting}
              />
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
