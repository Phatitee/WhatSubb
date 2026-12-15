"use client";
import { useState, type FormEvent, type RefObject } from "react";
import { PlusIcon, TrashIcon } from "@phosphor-icons/react";
import {
  customDatesTotalInMinorUnits,
  isValidMinorAmount,
  isValidStoredBill,
  maxBillAmount,
  maxCustomDueDates,
  maxCycleInterval,
  maxDayForMonth,
  maxInstallmentsTotal,
  money,
  roundHalfUpMinorUnits,
  trialEndsAfterBilling,
  type Bill,
  type BillingCycle,
  type CustomDueDate,
} from "../lib/bills";
import type { TrackerBill } from "../lib/tracker-api";

const CYCLE_OPTIONS: { value: BillingCycle; label: string }[] = [
  { value: "monthly", label: "รายเดือน" },
  { value: "annual", label: "รายปี" },
  { value: "weekly", label: "รายสัปดาห์" },
  { value: "every_n_months", label: "ทุก N เดือน" },
  { value: "every_n_years", label: "ทุก N ปี" },
  { value: "installments", label: "ผ่อน N งวด" },
  { value: "variable", label: "ยอดผันแปร (ประมาณการ)" },
  { value: "custom_dates", label: "กำหนดวันเอง" },
  { value: "one_time", label: "จ่ายครั้งเดียว" },
];

const THAI_MONTHS = [
  "ม.ค.",
  "ก.พ.",
  "มี.ค.",
  "เม.ย.",
  "พ.ค.",
  "มิ.ย.",
  "ก.ค.",
  "ส.ค.",
  "ก.ย.",
  "ต.ค.",
  "พ.ย.",
  "ธ.ค.",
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
      onError("กรุณากรอกชื่อบริการให้ถูกต้อง");
      return;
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
      onError("วันสิ้นสุดทดลองใช้ต้องไม่หลังวันเริ่มเก็บเงินจริง");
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
          onError("กรุณาตรวจวันและยอดของกำหนดวันจ่ายเองให้ครบถ้วน");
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
        onError("ยอดรวมกำหนดวันเองต้องไม่เกินวงเงินที่กำหนด");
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
          onError("กรุณาตรวจยอดรอบล่าสุดให้ถูกต้อง");
          return;
        }
        filledRecent.push(minor);
      }
      const enteredAmount = amount.trim() ? parseAmountToMinorUnits(amount) : null;
      if (amount.trim() && enteredAmount === null) {
        onError("กรุณาตรวจชื่อบริการ ยอดเงิน และวันที่ก่อนบันทึก");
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
          onError(`กรุณากรอกจำนวนรอบระหว่าง 2 ถึง ${maxCycleInterval}`);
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
          onError("กรุณาตรวจจำนวนงวดทั้งหมดและงวดที่จ่ายแล้วให้ถูกต้อง");
          return;
        }
        extra = { installmentsTotal: total, installmentsPaid: paid };
      }
    }

    if (amountInMinorUnits === null) {
      onError("กรุณาตรวจชื่อบริการ ยอดเงิน และวันที่ก่อนบันทึก");
      return;
    }

    const item: Bill = {
      id: editing?.id ?? crypto.randomUUID(),
      name: trimmedName,
      amountInMinorUnits,
      currency,
      cycle,
      nextBillingDate: effectiveNextBillingDate,
      ...(effectiveTrialEndDate ? { trialEndDate: effectiveTrialEndDate } : {}),
      ...extra,
    };

    if (!isValidStoredBill(item)) {
      onError("กรุณาตรวจชื่อบริการ ยอดเงิน และวันที่ก่อนบันทึก");
      return;
    }

    await onSubmit(item);
  }

  return (
    <form className="manual" onSubmit={handleSubmit}>
      <h3>{editing ? "แก้ไขบริการ" : "เพิ่มบริการ"}</h3>
      <label>
        ชื่อบริการ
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
        รอบบิล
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
            ? "ยอดต่อรอบ (ต่องวด)"
            : cycle === "variable"
              ? "ยอดต่อรอบ (ประมาณการ)"
              : cycle === "one_time"
                ? "ยอดต่อรอบ (จ่ายครั้งเดียว)"
                : "ยอดต่อรอบ"}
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
        สกุลเงิน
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
          {cycle === "every_n_months" ? "ทุกกี่เดือน (N)" : "ทุกกี่ปี (N)"}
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
            จำนวนงวดทั้งหมด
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
            จ่ายแล้วกี่งวด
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
          <legend>ยอด 3 รอบล่าสุด (ไม่บังคับ · ระบบจะเฉลี่ยเป็นประมาณการ)</legend>
          <div className="variableGrid">
            {([0, 1, 2] as const).map((idx) => (
              <label key={idx}>
                รอบล่าสุดที่ {idx + 1}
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
              ประมาณการจาก {parsedRecentPreview.length} รอบล่าสุด:{" "}
              {money(variablePreviewAvg / 100, currency)}/เดือน
            </small>
          )}
        </fieldset>
      )}

      {cycle === "custom_dates" && (
        <fieldset className="formSection">
          <legend>กำหนดวันจ่ายและยอดต่อปี</legend>
          <div className="customDatesList">
            {customRows.map((row, idx) => (
              <div key={row.id} className="customDateRow">
                <label>
                  เดือน (รายการ {idx + 1})
                  <select
                    value={row.month}
                    onChange={(event) =>
                      updateCustomRow(row.id, { month: Number(event.target.value) })
                    }
                  >
                    {THAI_MONTHS.map((label, monthIndex) => (
                      <option key={label} value={monthIndex + 1}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  วันที่ (รายการ {idx + 1})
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
                  ยอด (รายการ {idx + 1})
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
                    aria-label={`ลบวันจ่ายรายการ ${idx + 1}`}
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
              เพิ่มวันจ่าย
            </button>
            {customPreviewSum > 0 && (
              <small className="formHint">
                รวมทั้งปี {money(customPreviewSum / 100, currency)} · เฉลี่ย{" "}
                {money(
                  roundHalfUpMinorUnits(BigInt(customPreviewSum), BigInt(12)) / 100,
                  currency,
                )}
                /เดือน
              </small>
            )}
          </div>
        </fieldset>
      )}

      {cycle !== "custom_dates" && (
        <label>
          วันเรียกเก็บครั้งถัดไป (ไม่บังคับ)
          <input
            name="nextBillingDate"
            type="date"
            value={nextBillingDate}
            onChange={(event) => setNextBillingDate(event.target.value)}
          />
          {trialEndDate && (
            <small className="formHint">
              กรอกวันเริ่มเก็บเงินจริงหลังหมดช่วงทดลองใช้
            </small>
          )}
        </label>
      )}

      {cycle !== "one_time" && (
        <label>
          วันสิ้นสุดทดลองใช้ (ไม่บังคับ)
          <input
            name="trialEndDate"
            type="date"
            value={trialEndDate}
            onChange={(event) => setTrialEndDate(event.target.value)}
          />
          <small className="formHint">
            เก็บแยกจากวันเริ่มเก็บเงินจริง เพื่อเตือนก่อนเริ่มตัดเงิน
          </small>
        </label>
      )}

      {error && (
        <p role="alert" className="message formError">
          {error}
        </p>
      )}
      <div className="actions">
        <button disabled={busy || stale} className="primary">
          บันทึกบริการ
        </button>
        <button
          type="button"
          disabled={busy}
          className="secondary"
          onClick={onCancel}
        >
          ยกเลิก
        </button>
      </div>
    </form>
  );
}
