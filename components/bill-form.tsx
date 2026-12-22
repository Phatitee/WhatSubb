"use client";
import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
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
import { reviewApi, type PossibleDuplicate, type ReviewCandidate } from "../lib/review-api";
import type { TrackerBill } from "../lib/tracker-api";
import { normalizeMerchantKey } from "../lib/discovery";
import { useReview } from "./review-center";
import { BillLogo, billMoney } from "./bill-dashboard";
import { ActionLabel, prefersReducedMotion } from "./loading-ui";
import { renewalDefaults, suggestVehicleBillName, type Vehicle, type VehicleRenewalType } from "../lib/vehicles";
import { useVehicles } from "./use-vehicles";
import { VehicleFields, type RelatedTo } from "./vehicle-fields";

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

const QUICK_TEMPLATES: {
  name: string;
  amount: string;
  currency: Bill["currency"];
  category: BillCategory;
  cycle: BillingCycle;
  logo?: string;
}[] = [
  { name: "YouTube Premium", amount: "159", currency: "THB", category: "subscription", cycle: "monthly", logo: "si:youtube" },
  { name: "Netflix", amount: "349", currency: "THB", category: "subscription", cycle: "monthly", logo: "si:netflix" },
  { name: "Spotify Premium", amount: "149", currency: "THB", category: "subscription", cycle: "monthly", logo: "si:spotify" },
  { name: "Electricity (MEA)", amount: "1800", currency: "THB", category: "home_utilities", cycle: "variable" },
  { name: "AIS Fibre Internet", amount: "599", currency: "THB", category: "home_utilities", cycle: "monthly" },
  { name: "Car Insurance", amount: "12500", currency: "THB", category: "vehicle", cycle: "annual" },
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

export type Starter = "Netflix" | "Electricity (MEA)";

export function BillForm({
  starter,
  editing,
  busy,
  stale,
  error,
  nameInput,
  onError,
  onCancel,
  onSubmit,
  existingBills = [],
  onDirtyChange,
  onLoadLatest,
  presetVehicleId,
}: {
  starter?: Starter;
  editing: TrackerBill | null;
  busy: boolean;
  stale: boolean;
  error: string;
  nameInput: RefObject<HTMLInputElement | null>;
  onError: (message: string) => void;
  onCancel: () => void;
  onSubmit: (item: Bill, options?: { linkCandidateIds?: string[] }) => Promise<void>;
  /** Bills already loaded, so a duplicate check only goes to the server when one could exist. */
  existingBills?: readonly Pick<Bill, "name" | "currency" | "vehicleId">[];
  /** Reports the first change, so closing a changed draft can ask first. */
  onDirtyChange?: (dirty: boolean) => void;
  /** Offered beside the error when the bill changed elsewhere, so the latest bills are one tap away. */
  onLoadLatest?: () => void;
  /** A new bill opened from a vehicle starts linked to it; the user can still change it. */
  presetVehicleId?: string;
}) {
  const dirtyRef = useRef(false);
  const markDirty = () => {
    if (dirtyRef.current) return;
    dirtyRef.current = true;
    onDirtyChange?.(true);
  };
  const review = useReview();
  const template = !editing && starter ? QUICK_TEMPLATES.find(t => t.name === starter) : undefined;
  const [name, setName] = useState(editing?.name ?? template?.name ?? "");
  const [category, setCategory] = useState<BillCategory>(
    editing?.category ?? template?.category ?? (presetVehicleId ? "vehicle" : DEFAULT_BILL_CATEGORY),
  );
  const [currency, setCurrency] = useState<Bill["currency"]>(
    editing?.currency ?? template?.currency ?? "THB",
  );
  const [cycle, setCycle] = useState<BillingCycle>(editing?.cycle ?? template?.cycle ?? "monthly");

  // C-10: optional vehicle link. Defaults only fill fields the user has not touched.
  const initialVehicleId = editing ? (editing.vehicleId ?? "") : (presetVehicleId ?? "");
  const [relatedTo, setRelatedTo] = useState<RelatedTo>(initialVehicleId ? "vehicle" : "none");
  const [vehicleId, setVehicleId] = useState(initialVehicleId);
  const [renewalType, setRenewalType] = useState<VehicleRenewalType | "">(
    editing?.vehicleRenewalType ?? "",
  );
  const vehicleState = useVehicles();
  const categoryTouched = useRef(Boolean(editing || template));
  const cycleTouched = useRef(Boolean(editing || template));
  const lastSuggestedName = useRef("");
  const [amount, setAmount] = useState(
    editing ? formatMinorInput(editing.amountInMinorUnits) : template?.amount ?? "",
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
    initialLogoMode(editing?.logo ?? template?.logo),
  );
  const [logoDomain, setLogoDomain] = useState<string>(
    editing?.logo?.startsWith("domain:") ? editing.logo.slice(7) : "",
  );
  const [autofilledFields, setAutofilledFields] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const autofillTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (autofillTimerRef.current !== null) {
        window.clearTimeout(autofillTimerRef.current);
      }
    };
  }, []);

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

  function applyTemplate(tpl: (typeof QUICK_TEMPLATES)[number]) {
    markDirty();
    setName(tpl.name);
    setAmount(tpl.amount);
    setCurrency(tpl.currency);
    setCategory(tpl.category);
    setCycle(tpl.cycle);
    setLogoMode(tpl.logo ?? "auto");
    onError("");
    if (autofillTimerRef.current !== null) {
      window.clearTimeout(autofillTimerRef.current);
    }
    if (!prefersReducedMotion()) {
      setAutofilledFields(new Set(["name", "amount", "currency", "category", "cycle"]));
      autofillTimerRef.current = window.setTimeout(() => {
        setAutofilledFields(new Set());
        autofillTimerRef.current = null;
      }, 450);
    }
  }

  function vehicleNameFor(id: string) {
    return vehicleState.vehicles?.find((v) => v.id === id)?.name ?? "";
  }

  /** Suggests a name, cycle and category for a vehicle bill. Never an amount or a date. */
  function applyVehicleSuggestion(nextVehicleId: string, nextType: VehicleRenewalType | "") {
    if (!categoryTouched.current) setCategory("vehicle");
    if (!nextType) return;
    const vehicleName = vehicleNameFor(nextVehicleId);
    if (vehicleName && !editing) {
      const suggestion = suggestVehicleBillName(nextType, vehicleName, {
        current: name,
        lastSuggested: lastSuggestedName.current,
      });
      if (suggestion !== name) setName(suggestion);
      lastSuggestedName.current = suggestVehicleBillName(nextType, vehicleName);
    }
    const defaults = renewalDefaults(nextType);
    if (!cycleTouched.current && defaults.cycle && cycle !== defaults.cycle) {
      handleCycleChange(defaults.cycle);
    }
  }

  function handleRelatedTo(next: RelatedTo) {
    markDirty();
    setRelatedTo(next);
    onError("");
    if (next === "none") {
      setVehicleId("");
      setRenewalType("");
    } else if (!categoryTouched.current) {
      setCategory("vehicle");
    }
  }

  function handleVehicle(vehicle: Vehicle | null) {
    markDirty();
    const nextId = vehicle?.id ?? "";
    setVehicleId(nextId);
    onError("");
    if (vehicle && renewalType) {
      if (!categoryTouched.current) setCategory("vehicle");
      if (!editing) {
        const suggestion = suggestVehicleBillName(renewalType, vehicle.name, {
          current: name,
          lastSuggested: lastSuggestedName.current,
        });
        if (suggestion !== name) setName(suggestion);
        lastSuggestedName.current = suggestVehicleBillName(renewalType, vehicle.name);
      }
    }
  }

  function handleRenewalType(next: VehicleRenewalType | "") {
    markDirty();
    setRenewalType(next);
    onError("");
    applyVehicleSuggestion(vehicleId, next);
  }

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

  const [status, setStatus] = useState<NonNullable<Bill["status"]>>(editing?.status ?? "active");
  const [duplicateCheck, setDuplicateCheck] = useState<{
    subscriptions: PossibleDuplicate[];
    candidates: ReviewCandidate[];
    key: string;
  } | null>(null);
  const [linkIds, setLinkIds] = useState<string[]>([]);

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

    const effectiveNextBillingDate =
      cycle !== "custom_dates"
        ? nextBillingDate
        : editing?.cycle === "custom_dates"
          ? editing.nextBillingDate
          : "";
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
      ...(relatedTo === "vehicle" && vehicleId
        ? { vehicleId, ...(renewalType ? { vehicleRenewalType: renewalType } : {}) }
        : {}),
      ...extra,
    };

    if (relatedTo === "vehicle" && (!vehicleId || !renewalType)) {
      onError("Choose a vehicle and a renewal type, or set Related to None.");
      return;
    }

    if (!isValidStoredBill(item)) {
      onError("Check the bill name, amount, and dates before saving.");
      return;
    }

    if (editing) {
      await onSubmit({ ...item, status });
      return;
    }

    // Before saving a new bill, look for one already tracked and for matching items in
    // Pending Review, so both can be resolved in one step.
    const linkedVehicle = item.vehicleId ?? "";
    const checkKey = `${trimmedName.toLowerCase()}|${currency}|${linkedVehicle}`;
    const nameKey = normalizeMerchantKey(trimmedName);
    const mayDuplicate =
      (review?.summary?.pendingCount ?? 0) > 0 ||
      existingBills.some(
        (b) =>
          b.currency === currency &&
          normalizeMerchantKey(b.name) === nameKey &&
          // The same renewal on another vehicle is a separate bill.
          (!b.vehicleId || !linkedVehicle || b.vehicleId === linkedVehicle),
      );
    if (mayDuplicate && duplicateCheck?.key !== checkKey) {
      try {
        const found = await reviewApi.duplicates({
          name: trimmedName,
          currency,
          ...(linkedVehicle ? { vehicleId: linkedVehicle } : {}),
        });
        if (found.subscriptions.length || found.candidates.length) {
          setDuplicateCheck({ ...found, key: checkKey });
          setLinkIds(found.candidates.map((c) => c.id));
          return;
        }
      } catch {
        // The check is advisory. The server still validates the bill itself.
      }
    }
    await onSubmit(item, { linkCandidateIds: duplicateCheck?.key === checkKey ? linkIds : [] });
  }

  return (
    <form
      className="pulse-form-card"
      onSubmit={handleSubmit}
      onInput={markDirty}
      onChange={markDirty}
    >
      <div className="pulse-form-head">
        <h2>{editing ? "Edit recurring bill" : "Add recurring bill"}</h2>
        <p>
          {editing
            ? "Update billing amount, schedule, or reminder timing."
            : "Pick a template or enter your billing details."}
        </p>
      </div>

      {!editing && (
        <div className="pulse-template-row" role="group" aria-label="Quick bill templates">
          {QUICK_TEMPLATES.map((tpl) => (
            <button
              key={tpl.name}
              type="button"
              className="pulse-tpl-chip"
              onClick={() => applyTemplate(tpl)}
            >
              <BillLogo name={tpl.name} logo={tpl.logo} size="xs" />
              <span>{tpl.name}</span>
            </button>
          ))}
        </div>
      )}

      <div className="pulse-form-grid pulse-form-grid-2">
        <label className="pulse-field pulse-form-span-2">
          <span>Bill name</span>
          <input
            className={`pulse-input${autofilledFields.has("name") ? " pulse-field-autofilled" : ""}`}
            name="name"
            ref={nameInput}
            placeholder="e.g. YouTube Premium, Home Rent"
            maxLength={120}
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>

        {cycle !== "custom_dates" && (
          <label className="pulse-field">
            <span>
              {cycle === "installments"
                ? "Amount per bill (per installment)"
                : cycle === "variable"
                  ? "Amount per bill (estimate)"
                  : cycle === "one_time"
                    ? "Amount per bill (one-time)"
                    : "Amount per bill"}
            </span>
            <input
              className={`pulse-input pulse-tabular${autofilledFields.has("amount") ? " pulse-field-autofilled" : ""}`}
              name="amount"
              type="number"
              placeholder="159.00"
              min=".01"
              max={maxBillAmount}
              step=".01"
              required={cycle !== "variable" || parsedRecentPreview.length === 0}
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
          </label>
        )}

        <label className="pulse-field">
          <span>Currency</span>
          <select
            className={`pulse-select${autofilledFields.has("currency") ? " pulse-field-autofilled" : ""}`}
            name="currency"
            value={currency}
            onChange={(event) => setCurrency(event.target.value as Bill["currency"])}
          >
            <option value="THB">THB (฿)</option>
            <option value="USD">USD ($)</option>
          </select>
        </label>

        <label className="pulse-field">
          <span>Category</span>
          <select
            className={`pulse-select${autofilledFields.has("category") ? " pulse-field-autofilled" : ""}`}
            name="category"
            value={category}
            onChange={(event) => {
              categoryTouched.current = true;
              setCategory(event.target.value as BillCategory);
            }}
          >
            {BILL_CATEGORIES.map((slug) => (
              <option key={slug} value={slug}>
                {billCategoryLabel(slug)}
              </option>
            ))}
          </select>
        </label>

        <VehicleFields
          vehicles={vehicleState.vehicles}
          loading={vehicleState.loading}
          loadError={vehicleState.error}
          onRetry={() => void vehicleState.refresh()}
          relatedTo={relatedTo}
          onRelatedTo={handleRelatedTo}
          vehicleId={vehicleId}
          onVehicle={handleVehicle}
          renewalType={renewalType}
          onRenewalType={handleRenewalType}
          currentVehicleId={editing?.vehicleId}
        />

        <label className="pulse-field">
          <span>Billing cycle</span>
          <select
            className={`pulse-select${autofilledFields.has("cycle") ? " pulse-field-autofilled" : ""}`}
            name="cycle"
            style={{ scrollMarginBlock: 80 }}
            value={cycle}
            onChange={(event) => {
              cycleTouched.current = true;
              handleCycleChange(event.target.value as BillingCycle);
            }}
          >
            {CYCLE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>

        {(cycle === "every_n_months" || cycle === "every_n_years") && (
          <label className="pulse-field pulse-form-span-2">
            <span>
              {cycle === "every_n_months"
                ? "Every how many months (N)"
                : "Every how many years (N)"}
            </span>
            <input
              className="pulse-input pulse-tabular"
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
            <label className="pulse-field">
              <span>Total installments</span>
              <input
                className="pulse-input pulse-tabular"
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
            <label className="pulse-field">
              <span>Installments paid</span>
              <input
                className="pulse-input pulse-tabular"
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
          <fieldset className="pulse-fieldset pulse-form-span-2">
            <legend>Last 3 bills (optional · averaged as your estimate)</legend>
            <div className="pulse-variable-grid">
              {([0, 1, 2] as const).map((idx) => (
                <label key={idx} className="pulse-field">
                  <span>Recent bill {idx + 1}</span>
                  <input
                    className="pulse-input pulse-tabular"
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
              <small className="pulse-field-hint">
                Estimate from {parsedRecentPreview.length} recent{" "}
                {parsedRecentPreview.length === 1 ? "bill" : "bills"}:{" "}
                {money(variablePreviewAvg / 100, currency)}/mo
              </small>
            )}
          </fieldset>
        )}

        {cycle === "custom_dates" && (
          <fieldset className="pulse-fieldset pulse-form-span-2">
            <legend>Custom yearly dates &amp; amounts</legend>
            {customRows.map((row, idx) => (
              <div key={row.id} className="pulse-custom-date-row">
                <label className="pulse-field">
                  <span>Month (entry {idx + 1})</span>
                  <select
                    className="pulse-select"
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
                <label className="pulse-field">
                  <span>Day (entry {idx + 1})</span>
                  <input
                    className="pulse-input pulse-tabular"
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
                <label className="pulse-field">
                  <span>Amount (entry {idx + 1})</span>
                  <input
                    className="pulse-input pulse-tabular"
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
                    className="pulse-btn-icon"
                    aria-label={`Remove custom date ${idx + 1}`}
                    onClick={() => removeCustomRow(row.id)}
                  >
                    <TrashIcon size={16} aria-hidden="true" />
                  </button>
                )}
              </div>
            ))}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
              <button
                type="button"
                className="pulse-btn pulse-btn-sm pulse-btn-surface"
                disabled={customRows.length >= maxCustomDueDates}
                onClick={addCustomRow}
              >
                <PlusIcon size={15} aria-hidden="true" />
                Add date
              </button>
              {customPreviewSum > 0 && (
                <small className="pulse-field-hint pulse-tabular">
                  Yearly total {money(customPreviewSum / 100, currency)} · avg{" "}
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
          <label className="pulse-field">
            <span>Next billing date (optional)</span>
            <input
              className="pulse-input"
              name="nextBillingDate"
              type="date"
              value={nextBillingDate}
              onChange={(event) => setNextBillingDate(event.target.value)}
            />
            {!nextBillingDate && (
              <small className="pulse-field-hint">
                {cycle !== "one_time" && "This bill counts toward your monthly average. "}
                Add a date to schedule the charge and its reminder.
              </small>
            )}
            {trialEndDate && (
              <small className="pulse-field-hint">
                Enter the first real charge date after the trial ends.
              </small>
            )}
          </label>
        )}

        {cycle !== "one_time" && (
          <label className="pulse-field">
            <span>Trial end date (optional)</span>
            <input
              className="pulse-input"
              name="trialEndDate"
              type="date"
              value={trialEndDate}
              onChange={(event) => setTrialEndDate(event.target.value)}
            />
            <small className="pulse-field-hint">
              We alert you before the first real charge.
            </small>
          </label>
        )}

        <div className="pulse-form-reminders pulse-form-span-2">
          <label className="pulse-check-label">
            <input
              type="checkbox"
              checked={remindersEnabled}
              onChange={(event) => setRemindersEnabled(event.target.checked)}
            />
            <span>{!nextBillingDate && cycle !== "custom_dates"
              ? "Email reminder once a due date is set"
              : "Email reminder before due date"}</span>
          </label>
          {remindersEnabled && (
            <label className="pulse-field">
              <span>Send reminder</span>
              <select
                className="pulse-select"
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

        <details className="pulse-logo-details pulse-form-span-2" open={Boolean(editing?.logo)}>
          <summary>
            <BillLogo name={name || "Bill"} logo={previewLogo} size="sm" />
            <span>Change logo</span>
          </summary>
          <div className="pulse-logo-controls">
            <label className="pulse-field">
              <span>Logo source</span>
              <select
                className="pulse-select"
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
              <label className="pulse-field">
                <span>Provider website domain</span>
                <input
                  className="pulse-input"
                  name="logoDomain"
                  type="text"
                  placeholder="mea.or.th"
                  value={logoDomain}
                  onChange={(event) => setLogoDomain(event.target.value)}
                />
                <small className="pulse-field-hint">
                  Fetched privately through WhatSubb and cached. Falls back to initials if unavailable.
                </small>
              </label>
            )}
          </div>
        </details>
      </div>

      {editing && (
        <label className="pulse-field" style={{ marginTop: 14 }}>
          <span>Tracking status</span>
          <select className="pulse-select" name="status" value={status} onChange={(event) => setStatus(event.target.value as NonNullable<Bill["status"]>)}>
            <option value="active">Active</option>
            <option value="paused">Paused</option>
            <option value="cancelled">Cancelled</option>
            <option value="expired">Expired</option>
          </select>
          <small className="pulse-field-hint">
            Only active bills count toward totals and reminders. Changing this only changes what WhatSubb tracks; your agreement with the provider stays as it is.
          </small>
        </label>
      )}

      {duplicateCheck && (
        <div role="alert" className="pulse-banner pulse-banner-notice pulse-dup-check" style={{ marginTop: 14 }}>
          {duplicateCheck.subscriptions.length > 0 && (
            <p>
              You already track {duplicateCheck.subscriptions.map((d) => `${d.name} (${billMoney(d.amountInMinorUnits, d.currency)})`).join(", ")}.
              Save again only if this is a separate contract.
            </p>
          )}
          {duplicateCheck.candidates.length > 0 && (
            <fieldset className="pulse-fieldset">
              <legend>Also resolve from Pending Review</legend>
              {duplicateCheck.candidates.map((c) => (
                <label key={c.id} className="pulse-check-label">
                  <input
                    type="checkbox"
                    checked={linkIds.includes(c.id)}
                    onChange={(e) => setLinkIds((prev) => (e.target.checked ? [...prev, c.id] : prev.filter((id) => id !== c.id)))}
                  />
                  <span>
                    Link {c.serviceName ?? "this item"}
                    {c.amountInMinorUnits !== null && c.currency ? ` · ${billMoney(c.amountInMinorUnits, c.currency)}` : ""}
                    {c.billingAccount ? ` · ${c.billingAccount}` : ""} and its {c.evidenceCount} piece{c.evidenceCount === 1 ? "" : "s"} of evidence to this bill
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          <p className="pulse-field-hint">Select Save bill again to continue.</p>
        </div>
      )}

      {error && (
        <p role="alert" className="pulse-banner pulse-banner-alert" style={{ marginTop: 14, marginBottom: 0 }}>
          {error}
        </p>
      )}
      {stale && onLoadLatest && (
        <button
          type="button"
          className="pulse-btn pulse-btn-surface"
          style={{ marginTop: 10 }}
          onClick={onLoadLatest}
        >
          Load latest bills
        </button>
      )}

      <div className="pulse-form-actions">
        <button
          type="button"
          disabled={busy}
          className="pulse-btn pulse-btn-surface"
          onClick={onCancel}
        >
          Cancel
        </button>
        <button type="submit" disabled={busy || stale} className="pulse-btn pulse-btn-accent">
          <ActionLabel idle="Save bill" busy="Saving…" isBusy={busy} />
        </button>
      </div>
    </form>
  );
}
