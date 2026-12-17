"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react";
import {
  DEFAULT_BILL_CATEGORY,
  getNextDueDate,
  isBillClosed,
  type Bill,
} from "../lib/bills";
import { isValidIsoDate } from "../lib/cycles";
import {
  billCategory,
  calendarEntries,
  humanEntryTiming,
  monthStart,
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
  BillDetail,
  BillLogo,
  FullMonthCalendar,
  billDate,
  billMoney,
  billShortDate,
  entryTone,
  type MarkPaidInput,
  type MarkPaidOutcome,
  type ReceiptSelection,
} from "./bill-dashboard";
import { BillForm } from "./bill-form";
import { PulseBrand } from "./pulse-brand";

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

const monthYearLabel = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  month: "long",
  year: "numeric",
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
  const [selectedDate, setSelectedDate] = useState<string>("");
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
    const initMonth = readInitialMonth(monthStart(t));
    setMonth((prev) => prev || initMonth);
    setSelectedDate((prev) => prev || (initMonth === monthStart(t) ? t : initMonth));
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

  const effectiveSelectedDate = useMemo(() => {
    if (selectedDate && month && selectedDate.startsWith(month.slice(0, 7))) {
      return selectedDate;
    }
    if (entries.length > 0) return entries[0].date;
    if (month && today && today.startsWith(month.slice(0, 7))) return today;
    return month;
  }, [selectedDate, month, entries, today]);

  const selectedDayEntries = useMemo(
    () => entries.filter((entry) => entry.date === effectiveSelectedDate),
    [entries, effectiveSelectedDate],
  );

  function navigateMonth(next: string) {
    if (!month || next === month) return;
    setDirection(next > month ? "next" : "previous");
    setMonth(next);
    setSelectedDate(next === monthStart(today) ? today : next);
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

  async function remove(b: TrackerBill) {
    if (!window.confirm("Delete " + b.name + "?")) return;
    await mutate(async () => {
      await api("/subscriptions/" + b.id, "DELETE", undefined, b.version);
      setBills((items) => items.filter((item) => item.id !== b.id));
      if (editing?.id === b.id) setFormOpen(false);
      if (paidBanner?.billId === b.id) setPaidBanner(null);
      setNotice("Bill deleted.");
    });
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
        <header className="pulse-header">
          <div className="pulse-header-inner">
            <PulseBrand href="/app/" label="WhatSubb home" />
          </div>
        </header>
        <main id="main" className="pulse-main" tabIndex={-1}>
          <p role="status" className="pulse-loading-card">
            Loading your calendar…
          </p>
        </main>
      </>
    );
  }

  if (mode === "error" || !account) {
    return (
      <>
        <header className="pulse-header">
          <div className="pulse-header-inner">
            <PulseBrand href="/app/" label="WhatSubb home" />
          </div>
        </header>
        <main id="main" className="pulse-main" tabIndex={-1}>
          <p role="alert" className="pulse-banner pulse-banner-alert">
            Couldn’t load your calendar.
          </p>
          <button
            type="button"
            className="pulse-btn pulse-btn-surface"
            onClick={() => void loadAll()}
          >
            Try again
          </button>
        </main>
      </>
    );
  }

  const activeDetailBill = receipt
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
      <main id="main" className="pulse-main" tabIndex={-1}>
        <div className="pulse-page-head">
          <div>
            <h1>Bill calendar</h1>
            <p className="pulse-page-sub">
              {entries.length} {entries.length === 1 ? "event" : "events"}
              {month ? ` in ${monthYearLabel.format(utc(month))}` : ""}
            </p>
          </div>
        </div>

        <p role="status" className={notice ? "pulse-banner pulse-banner-notice" : "sr"}>
          {notice}
        </p>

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
          <p role="alert" className="pulse-banner pulse-banner-alert">
            {error}
          </p>
        )}

        {month && today && (
          <div className="pulse-cal-layout">
            <FullMonthCalendar
              month={month}
              today={today}
              entries={entries}
              selectedDate={effectiveSelectedDate}
              onSelectDate={setSelectedDate}
              direction={direction}
              onNavigate={navigateMonth}
              onReceipt={(entry, trigger) => setReceipt({ entry, trigger })}
            />

            <aside className="pulse-card" aria-labelledby="pulse-selected-day-title">
              <div className="pulse-section-head">
                <h2 id="pulse-selected-day-title" className="pulse-section-title">
                  {effectiveSelectedDate ? billDate(effectiveSelectedDate) : "Selected day"}
                </h2>
                <span className="pulse-badge pulse-badge-soft">
                  {selectedDayEntries.length}{" "}
                  {selectedDayEntries.length === 1 ? "item" : "items"}
                </span>
              </div>

              {selectedDayEntries.length > 0 ? (
                <div className="pulse-stack">
                  {selectedDayEntries.map((entry) => {
                    const tone = entryTone(entry, today);
                    return (
                      <button
                        key={entry.bill.id + entry.date + (entry.trialEnds ? "-t" : "")}
                        type="button"
                        className="pulse-bill-card"
                        data-tone={tone}
                        aria-haspopup="dialog"
                        onClick={(event) =>
                          setReceipt({ entry, trigger: event.currentTarget })
                        }
                      >
                        <BillLogo name={entry.bill.name} logo={entry.bill.logo} />
                        <div className="pulse-bill-mid">
                          <div className="pulse-bill-name-row">
                            <span className="pulse-bill-name">{entry.bill.name}</span>
                          </div>
                          <div className="pulse-bill-meta">
                            {billCategory(entry.bill)} · {humanEntryTiming(entry, today)}
                          </div>
                        </div>
                        <div className="pulse-bill-right">
                          {entry.amountInMinorUnits !== null ? (
                            <span className="pulse-bill-price">
                              {billMoney(entry.amountInMinorUnits, entry.bill.currency)}
                            </span>
                          ) : (
                            <span className="pulse-badge pulse-badge-trial">Trial</span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="pulse-page-sub" style={{ margin: "4px 0 0" }}>
                  No bills scheduled on this day.
                </p>
              )}

              <p className="pulse-eyebrow-label">All bills this month</p>
              {entries.length > 0 ? (
                <ul className="pulse-month-summary-list">
                  {entries.map((entry) => (
                    <li key={entry.bill.id + entry.date + (entry.trialEnds ? "-m" : "")}>
                      <button
                        type="button"
                        className="pulse-month-summary-btn"
                        aria-haspopup="dialog"
                        onClick={(event) =>
                          setReceipt({ entry, trigger: event.currentTarget })
                        }
                      >
                        <strong>
                          {entry.bill.name}{" "}
                          <small style={{ fontWeight: 500, color: "var(--ink-muted)" }}>
                            · {billShortDate(entry.date)}
                          </small>
                        </strong>
                        <span>
                          {entry.amountInMinorUnits !== null
                            ? billMoney(entry.amountInMinorUnits, entry.bill.currency)
                            : "Trial"}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="pulse-page-sub" style={{ margin: 0 }}>
                  Nothing due in this month.
                </p>
              )}
            </aside>
          </div>
        )}

        {receipt && activeDetailBill && (
          <BillDetail
            selection={receipt}
            currentBill={activeDetailBill}
            today={today}
            busy={busy || stale}
            onClose={() => setReceipt(null)}
            onEditBill={(bill, trigger) => openForm(bill, trigger)}
            onDeleteBill={remove}
            onMarkPaid={markPaid}
            onUndoPayment={undoPayment}
          />
        )}
      </main>

      {paidBanner && (
        <div role="status" className="pulse-toast">
          <p>
            Marked <strong>{paidBanner.billName}</strong> paid ·{" "}
            {paidBanner.closed
              ? "Bill closed"
              : paidBanner.nextDueDate
                ? `Next due ${billShortDate(paidBanner.nextDueDate)}`
                : "Recorded"}
          </p>
          <button
            type="button"
            className="pulse-toast-undo"
            disabled={busy || stale}
            onClick={() => {
              const target = bills.find((item) => item.id === paidBanner.billId);
              if (target) void undoPayment(target, paidBanner.payment.id);
            }}
          >
            <ArrowCounterClockwiseIcon size={13} weight="bold" aria-hidden="true" />
            Undo
          </button>
        </div>
      )}

      <footer className="pulse-footer">
        <small>Product logos identify services and belong to their respective owners.</small>
      </footer>
    </>
  );
}
