"use client";
import { useState, type FormEvent, type RefObject } from "react";
import { PlusIcon, TrashIcon } from "@phosphor-icons/react";
import { BUNDLED_LOGOS } from "../lib/bill-logos";
import {
  BILL_CATEGORIES,
  DEFAULT_BILL_CATEGORY,
  customDatesTotalInMinorUnits,
  isValidMinorAmount,
  isValidStoredBill,
  maxBillAmount,
  maxCustomDueDates,
  maxCycleInterval,
  maxDayForMonth,
  maxInstallmentsTotal,
  money,
  normalizePublicDomain,
  roundHalfUpMinorUnits,
  trialEndsAfterBilling,
  type Bill,
  type BillCategory,
  type BillingCycle,
  type CustomDueDate,
} from "../lib/bills";
import { billCategoryLabel } from "../lib/dashboard";
import type { TrackerBill } from "../lib/tracker-api";
import { BillLogo } from "./bill-dashboard";

const CYCLE_OPTIONS: { value: BillingCycle; label: string }[] = [
  { value: "monthly", label: "Monthly" },
  { value: "annual", label: "Yearly" },
  { value: "weekly", label: "Weekly" },
  { value: "every_n_months", label: "Every N months" },
  { value: "every_n_years", label: "Every N years" },
  { value: "installments", label: "Installments (N payments)" },
  { value: "variable", label: "Variable (estimate)" },
  { value: "custom_dates", label: "Custom dates" },
  { value: "one_time", label: "One-time" },
];

const REMINDER_OFFSET_OPTIONS = [
  { value: 1, label: "1 day before" },
  { value: 3, label: "3 days before" },
  { value: 7, label: "7 days before" },
] as const;

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

type CustomDateDraft = {
  id: string;
  month: number;
  day: string;
  amount: string;
};

function formatMinorInput(minor?: number): string {
  if (minor === undefined) return "";
  const whole = Math.floor(minor / 100);
  const frac = minor % 100;
  return frac === 0 ? String(whole) : `${whole}.${String(frac).padStart(2, "0")}`;
}

function parseAmountToMinorUnits(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const [whole, frac = ""] = trimmed.split(".");
  const minor = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return isValidMinorAmount(minor) ? minor : null;
}

function initialRecentDrafts(editing: TrackerBill | null): [string, string, string] {
  const recent = editing?.variableRecentAmounts ?? [];
  return [
    formatMinorInput(recent[0]),
    formatMinorInput(recent[1]),
    formatMinorInput(recent[2]),
  ];
}

function initialCustomDrafts(editing: TrackerBill | null): CustomDateDraft[] {
  if (editing?.customDates?.length) {
    return editing.customDates.map((entry, index) => ({
      id: `existing-${index}`,
      month: entry.month,
      day: String(entry.day),
      amount: formatMinorInput(entry.amountInMinorUnits),
    }));
  }
  return [
    { id: "row-0", month: 5, day: "15", amount: "" },
    { id: "row-1", month: 11, day: "15", amount: "" },
  ];
}

function initialLogoMode(logo?: string | null): string {
  if (!logo) return "auto";
  if (logo.startsWith("domain:")) return "domain";
  if (logo.startsWith("si:")) return logo;
  return "auto";
}

