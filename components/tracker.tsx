"use client";
import { useEffect, useState, useRef, type FormEvent } from "react";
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
  getUpcomingBills,
  isValidBill,
  maxBillAmount,
  money,
  monthlyTotalsByCurrency,
} from "../lib/bills";

const storageKey = "whatsubb.bills.v2";
const legacyKey = "whatsubb.bills.v1";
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
export function Tracker({
  accountMode,
  onExpired,
}: {
  accountMode: boolean;
  onExpired: () => void;
}) {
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
    if (accountMode) {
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
    }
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
      if (!restored.every(isValidBill)) throw Error();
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
  }, [accountMode, onExpired, reload]);
  function save(next: Bill[], message: string) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      setNotice("");
      setError("บันทึกไม่สำเร็จ กรุณาตรวจพื้นที่จัดเก็บของเบราว์เซอร์แล้วลองอีกครั้ง");
      return false;
    }
    setBills(next);
    setError("");
    setNotice(message);
    return true;
  }
  function openForm(bill: TrackerBill | null, trigger: HTMLButtonElement) {
    formTrigger.current = trigger;
    setEditing(bill);
    setFormOpen(true);
    setError("");
    setNotice("");
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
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
    if (!/^\d+(\.\d{1,2})?$/.test(amount) || !isValidBill(item)) {
      setError("กรุณาตรวจชื่อบริการ ยอดเงิน และวันที่ก่อนบันทึก");
      return;
    }
    if (accountMode) {
      const { name, amountInMinorUnits, currency, cycle, nextBillingDate } =
        item;
      const payload = {
        name,
        amountInMinorUnits,
        currency,
        cycle,
        nextBillingDate: nextBillingDate || null,
        nextBillingDateSource: nextBillingDate
          ? editing?.nextBillingDate === nextBillingDate
            ? editing.nextBillingDateSource
            : "user-confirmed"
          : null,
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
      return;
    }
    const next = editing
      ? bills.map((b) => (b.id === item.id ? item : b))
      : [...bills, item];
    if (save(next, editing ? "บันทึกการแก้ไขแล้ว" : "เพิ่ม " + item.name + " แล้ว"))
      setFormOpen(false);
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
    if (accountMode) {
      await mutate(async () => {
        await api("/subscriptions/" + b.id, "DELETE", undefined, b.version);
        setBills((items) => items.filter((item) => item.id !== b.id));
        if (editing?.id === b.id) setFormOpen(false);
        setNotice("ลบรายการแล้ว");
      });
    } else if (
      save(
        bills.filter((item) => item.id !== b.id),
        "ลบรายการแล้ว",
      ) &&
      editing?.id === b.id
    )
      setFormOpen(false);
  }
  const totals = monthlyTotalsByCurrency(bills);
  const upcoming = getUpcomingBills(bills, today);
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
              Array.from(totals, ([currency, amount]) => (
                <strong key={currency}>
                  {money(amount, currency)} <small>{currency}</small>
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
            disabled={!ready || busy || stale}
            ref={addButton}
            onClick={(event) => openForm(null, event.currentTarget)}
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
                max={maxBillAmount}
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
              <button disabled={busy || stale} className="primary">
                บันทึกบริการ
              </button>
              <button
                type="button"
                disabled={busy}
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
        {accountMode && (stale || (!ready && error)) && (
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
          ))
        )}
      </section>
    </>
  );
}
