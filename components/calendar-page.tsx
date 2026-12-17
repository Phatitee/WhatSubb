"use client";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ArrowCounterClockwiseIcon, ArrowLeftIcon } from "@phosphor-icons/react";
import {
  DEFAULT_BILL_CATEGORY,
  getNextDueDate,
  isBillClosed,
  type Bill,
} from "../lib/bills";
import { isValidIsoDate } from "../lib/cycles";
import {
  calendarEntries,
  humanEntryTiming,
  monthStart,
  stampAngle,
} from "../lib/dashboard";
import {
  accountBill,
  api,
  ApiError,
  type AccountProfile,
  type ApiSubscriptionRow,
  type PaymentRecord,
  type TrackerBill,
} from "../lib/tracker-api";
import { AppHeader } from "./app-header";
import {
  BillLogo,
  BillReceipt,
  FullMonthCalendar,
  billDate,
  billMoney,
  entryTone,
  type MarkPaidInput,
  type MarkPaidOutcome,
  type ReceiptSelection,
} from "./bill-dashboard";
import { BillForm } from "./bill-form";
import { Brand } from "./brand";

function localToday() {
  const now = new Date();
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
}

function readInitialMonth(fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const raw = new URLSearchParams(window.location.search).get("month");
  if (raw && isValidIsoDate(raw)) return monthStart(raw);
  return fallback;
}

const shortDayMonth = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
});
const utc = (date: string) => new Date(date + "T00:00:00Z");

type LastPaymentNotice = {
  billId: string;
  billName: string;
  payment: PaymentRecord;
  nextDueDate: string | null;
  closed: boolean;
};

