"use client";
import { useEffect, useState, useRef, type FormEvent } from "react";
import {
  CalendarBlankIcon,
  PencilSimpleIcon,
  ReceiptIcon,
  PlusIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import { type Bill, money } from "../lib/bills";

const storageKey = "whatsubb.bills.v2";
const legacyKey = "whatsubb.bills.v1";
const maxAmount = 99999999;
const dateFormat = new Intl.DateTimeFormat("th-TH", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const asDate = (value: string) =>
  dateFormat.format(new Date(value + "T00:00:00Z"));

function validDate(value: string) {
  if (value === "") return true;
  const parsed = new Date(value + "T00:00:00Z");
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(+parsed) &&
    parsed.toISOString().slice(0, 10) === value
  );
}
function validBill(b: Partial<Bill>) {
  return (
    b &&
    typeof b.id === "string" &&
    typeof b.name === "string" &&
    !!b.name.trim() &&
    typeof b.amountInMinorUnits === "number" &&
    Number.isSafeInteger(b.amountInMinorUnits) &&
    b.amountInMinorUnits > 0 &&
    b.amountInMinorUnits <= maxAmount * 100 &&
    (b.currency === "THB" || b.currency === "USD") &&
    (b.cycle === "monthly" || b.cycle === "annual") &&
    typeof b.nextBillingDate === "string" &&
    validDate(b.nextBillingDate)
  );
}
function localToday() {
  const now = new Date();
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
}
export function Tracker() {
  const [bills, setBills] = useState<Bill[]>([]);
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<Bill | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [today, setToday] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (formOpen) nameInput.current?.focus();
  }, [formOpen, editing]);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      const legacy = raw === null ? localStorage.getItem(legacyKey) : null;
      const data = JSON.parse(raw ?? legacy ?? "[]");
      if (!Array.isArray(data)) throw Error();
      const restored = legacy
        ? data
            .filter((b) => b?.status === "confirmed")
            .map(({ id, name, amount, currency, cycle }) => ({
              id,
              name,
              amountInMinorUnits: Math.round(amount * 100),
              currency,
              cycle,
              nextBillingDate: "",
            }))
        : data;
      if (!restored.every(validBill)) throw Error();
      if (legacy) {
        localStorage.setItem(storageKey, JSON.stringify(restored));
        localStorage.removeItem(legacyKey);
      }
      setBills(restored);
      setToday(localToday());
      setReady(true);
    } catch {
      setError(
        "เปิดรายการที่บันทึกไว้ไม่ได้ กรุณาตรวจการตั้งค่าของเบราว์เซอร์แล้วลองโหลดหน้าใหม่",
      );
    }
  }, []);
  function save(next: Bill[], message: string) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      setNotice("");
      setError(
        "บันทึกไม่สำเร็จ กรุณาตรวจพื้นที่จัดเก็บของเบราว์เซอร์แล้วลองอีกครั้ง",
      );
      return false;
    }
    setBills(next);
    setError("");
    setNotice(message);
    return true;
  }
  function openForm(bill: Bill | null) {
    setEditing(bill);
    setFormOpen(true);
    setError("");
    setNotice("");
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const amount = String(fields.get("amount"));
    const item: Bill = {
      id: editing?.id ?? crypto.randomUUID(),
      name: String(fields.get("name")).trim(),
      amountInMinorUnits: Math.round(Number(amount) * 100),
      currency: fields.get("currency") as Bill["currency"],
      cycle: fields.get("cycle") as Bill["cycle"],
      nextBillingDate: String(fields.get("nextBillingDate") ?? ""),
    };
    if (!/^\d+(\.\d{1,2})?$/.test(amount) || !validBill(item)) {
      setError("กรุณาตรวจชื่อบริการ ยอดเงิน และวันที่ก่อนบันทึก");
      return;
    }
    const next = editing
      ? bills.map((b) => (b.id === item.id ? item : b))
      : [...bills, item];
    if (
      save(
        next,
        editing ? "บันทึกการแก้ไขแล้ว" : "เพิ่ม " + item.name + " แล้ว",
      )
    )
      setFormOpen(false);
  }
  const totals = new Map<Bill["currency"], number>();
  for (const bill of bills)
    totals.set(
      bill.currency,
      (totals.get(bill.currency) ?? 0) +
        bill.amountInMinorUnits * (bill.cycle === "annual" ? 1 : 12),
    );
  const upcoming = bills
    .filter((b) => b.nextBillingDate && b.nextBillingDate >= today)
    .sort((a, b) => a.nextBillingDate.localeCompare(b.nextBillingDate));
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
              Array.from(totals, ([currency, annualMinor]) => (
                <strong key={currency}>
                  {money(annualMinor / 1200, currency)}{" "}
                  <small>{currency}</small>
                </strong>
              ))
            ) : (
              <strong>{ready ? "฿0.00" : "…"}</strong>
            )}
          </div>
          <p>{bills.length} บริการ</p>
        </section>
        <section className="controls upcoming">
          <h2>
            <CalendarBlankIcon size={24} /> บิลถัดไป
          </h2>
          {upcoming.length ? (
            <ul>
              {upcoming.map((b) => (
                <li key={b.id}>
                  <span>
                    <b>{b.name}</b>
                    <small>{asDate(b.nextBillingDate)}</small>
                  </span>
                  <b>
                    {money(b.amountInMinorUnits / 100, b.currency)} {b.currency}
                  </b>
                </li>
              ))}
            </ul>
          ) : (
            <p>เมื่อเพิ่มวันเรียกเก็บ จะเห็นบิลที่กำลังจะถึงกำหนดที่นี่</p>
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
            disabled={!ready}
            onClick={() => openForm(null)}
          >
            <PlusIcon />
            เพิ่มบริการ
          </button>
        </div>
        {formOpen && (
          <form key={editing?.id ?? "new"} className="manual" onSubmit={submit}>
            <h3>{editing ? "แก้ไขบริการ" : "เพิ่มบริการ"}</h3>
            <label>
              ชื่อบริการ
              <input
                name="name"
                ref={nameInput}
                maxLength={120}
                required
                defaultValue={editing?.name}
              />
            </label>
            <label>
              ยอดต่อรอบ
              <input
                name="amount"
                type="number"
                min=".01"
                max={maxAmount}
                step=".01"
                required
                defaultValue={
                  editing ? editing.amountInMinorUnits / 100 : undefined
                }
              />
            </label>
            <label>
              สกุลเงิน
              <select name="currency" defaultValue={editing?.currency ?? "THB"}>
                <option>THB</option>
                <option>USD</option>
              </select>
            </label>
            <label>
              รอบบิล
              <select name="cycle" defaultValue={editing?.cycle ?? "monthly"}>
                <option value="monthly">รายเดือน</option>
                <option value="annual">รายปี</option>
              </select>
            </label>
            <label>
              วันเรียกเก็บครั้งถัดไป (ไม่บังคับ)
              <input
                name="nextBillingDate"
                type="date"
                defaultValue={editing?.nextBillingDate}
              />
            </label>
            {error && (
              <p role="alert" className="message formError">
                {error}
              </p>
            )}
            <div className="actions">
              <button className="primary">บันทึกบริการ</button>
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setFormOpen(false);
                  setError("");
                }}
              >
                ยกเลิก
              </button>
            </div>
          </form>
        )}
        {error && !formOpen && (
          <p role="alert" className="message">
            {error}
          </p>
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
          bills.map((b) => (
            <article key={b.id}>
              <div>
                <b>{b.name}</b>
                {b.nextBillingDate && (
                  <small>
                    {b.nextBillingDate < today ? "เลยกำหนด " : "วันบิล "}
                    {asDate(b.nextBillingDate)}
                  </small>
                )}
              </div>
              <div>
                <b>
                  {money(b.amountInMinorUnits / 100, b.currency)} {b.currency}
                </b>
                <small>{b.cycle === "annual" ? "ต่อปี" : "ต่อเดือน"}</small>
              </div>
              <div className="billActions">
                <button
                  className="iconButton"
                  aria-label={"แก้ไข " + b.name}
                  onClick={() => openForm(b)}
                >
                  <PencilSimpleIcon />
                </button>
                <button
                  className="iconButton"
                  aria-label={"ลบ " + b.name}
                  onClick={() => {
                    if (
                      window.confirm("ลบ " + b.name + " ออกจากรายการ?") &&
                      save(
                        bills.filter((item) => item.id !== b.id),
                        "ลบรายการแล้ว",
                      ) &&
                      editing?.id === b.id
                    )
                      setFormOpen(false);
                  }}
                >
                  <TrashIcon />
                </button>
              </div>
            </article>
          ))
        )}
      </section>
    </>
  );
}