export function BillForm({
  editing,
  busy,
  stale,
  error,
  nameInput,
  onError,
  onCancel,
  onSubmit,
}: {
  editing: TrackerBill | null;
  busy: boolean;
  stale: boolean;
  error: string;
  nameInput: RefObject<HTMLInputElement | null>;
  onError: (message: string) => void;
  onCancel: () => void;
  onSubmit: (item: Bill) => Promise<void>;
}) {
  const [name, setName] = useState(editing?.name ?? "");
  const [category, setCategory] = useState<BillCategory>(
    editing?.category ?? DEFAULT_BILL_CATEGORY,
  );
  const [currency, setCurrency] = useState<Bill["currency"]>(
    editing?.currency ?? "THB",
  );
  const [cycle, setCycle] = useState<BillingCycle>(editing?.cycle ?? "monthly");
  const [amount, setAmount] = useState(
    editing ? formatMinorInput(editing.amountInMinorUnits) : "",
  );
  const [nextBillingDate, setNextBillingDate] = useState(
    editing?.nextBillingDate ?? "",
  );
  const [trialEndDate, setTrialEndDate] = useState(editing?.trialEndDate ?? "");
  const [cycleInterval, setCycleInterval] = useState(
    String(editing?.cycleInterval ?? 3),
  );
  const [installmentsTotal, setInstallmentsTotal] = useState(
    String(editing?.installmentsTotal ?? 10),
  );
  const [installmentsPaid, setInstallmentsPaid] = useState(
    String(editing?.installmentsPaid ?? 0),
  );
  const [recentAmounts, setRecentAmounts] = useState<[string, string, string]>(() =>
    initialRecentDrafts(editing),
  );
  const [customRows, setCustomRows] = useState<CustomDateDraft[]>(() =>
    initialCustomDrafts(editing),
  );
  const [nextRowId, setNextRowId] = useState(2);

  // C-20 reminders
  const [remindersEnabled, setRemindersEnabled] = useState(
    editing?.remindersEnabled ?? true,
  );
  const [reminderDays, setReminderDays] = useState<number>(
    editing?.reminderOffsets?.[0] ?? 3,
  );

  // Tier-1 / Tier-2 logo picker
  const [logoMode, setLogoMode] = useState<string>(() =>
    initialLogoMode(editing?.logo),
  );
  const [logoDomain, setLogoDomain] = useState<string>(
    editing?.logo?.startsWith("domain:") ? editing.logo.slice(7) : "",
  );

  const normalizedDomain = logoDomain.trim()
    ? normalizePublicDomain(logoDomain.trim(), { allowTestTld: true })
    : null;
  const previewLogo: string | null =
    logoMode === "auto"
      ? null
      : logoMode === "domain"
        ? normalizedDomain
          ? `domain:${normalizedDomain}`
          : null
        : logoMode;

  function handleCycleChange(nextCycle: BillingCycle) {
    setCycle(nextCycle);
    if (nextCycle === "every_n_months" && (!cycleInterval || Number(cycleInterval) < 2)) {
      setCycleInterval("3");
    } else if (nextCycle === "every_n_years" && (!cycleInterval || Number(cycleInterval) < 2)) {
      setCycleInterval("2");
    }
    if (nextCycle === "one_time") {
      setTrialEndDate("");
    }
    onError("");
  }

  function updateRecent(index: 0 | 1 | 2, value: string) {
    setRecentAmounts((prev) => {
      const next: [string, string, string] = [prev[0], prev[1], prev[2]];
      next[index] = value;
      return next;
    });
  }

  function updateCustomRow(
    id: string,
    patch: Partial<Pick<CustomDateDraft, "month" | "day" | "amount">>,
  ) {
    setCustomRows((rows) =>
      rows.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    );
  }

  function addCustomRow() {
    if (customRows.length >= maxCustomDueDates) return;
    setCustomRows((rows) => [
      ...rows,
      { id: `row-${nextRowId}`, month: 1, day: "1", amount: "" },
    ]);
    setNextRowId((n) => n + 1);
  }

  function removeCustomRow(id: string) {
    setCustomRows((rows) => (rows.length > 1 ? rows.filter((r) => r.id !== id) : rows));
  }

  const parsedRecentPreview = recentAmounts
    .map((v) => (v.trim() ? parseAmountToMinorUnits(v) : null))
    .filter((v): v is number => v !== null);
  const variablePreviewAvg =
    parsedRecentPreview.length > 0
      ? roundHalfUpMinorUnits(
          parsedRecentPreview.reduce((sum, value) => sum + BigInt(value), BigInt(0)),
          BigInt(parsedRecentPreview.length),
        )
      : null;

  const customPreviewSum = customRows.reduce((sum, row) => {
    const minor = parseAmountToMinorUnits(row.amount);
    return minor ? sum + minor : sum;
  }, 0);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName || trimmedName.length > 120) {
      onError("Enter a bill name up to 120 characters.");
      return;
    }

    let resolvedLogo: string | null = null;
    if (logoMode === "domain") {
      const cleanHost = normalizePublicDomain(logoDomain.trim(), { allowTestTld: true });
      if (!cleanHost) {
        onError("Enter a valid public website domain (for example, mea.or.th).");
        return;
      }
      resolvedLogo = `domain:${cleanHost}`;
    } else if (logoMode.startsWith("si:")) {
      resolvedLogo = logoMode;
    }

    const effectiveNextBillingDate = cycle === "custom_dates" ? "" : nextBillingDate;
    const effectiveTrialEndDate = cycle === "one_time" ? "" : trialEndDate;

    const datesChanged =
      !editing ||
      effectiveNextBillingDate !== (editing.nextBillingDate ?? "") ||
      effectiveTrialEndDate !== (editing.trialEndDate ?? "");
    if (
      datesChanged &&
      trialEndsAfterBilling({
        trialEndDate: effectiveTrialEndDate,
        nextBillingDate: effectiveNextBillingDate,
      })
    ) {
      onError("Trial end date cannot be after the next billing date.");
      return;
    }

    let amountInMinorUnits: number | null = null;
    let extra: Partial<Bill> = {};

    if (cycle === "custom_dates") {
      const parsedDates: CustomDueDate[] = [];
      for (const row of customRows) {
        const day = Number(row.day);
        const minor = parseAmountToMinorUnits(row.amount);
        if (
          !Number.isSafeInteger(day) ||
          day < 1 ||
          day > maxDayForMonth(row.month) ||
          minor === null
        ) {
          onError("Check every custom payment date and amount.");
          return;
        }
        parsedDates.push({
          month: row.month,
          day,
          amountInMinorUnits: minor,
        });
      }
      const total = customDatesTotalInMinorUnits(parsedDates);
      if (!isValidMinorAmount(total)) {
        onError("Total custom dates amount exceeds the allowed limit.");
        return;
      }
      amountInMinorUnits = total;
      extra = { customDates: parsedDates };
    } else if (cycle === "variable") {
      const filledRecent: number[] = [];
      for (const raw of recentAmounts) {
        if (!raw.trim()) continue;
        const minor = parseAmountToMinorUnits(raw);
        if (minor === null) {
          onError("Check the recent bill amounts.");
          return;
        }
        filledRecent.push(minor);
      }
      const enteredAmount = amount.trim() ? parseAmountToMinorUnits(amount) : null;
      if (amount.trim() && enteredAmount === null) {
        onError("Check the bill name, amount, and dates before saving.");
        return;
      }
      if (filledRecent.length > 0) {
        const avg = roundHalfUpMinorUnits(
          filledRecent.reduce((sum, value) => sum + BigInt(value), BigInt(0)),
          BigInt(filledRecent.length),
        );
        amountInMinorUnits = enteredAmount ?? avg;
        extra = { variableRecentAmounts: filledRecent };
      } else {
        amountInMinorUnits = enteredAmount;
      }
    } else {
      amountInMinorUnits = parseAmountToMinorUnits(amount);
      if (cycle === "every_n_months" || cycle === "every_n_years") {
        const interval = Number(cycleInterval);
        if (
          !Number.isSafeInteger(interval) ||
          interval < 2 ||
          interval > maxCycleInterval
        ) {
          onError(`Enter a cycle interval between 2 and ${maxCycleInterval}.`);
          return;
        }
        extra = { cycleInterval: interval };
      } else if (cycle === "installments") {
        const total = Number(installmentsTotal);
        const paid = Number(installmentsPaid);
        if (
          !Number.isSafeInteger(total) ||
          total < 2 ||
          total > maxInstallmentsTotal ||
          !Number.isSafeInteger(paid) ||
          paid < 0 ||
          paid > total
        ) {
          onError("Check total installments and paid installments.");
          return;
        }
        extra = { installmentsTotal: total, installmentsPaid: paid };
      }
    }

    if (amountInMinorUnits === null) {
      onError("Check the bill name, amount, and dates before saving.");
      return;
    }

    const item: Bill = {
      id: editing?.id ?? crypto.randomUUID(),
      name: trimmedName,
      amountInMinorUnits,
      currency,
      cycle,
      category,
      logo: resolvedLogo,
      remindersEnabled,
      reminderOffsets: [reminderDays],
      nextBillingDate: effectiveNextBillingDate,
      ...(effectiveTrialEndDate ? { trialEndDate: effectiveTrialEndDate } : {}),
      ...extra,
    };

    if (!isValidStoredBill(item)) {
      onError("Check the bill name, amount, and dates before saving.");
      return;
    }

    await onSubmit(item);
  }

  return (
    <form className="manual desk-form" onSubmit={handleSubmit}>
      <div className="desk-form-head">
        <h3>{editing ? "Edit bill" : "Add bill"}</h3>
        <p>Amounts are stored in exact minor units and never mixed across currencies.</p>
      </div>
      <label>
        Bill name
        <input
          name="name"
          ref={nameInput}
          maxLength={120}
          required
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label>
        Category
        <select
          name="category"
          value={category}
          onChange={(event) => setCategory(event.target.value as BillCategory)}
        >
          {BILL_CATEGORIES.map((slug) => (
            <option key={slug} value={slug}>
              {billCategoryLabel(slug)}
            </option>
          ))}
        </select>
      </label>
      <label>
        Billing cycle
        <select
          name="cycle"
          value={cycle}
          onChange={(event) => handleCycleChange(event.target.value as BillingCycle)}
        >
          {CYCLE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      {cycle !== "custom_dates" && (
        <label>
          {cycle === "installments"
            ? "Amount per bill (per installment)"
            : cycle === "variable"
              ? "Amount per bill (estimate)"
              : cycle === "one_time"
                ? "Amount per bill (one-time)"
                : "Amount per bill"}
          <input
            name="amount"
            type="number"
            min=".01"
            max={maxBillAmount}
            step=".01"
            required={cycle !== "variable" || parsedRecentPreview.length === 0}
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
          />
        </label>
      )}
      <label>
        Currency
        <select
          name="currency"
          value={currency}
          onChange={(event) => setCurrency(event.target.value as Bill["currency"])}
        >
          <option value="THB">THB</option>
          <option value="USD">USD</option>
        </select>
      </label>

      {(cycle === "every_n_months" || cycle === "every_n_years") && (
        <label>
          {cycle === "every_n_months" ? "Every how many months (N)" : "Every how many years (N)"}
          <input
            name="cycleInterval"
            type="number"
            min={2}
            max={maxCycleInterval}
            step={1}
            required
            value={cycleInterval}
            onChange={(event) => setCycleInterval(event.target.value)}
          />
        </label>
      )}

      {cycle === "installments" && (
        <>
          <label>
            Total installments
            <input
              name="installmentsTotal"
              type="number"
              min={2}
              max={maxInstallmentsTotal}
              step={1}
              required
              value={installmentsTotal}
              onChange={(event) => setInstallmentsTotal(event.target.value)}
            />
          </label>
          <label>
            Installments paid
            <input
              name="installmentsPaid"
              type="number"
              min={0}
              max={Math.max(0, Number(installmentsTotal) || maxInstallmentsTotal)}
              step={1}
              required
              value={installmentsPaid}
              onChange={(event) => setInstallmentsPaid(event.target.value)}
            />
          </label>
        </>
      )}

      {cycle === "variable" && (
        <fieldset className="formSection">
          <legend>Last 3 bills (optional · averaged as your estimate)</legend>
          <div className="variableGrid">
            {([0, 1, 2] as const).map((idx) => (
              <label key={idx}>
                Recent bill {idx + 1}
                <input
                  name={`variableRecent${idx + 1}`}
                  type="number"
                  min=".01"
                  max={maxBillAmount}
                  step=".01"
                  value={recentAmounts[idx]}
                  onChange={(event) => updateRecent(idx, event.target.value)}
                />
              </label>
            ))}
          </div>
          {variablePreviewAvg !== null && (
            <small className="formHint">
              Estimate from {parsedRecentPreview.length} recent{" "}
              {parsedRecentPreview.length === 1 ? "bill" : "bills"}:{" "}
              {money(variablePreviewAvg / 100, currency)}/mo
            </small>
          )}
        </fieldset>
      )}

      {cycle === "custom_dates" && (
        <fieldset className="formSection">
          <legend>Custom yearly dates & amounts</legend>
          <div className="customDatesList">
            {customRows.map((row, idx) => (
              <div key={row.id} className="customDateRow">
                <label>
                  Month (entry {idx + 1})
                  <select
                    value={row.month}
                    onChange={(event) =>
                      updateCustomRow(row.id, { month: Number(event.target.value) })
                    }
                  >
                    {MONTHS.map((label, monthIndex) => (
                      <option key={label} value={monthIndex + 1}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Day (entry {idx + 1})
                  <input
                    type="number"
                    min={1}
                    max={maxDayForMonth(row.month)}
                    step={1}
                    required
                    value={row.day}
                    onChange={(event) =>
                      updateCustomRow(row.id, { day: event.target.value })
                    }
                  />
                </label>
                <label>
                  Amount (entry {idx + 1})
                  <input
                    type="number"
                    min=".01"
                    max={maxBillAmount}
                    step=".01"
                    required
                    value={row.amount}
                    onChange={(event) =>
                      updateCustomRow(row.id, { amount: event.target.value })
                    }
                  />
                </label>
                {customRows.length > 1 && (
                  <button
                    type="button"
                    className="iconButton"
                    aria-label={`Remove custom date ${idx + 1}`}
                    onClick={() => removeCustomRow(row.id)}
                  >
                    <TrashIcon />
                  </button>
                )}
              </div>
            ))}
          </div>
          <div className="customDatesFooter">
            <button
              type="button"
              className="secondary"
              disabled={customRows.length >= maxCustomDueDates}
              onClick={addCustomRow}
            >
              <PlusIcon />
              Add date
            </button>
            {customPreviewSum > 0 && (
              <small className="formHint">
                Yearly total {money(customPreviewSum / 100, currency)} · average{" "}
                {money(
                  roundHalfUpMinorUnits(BigInt(customPreviewSum), BigInt(12)) / 100,
                  currency,
                )}
                /mo
              </small>
            )}
          </div>
        </fieldset>
      )}

      {cycle !== "custom_dates" && (
        <label>
          Next billing date (optional)
          <input
            name="nextBillingDate"
            type="date"
            value={nextBillingDate}
            onChange={(event) => setNextBillingDate(event.target.value)}
          />
          {trialEndDate && (
            <small className="formHint">
              Enter the first real charge date after the trial ends.
            </small>
          )}
        </label>
      )}

      {cycle !== "one_time" && (
        <label>
          Trial end date (optional)
          <input
            name="trialEndDate"
            type="date"
            value={trialEndDate}
            onChange={(event) => setTrialEndDate(event.target.value)}
          />
          <small className="formHint">
            Stored separately from the first charge date so you get warned first.
          </small>
        </label>
      )}

      <div className="desk-form-reminders">
        <label className="desk-check-row">
          <input
            type="checkbox"
            checked={remindersEnabled}
            onChange={(event) => setRemindersEnabled(event.target.checked)}
          />
          <span>Email reminder before due date</span>
        </label>
        {remindersEnabled && (
          <label className="desk-offset-select">
            Send reminder
            <select
              name="reminderDays"
              value={reminderDays}
              onChange={(event) => setReminderDays(Number(event.target.value))}
            >
              {REMINDER_OFFSET_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <details className="desk-logo-picker" open={Boolean(editing?.logo)}>
        <summary>
          <BillLogo name={name || "Bill"} logo={previewLogo} />
          <span>Change logo</span>
        </summary>
        <div className="desk-logo-controls">
          <label>
            Logo source
            <select
              name="logoMode"
              value={logoMode}
              onChange={(event) => setLogoMode(event.target.value)}
            >
              <option value="auto">Automatic (match name or initials)</option>
              {BUNDLED_LOGOS.map((brand) => (
                <option key={brand.slug} value={`si:${brand.slug}`}>
                  {brand.label}
                </option>
              ))}
              <option value="domain">Website domain (fetched via WhatSubb)</option>
            </select>
          </label>
          {logoMode === "domain" && (
            <label>
              Provider website domain
              <input
                name="logoDomain"
                type="text"
                placeholder="mea.or.th"
                value={logoDomain}
                onChange={(event) => setLogoDomain(event.target.value)}
              />
              <small className="formHint">
                Fetched privately through WhatSubb and cached. Falls back to initials if unavailable.
              </small>
            </label>
          )}
        </div>
      </details>

      {error && (
        <p role="alert" className="message formError">
          {error}
        </p>
      )}
      <div className="actions">
        <button disabled={busy || stale} className="primary">
          Save bill
        </button>
        <button
          type="button"
          disabled={busy}
          className="secondary"
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