export function CalendarPageView() {
  const [account, setAccount] = useState<AccountProfile | null>(null);
  const [mode, setMode] = useState<"loading" | "ready" | "error">("loading");
  const [bills, setBills] = useState<TrackerBill[]>([]);
  const [today, setToday] = useState("");
  const [month, setMonth] = useState("");
  const [direction, setDirection] = useState<"next" | "previous">();
  const [receipt, setReceipt] = useState<ReceiptSelection | null>(null);
  const [editing, setEditing] = useState<TrackerBill | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [notice, setNotice] = useState("");
  const [paidBanner, setPaidBanner] = useState<LastPaymentNotice | null>(null);
  const [error, setError] = useState("");

  const nameInput = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const formTrigger = useRef<HTMLButtonElement | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);

  const redirectToLogin = useCallback((reason?: string) => {
    setAccount(null);
    window.location.replace(reason ? `/login/?reason=${reason}` : "/login/");
  }, []);

  const loadAll = useCallback(async () => {
    setMode("loading");
    setError("");
    try {
      const meRes = await api("/me");
      const me = (await meRes.json()) as Partial<AccountProfile>;
      if (!me.id || !me.email) throw Error();
      setAccount({
        id: me.id,
        email: me.email,
        name: me.name || me.email.split("@")[0],
        emailVerified: Boolean(me.emailVerified),
        timezone: me.timezone || "Asia/Bangkok",
        remindersEnabled: me.remindersEnabled ?? true,
      });
      const subRes = await api("/subscriptions");
      const rows = await subRes.json();
      setBills(Array.isArray(rows) ? rows.map(accountBill) : []);
      setMode("ready");
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.status === 404)) {
        redirectToLogin();
      } else {
        setMode("error");
      }
    }
  }, [redirectToLogin]);

  useEffect(() => {
    const t = localToday();
    setToday(t);
    setMonth((prev) => prev || readInitialMonth(monthStart(t)));
    void loadAll();
    const bus =
      typeof BroadcastChannel === "function"
        ? new BroadcastChannel("whatsubb.session")
        : null;
    channel.current = bus;
    return () => bus?.close();
  }, [loadAll]);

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

  const entries = useMemo(
    () => (month ? calendarEntries(bills, month) : []),
    [bills, month],
  );

  function navigateMonth(next: string) {
    if (!month || next === month) return;
    setDirection(next > month ? "next" : "previous");
    setMonth(next);
  }

  function openForm(bill: TrackerBill | null, trigger: HTMLButtonElement) {
    formTrigger.current = trigger;
    setEditing(bill);
    setFormOpen(true);
    setError("");
    setNotice("");
  }

  async function mutate(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        redirectToLogin("expired");
        return;
      }
      if (e instanceof ApiError && (e.status === 412 || e.status === 404)) {
        setStale(true);
        setError("This bill changed on another device. Reload to get the latest state.");
      } else {
        setError("Couldn’t save. Check your connection and try again.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function submitBill(item: Bill) {
    const payload = {
      name: item.name,
      amountInMinorUnits: item.amountInMinorUnits,
      currency: item.currency,
      cycle: item.cycle,
      category: item.category ?? DEFAULT_BILL_CATEGORY,
      logo: item.logo ?? null,
      remindersEnabled: item.remindersEnabled ?? true,
      reminderOffsets: item.reminderOffsets ?? [3],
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
        ? await api("/subscriptions/" + editing.id, "PATCH", payload, editing.version)
        : await api("/subscriptions", "POST", payload);
      const saved = accountBill(await response.json());
      setBills((items) =>
        editing ? items.map((b) => (b.id === saved.id ? saved : b)) : [...items, saved],
      );
      setFormOpen(false);
      setPaidBanner(null);
      setNotice(editing ? "Changes saved." : saved.name + " added.");
    });
  }

  async function markPaid(
    bill: TrackerBill,
    input: MarkPaidInput,
  ): Promise<MarkPaidOutcome | null> {
    let outcome: MarkPaidOutcome | null = null;
    await mutate(async () => {
      const idempotencyKey = `pay:${bill.id}:${input.dueDate ?? input.paidOn}:${bill.version ?? 1}`;
      const response = await api(
        `/subscriptions/${bill.id}/payments`,
        "POST",
        {
          paidOn: input.paidOn,
          ...(input.dueDate ? { dueDate: input.dueDate } : {}),
          ...(input.amountInMinorUnits !== undefined
            ? { amountInMinorUnits: input.amountInMinorUnits }
            : {}),
        },
        bill.version,
        { "Idempotency-Key": idempotencyKey },
      );
      const data = (await response.json()) as {
        payment: PaymentRecord;
        subscription: ApiSubscriptionRow;
      };
      const updated = accountBill(data.subscription);
      setBills((items) => items.map((item) => (item.id === updated.id ? updated : item)));
      setPaidBanner({
        billId: updated.id,
        billName: updated.name,
        payment: data.payment,
        nextDueDate: getNextDueDate(updated, today),
        closed: isBillClosed(updated),
      });
      outcome = { payment: data.payment, subscription: updated };
    });
    return outcome;
  }

  async function undoPayment(
    bill: TrackerBill,
    paymentId?: string,
  ): Promise<TrackerBill | null> {
    let restored: TrackerBill | null = null;
    await mutate(async () => {
      const path = paymentId
        ? `/subscriptions/${bill.id}/payments/${paymentId}`
        : `/subscriptions/${bill.id}/payments/undo`;
      const method = paymentId ? "DELETE" : "POST";
      const response = await api(path, method, undefined, bill.version);
      const data = (await response.json()) as { subscription: ApiSubscriptionRow };
      const updated = accountBill(data.subscription);
      setBills((items) => items.map((item) => (item.id === updated.id ? updated : item)));
      setPaidBanner(null);
      setNotice(`Undid payment for ${updated.name}.`);
      restored = updated;
    });
    return restored;
  }

  async function logout() {
    setBusy(true);
    try {
      await api("/auth/logout", "POST");
      channel.current?.postMessage("changed");
      redirectToLogin();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) redirectToLogin();
      else {
        setError("Couldn’t sign out. Try again.");
        setBusy(false);
      }
    }
  }

  if (mode === "loading") {
    return (
      <>
        <header className="desk-header">
          <div className="desk-wrap desk-header-inner">
            <Brand href="/app/" label="WhatSubb home" />
          </div>
        </header>
        <main id="main" className="desk-wrap desk-main" tabIndex={-1}>
          <p role="status" className="desk-loading">Loading your calendar…</p>
        </main>
      </>
    );
  }

  if (mode === "error" || !account) {
    return (
      <>
        <header className="desk-header">
          <div className="desk-wrap desk-header-inner">
            <Brand href="/app/" label="WhatSubb home" />
          </div>
        </header>
        <main id="main" className="desk-wrap desk-main" tabIndex={-1}>
          <p role="alert" className="message desk-alert">Couldn’t load your calendar.</p>
          <button type="button" className="secondary desk-reload" onClick={() => void loadAll()}>
            Try again
          </button>
        </main>
      </>
    );
  }

  const activeReceiptBill = receipt
    ? bills.find((item) => item.id === receipt.entry.bill.id) ?? receipt.entry.bill
    : null;

  return (
    <>
      <AppHeader
        account={account}
        onLogout={() => void logout()}
        busy={busy}
        activeNav="calendar"
        addButton={addButton}
        addDisabled={busy || stale}
        onAdd={(event) => openForm(null, event.currentTarget)}
      />
      <main id="main" className="desk-wrap desk-main" tabIndex={-1}>
        <div className="desk-intro">
          <div className="desk-intro-copy">
            <a className="desk-back-link" href="/app/">
              <ArrowLeftIcon size={14} aria-hidden="true" />
              Back to overview
            </a>
            <h1>Bill calendar</h1>
            <p className="desk-headline">
              Tap any bill to inspect its slip, mark it paid, or undo a payment.
            </p>
          </div>
        </div>

        <p role="status" className={notice ? "message desk-notice" : "sr"}>{notice}</p>
        {paidBanner && (
          <div role="status" className="desk-paid-banner">
            <span
              className="desk-stamp desk-stamp-mini"
              style={{ "--stamp-angle": `${stampAngle(paidBanner.payment.id)}deg` } as CSSProperties}
            >
              PAID
            </span>
            <p>
              <strong>{paidBanner.billName}</strong>{" "}
              ({billMoney(paidBanner.payment.amountInMinorUnits, paidBanner.payment.currency)})
              {" · "}
              {paidBanner.closed
                ? "Bill closed"
                : paidBanner.nextDueDate
                  ? `Next due ${billDate(paidBanner.nextDueDate)}`
                  : "Payment recorded"}
            </p>
            <button
              type="button"
              className="desk-undo-btn"
              disabled={busy || stale}
              onClick={() => {
                const target = bills.find((item) => item.id === paidBanner.billId);
                if (target) void undoPayment(target, paidBanner.payment.id);
              }}
            >
              <ArrowCounterClockwiseIcon size={14} aria-hidden="true" />
              Undo
            </button>
          </div>
        )}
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
        {error && !formOpen && <p role="alert" className="message desk-alert">{error}</p>}

        {month && today && (
          <div className="desk-calendar-layout">
            <FullMonthCalendar
              month={month}
              today={today}
              entries={entries}
              direction={direction}
              onNavigate={navigateMonth}
              onReceipt={(entry, trigger) => setReceipt({ entry, trigger })}
            />
            <aside className="desk-agenda desk-month-roll" aria-labelledby="desk-month-roll-title">
              <div className="desk-roll-meta">
                <span id="desk-month-roll-title">MONTH LEDGER</span>
                <span>{String(entries.length).padStart(2, "0")} {entries.length === 1 ? "ITEM" : "ITEMS"}</span>
              </div>
              {entries.length ? (
                <ul className="desk-roll-list">
                  {entries.map((entry) => {
                    const tone = entryTone(entry, today);
                    return (
                      <li key={entry.bill.id + entry.date + (entry.trialEnds ? "-t" : "")}>
                        <button
                          type="button"
                          aria-haspopup="dialog"
                          onClick={(event) => setReceipt({ entry, trigger: event.currentTarget })}
                        >
                          <BillLogo name={entry.bill.name} logo={entry.bill.logo} />
                          <span className="desk-agenda-name">
                            <strong>{entry.bill.name}</strong>
                            <small data-tone={tone}>{humanEntryTiming(entry, today)}</small>
                          </span>
                          <span className="desk-roll-leader" aria-hidden="true" />
                          <span className="desk-agenda-amount">
                            {entry.amountInMinorUnits !== null
                              ? <strong>{billMoney(entry.amountInMinorUnits, entry.bill.currency)}</strong>
                              : <strong className="desk-trial-zero">Trial</strong>}
                            <time dateTime={entry.date}>{shortDayMonth.format(utc(entry.date))}</time>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="desk-agenda-empty">Nothing due in this month.</p>
              )}
              <div className="desk-roll-foot" aria-hidden="true">
                <span className="desk-roll-barcode" />
                <span>TAP ANY LINE TO INSPECT SLIP</span>
              </div>
            </aside>
          </div>
        )}

        {receipt && activeReceiptBill && (
          <BillReceipt
            selection={receipt}
            currentBill={activeReceiptBill}
            today={today}
            busy={busy || stale}
            onClose={() => setReceipt(null)}
            onEditBill={(bill, trigger) => openForm(bill, trigger)}
            onMarkPaid={markPaid}
            onUndoPayment={undoPayment}
          />
        )}
      </main>
      <footer className="desk-wrap desk-footer">
        <small>Product logos identify services and belong to their respective owners.</small>
      </footer>
    </>
  );
}
