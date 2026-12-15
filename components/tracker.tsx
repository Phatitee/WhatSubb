"use client";
import { useEffect, useState, useRef } from "react";
import {
  api,
  ApiError,
  accountBill,
  type TrackerBill,
} from "../lib/tracker-api";
import {
  CalendarBlankIcon,
  PencilSimpleIcon,
  ReceiptIcon,
  PlusIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import {
  type Bill,
  daysUntil,
  getNextDueDate,
  getUpcomingEntries,
  isBillClosed,
  isEstimatedBill,
  isInTrial,
  money,
  monthlyAverageMinorUnits,
  monthlyTotalMinorUnitsByCurrency,
} from "../lib/bills";
import { BillForm } from "./bill-form";

const dateFormat = new Intl.DateTimeFormat("th-TH", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const asDate = (value: string) =>
  dateFormat.format(new Date(value + "T00:00:00Z"));

function localToday() {
  const now = new Date();
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
}

function cycleLabel(bill: Bill): string {
  switch (bill.cycle) {
    case "monthly":
      return "ต่อเดือน";
    case "annual":
      return "ต่อปี";
    case "weekly":
      return "ต่อสัปดาห์";
    case "every_n_months":
      return `ทุก ${bill.cycleInterval} เดือน`;
    case "every_n_years":
      return `ทุก ${bill.cycleInterval} ปี`;
    case "installments":
      return `ต่องวด (${bill.installmentsPaid ?? 0}/${bill.installmentsTotal} งวด)`;
    case "variable":
      return "ต่อเดือน · ประมาณการ";
    case "custom_dates":
      return `ต่อปี (${bill.customDates?.length ?? 0} วัน)`;
    case "one_time":
      return "จ่ายครั้งเดียว";
  }
}

function trialCountdown(today: string, trialEndDate: string): string {
  const days = daysUntil(today, trialEndDate);
  if (days <= 0) return "หมดทดลองวันนี้";
  return `อีก ${days} วันหมดทดลอง`;
}

export function Tracker({ onExpired }: { onExpired: () => void }) {
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [stale, setStale] = useState(false);
  const [bills, setBills] = useState<TrackerBill[]>([]);
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<TrackerBill | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [today, setToday] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const formTrigger = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (formOpen) {
      nameInput.current?.focus();
    } else if (formTrigger.current) {
      const target = formTrigger.current.isConnected
        ? formTrigger.current
        : addButton.current;
      target?.focus();
      formTrigger.current = null;
    }
  }, [formOpen, editing]);

  useEffect(() => {
    let active = true;
    setToday(localToday());
    setReady(false);
    setError("");
    setBills([]);
    api("/subscriptions")
      .then((r) => r.json())
      .then((rows) => {
        if (!active) return;
        setBills(rows.map(accountBill));
        setReady(true);
      })
      .catch((e) => {
        if (!active) return;
        if (e instanceof ApiError && e.status === 401) onExpired();
        else setError("โหลดรายการบัญชีไม่สำเร็จ กรุณาลองอีกครั้ง");
      });
    return () => {
      active = false;
    };
  }, [onExpired, reload]);

  function openForm(bill: TrackerBill | null, trigger: HTMLButtonElement) {
    formTrigger.current = trigger;
    setEditing(bill);
    setFormOpen(true);
    setError("");
    setNotice("");
  }

  async function submitBill(item: Bill) {
    const payload = {
      name: item.name,
      amountInMinorUnits: item.amountInMinorUnits,
      currency: item.currency,
      cycle: item.cycle,
      nextBillingDate: item.nextBillingDate || null,
      nextBillingDateSource: item.nextBillingDate
        ? editing?.nextBillingDate === item.nextBillingDate
          ? editing.nextBillingDateSource
          : "user-confirmed"
        : null,
      trialEndDate: item.trialEndDate || null,
      cycleInterval: item.cycleInterval ?? null,
      installmentsTotal: item.installmentsTotal ?? null,
      installmentsPaid: item.installmentsPaid ?? null,
      variableRecentAmounts: item.variableRecentAmounts ?? null,
      customDates: item.customDates ?? null,
    };
    await mutate(async () => {
      const response = editing
        ? await api(
            "/subscriptions/" + editing.id,
            "PATCH",
            payload,
            editing.version,
          )
        : await api("/subscriptions", "POST", payload);
      const saved = accountBill(await response.json());
      setBills((items) =>
        editing
          ? items.map((b) => (b.id === saved.id ? saved : b))
          : [...items, saved],
      );
      setFormOpen(false);
      setNotice(editing ? "บันทึกการแก้ไขแล้ว" : "เพิ่ม " + saved.name + " แล้ว");
    });
  }

  async function mutate(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        onExpired();
        return;
      }
      if (e instanceof ApiError && (e.status === 412 || e.status === 404)) {
        setStale(true);
        setError("รายการเปลี่ยนจากอีกเครื่อง กรุณาโหลดรายการล่าสุดก่อนแก้ต่อ");
      } else {
        setError("บันทึกไม่สำเร็จ กรุณาตรวจรายการและการเชื่อมต่อแล้วลองอีกครั้ง");
      }
    } finally {
      setBusy(false);
    }
  }

  async function remove(b: TrackerBill) {
    if (!window.confirm("ลบ " + b.name + " ออกจากรายการ?")) return;
    await mutate(async () => {
      await api("/subscriptions/" + b.id, "DELETE", undefined, b.version);
      setBills((items) => items.filter((item) => item.id !== b.id));
      if (editing?.id === b.id) setFormOpen(false);
      setNotice("ลบรายการแล้ว");
    });
  }

  const totals = monthlyTotalMinorUnitsByCurrency(bills);
  const upcoming = getUpcomingEntries(bills, today);
  const closedCount = bills.filter(isBillClosed).length;
  return (
    <>
      <div className="workspace">
        <section className="summary" aria-labelledby="monthly-total">
          <h2 id="monthly-total" className="summaryTitle">
            <ReceiptIcon size={24} />
            เฉลี่ยต่อเดือน
          </h2>
          <div className="summaryNumbers" aria-live="polite">
            {totals.size ? (
              Array.from(totals, ([currency, minorUnits]) => (
                <strong key={currency}>
                  {money(minorUnits / 100, currency)} <small>{currency}</small>
                </strong>
              ))
            ) : (
              <strong>{ready ? "฿0.00" : "…"}</strong>
            )}
          </div>
          <p>
            {bills.length} บริการ
            {closedCount > 0 ? ` · ปิดรายการ ${closedCount}` : ""}
          </p>
        </section>
        <section className="controls upcoming">
          <h2>
            <CalendarBlankIcon size={24} /> บิลถัดไป
          </h2>
          {upcoming.length ? (
            <ul>
              {upcoming.map((entry) => {
                const b = entry.bill;
                return (
                  <li key={b.id}>
                    <span>
                      <span className="billTitleRow">
                        <b>{b.name}</b>
                        {entry.inTrial && (
                          <em className="badge badgeTrial">ช่วงทดลองใช้</em>
                        )}
                        {entry.isEstimate && (
                          <em className="badge badgeEstimate">ประมาณการ</em>
                        )}
                        {b.cycle === "one_time" && (
                          <em className="badge">ครั้งเดียว</em>
                        )}
                      </span>
                      {entry.inTrial && entry.trialEndDate ? (
                        <small>
                          {trialCountdown(today, entry.trialEndDate)} · หมดทดลอง{" "}
                          {asDate(entry.trialEndDate)}
                          {entry.dueDate
                            ? ` · เริ่มเก็บจริง ${asDate(entry.dueDate)}`
                            : ""}
                        </small>
                      ) : (
                        entry.dueDate && (
                          <small>
                            {asDate(entry.dueDate)}
                            {b.cycle === "installments"
                              ? ` · งวดที่ ${(b.installmentsPaid ?? 0) + 1}/${b.installmentsTotal}`
                              : ""}
                          </small>
                        )
                      )}
                    </span>
                    <span className="upcomingCost">
                      <b>
                        {money(entry.amountInMinorUnits / 100, b.currency)}{" "}
                        {b.currency}
                      </b>
                      {entry.inTrial && (
                        <small>
                          {entry.dueDate ? "เริ่มเก็บจริง" : "หลังหมดทดลอง"}
                        </small>
                      )}
                      {!entry.inTrial && entry.isEstimate && (
                        <small>ประมาณการ</small>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p>เมื่อเพิ่มวันเรียกเก็บหรือวันหมดทดลองใช้ จะเห็นรายการที่ใกล้ถึงกำหนดที่นี่</p>
          )}
        </section>
      </div>
      <p role="status" className={notice ? "message" : "sr"}>
        {notice}
      </p>
      <section className="billList">
        <div className="listHeading">
          <h2>บริการของคุณ</h2>
          <button
            className="primary"
            disabled={!ready || busy || stale}
            ref={addButton}
            onClick={(event) => openForm(null, event.currentTarget)}
          >
            <PlusIcon />
            เพิ่มบริการ
          </button>
        </div>
        {formOpen && (
          <BillForm
            key={editing?.id ?? "new"}
            editing={editing}
            busy={busy}
            stale={stale}
            error={error}
            nameInput={nameInput}
            onError={setError}
            onCancel={() => {
              setFormOpen(false);
              setError("");
            }}
            onSubmit={submitBill}
          />
        )}
        {error && !formOpen && (
          <p role="alert" className="message">
            {error}
          </p>
        )}
        {(stale || (!ready && error)) && (
          <button
            className="secondary"
            onClick={() => {
              setFormOpen(false);
              setEditing(null);
              setStale(false);
              setReload((n) => n + 1);
            }}
          >
            {stale ? "โหลดรายการล่าสุด" : "ลองโหลดอีกครั้ง"}
          </button>
        )}
        {!bills.length ? (
          <p className="empty">
            {ready
              ? "เพิ่มบริการแรกเพื่อเริ่มรวมยอดที่จ่ายแต่ละเดือน"
              : error
                ? "ยังไม่สามารถเปิดรายการได้"
                : "กำลังเปิดรายการที่บันทึกไว้"}
          </p>
        ) : (
          bills.map((b) => {
            const closed = isBillClosed(b);
            const inTrial = !closed && isInTrial(b, today);
            const estimated = isEstimatedBill(b);
            const dueDate = today ? getNextDueDate(b, today) : b.nextBillingDate || null;
            const avgMinor = monthlyAverageMinorUnits(b);
            const displayAmount =
              b.cycle === "variable" ? avgMinor : b.amountInMinorUnits;
            return (
              <article key={b.id} className={closed ? "billClosed" : undefined}>
                <div>
                  <span className="billTitleRow">
                    <b>{b.name}</b>
                    {inTrial && <em className="badge badgeTrial">ช่วงทดลองใช้</em>}
                    {estimated && <em className="badge badgeEstimate">ประมาณการ</em>}
                    {closed && <em className="badge badgeClosed">ปิดรายการ</em>}
                  </span>
                  {inTrial && b.trialEndDate ? (
                    <small>
                      หมดทดลอง {asDate(b.trialEndDate)}
                      {b.nextBillingDate
                        ? ` · เริ่มเก็บเงินจริง ${asDate(b.nextBillingDate)}`
                        : ""}
                    </small>
                  ) : closed ? (
                    <small>
                      ผ่อนครบ {b.installmentsTotal}/{b.installmentsTotal} งวดแล้ว
                    </small>
                  ) : (
                    dueDate && (
                      <small>
                        {dueDate < today ? "เลยกำหนด " : "วันบิล "}
                        {asDate(dueDate)}
                      </small>
                    )
                  )}
                </div>
                <div className="billCost">
                  <b>
                    {money(displayAmount / 100, b.currency)} {b.currency}
                  </b>
                  <small>{cycleLabel(b)}</small>
                  {b.cycle === "one_time" ? (
                    <small className="billAverage">ไม่นับในยอดเฉลี่ย</small>
                  ) : closed ? (
                    <small className="billAverage">ไม่นับในยอดเฉลี่ย</small>
                  ) : b.cycle === "variable" ? (
                    b.variableRecentAmounts?.length ? (
                      <small className="billAverage">
                        เฉลี่ยจาก {Math.min(3, b.variableRecentAmounts.length)} รอบล่าสุด
                      </small>
                    ) : null
                  ) : b.cycle !== "monthly" && b.cycle !== "installments" ? (
                    <small className="billAverage">
                      เฉลี่ย {money(avgMinor / 100, b.currency)}/เดือน
                    </small>
                  ) : null}
                </div>
                <div className="billActions">
                  <button
                    disabled={busy || stale}
                    className="iconButton"
                    aria-label={"แก้ไข " + b.name}
                    onClick={(event) => openForm(b, event.currentTarget)}
                  >
                    <PencilSimpleIcon />
                  </button>
                  <button
                    disabled={busy || stale}
                    className="iconButton"
                    aria-label={"ลบ " + b.name}
                    onClick={() => void remove(b)}
                  >
                    <TrashIcon />
                  </button>
                </div>
              </article>
            );
          })
        )}
      </section>
    </>
  );
}
