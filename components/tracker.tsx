"use client";
import { useEffect, useMemo, useState, useRef } from "react";
import { api, ApiError, accountBill, type AccountProfile, type TrackerBill } from "../lib/tracker-api";
import { PencilSimpleIcon, TrashIcon } from "@phosphor-icons/react";
import {
  type Bill,
  getNextDueDate,
  isBillClosed,
  isEstimatedBill,
  isInTrial,
  monthlyAverageMinorUnits,
} from "../lib/bills";
import { agendaEntries, billCategory, humanDueHeadline } from "../lib/dashboard";
import { AppHeader } from "./app-header";
import { BillDashboard, BillLogo, billDate, billMoney, deskStampDate } from "./bill-dashboard";
import { BillForm } from "./bill-form";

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
      return "Monthly";
    case "annual":
      return "Yearly";
    case "weekly":
      return "Weekly";
    case "every_n_months":
      return `Every ${bill.cycleInterval} months`;
    case "every_n_years":
      return `Every ${bill.cycleInterval} years`;
    case "installments":
      return `${bill.installmentsPaid ?? 0}/${bill.installmentsTotal} installments paid`;
    case "variable":
      return "Monthly estimate";
    case "custom_dates":
      return `${bill.customDates?.length ?? 0} dates per year`;
    case "one_time":
      return "One-time";
  }
}

export function Tracker({ account, onExpired, onLogout, logoutBusy, accountMessage }: {
  account: AccountProfile;
  onExpired: () => void;
  onLogout: () => void;
  logoutBusy: boolean;
  accountMessage: string;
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
    const syncDate = () => setToday(localToday());
    syncDate();
    const timer = window.setInterval(syncDate, 60_000);
    document.addEventListener("visibilitychange", syncDate);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", syncDate);
    };
  }, []);

  useEffect(() => {
    let active = true;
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
        else setError("Couldn’t load your bills. Try again.");
      });
    return () => {
      active = false;
    };
  }, [onExpired, reload]);

  const headline = useMemo(() => {
    if (!ready || !today) return "";
    if (bills.length === 0) return "Your desk is clear — add your first bill to start tracking.";
    return humanDueHeadline(agendaEntries(bills, today), today, billMoney);
  }, [bills, ready, today]);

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
      setNotice(editing ? "Changes saved." : saved.name + " added.");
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
        setError("This bill changed on another device. Load the latest bills before editing.");
      } else {
        setError("Couldn’t save. Check your connection and try again.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function remove(b: TrackerBill) {
    if (!window.confirm("Delete " + b.name + "?")) return;
    await mutate(async () => {
      await api("/subscriptions/" + b.id, "DELETE", undefined, b.version);
      setBills((items) => items.filter((item) => item.id !== b.id));
      if (editing?.id === b.id) setFormOpen(false);
      setNotice("Bill deleted.");
    });
  }

  return (
    <>
      <AppHeader
        account={account}
        onLogout={onLogout}
        busy={logoutBusy}
        addButton={addButton}
        addDisabled={!ready || busy || stale}
        onAdd={(event) => openForm(null, event.currentTarget)}
      />
      <main id="main" className="desk-wrap desk-main" tabIndex={-1}>
        <div className="desk-intro">
          <div className="desk-intro-copy">
            <h1 id="desk-title">Bill calendar</h1>
            {headline && <p className="desk-headline">{headline}</p>}
          </div>
          {today && (
            <time className="desk-today-stamp" dateTime={today}>
              {deskStampDate(today)}
            </time>
          )}
        </div>
        {accountMessage && <p role="alert" className="message desk-alert">{accountMessage}</p>}
        <p role="status" className={notice ? "message desk-notice" : "sr"}>{notice}</p>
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
        {(stale || (!ready && error)) && (
          <button
            className="secondary desk-reload"
            onClick={() => {
              setFormOpen(false);
              setEditing(null);
              setStale(false);
              setReload((n) => n + 1);
            }}
          >
            {stale ? "Load latest bills" : "Try again"}
          </button>
        )}
        {ready && today ? (
          <BillDashboard
            bills={bills}
            today={today}
            onEditBill={(bill, trigger) => {
              const found = bills.find((item) => item.id === bill.id);
              if (found) openForm(found, trigger);
            }}
          />
        ) : (
          !error && <p role="status" className="desk-loading">Loading your bills…</p>
        )}
        {ready && (
          <section id="bill-list" className="billList desk-bills" aria-labelledby="desk-bill-list-title">
            <header className="desk-bills-head">
              <div>
                <h2 id="desk-bill-list-title">Your bills</h2>
                {/* TODO(C-05): Add category filter tabs once persisted categories exist in the API. */}
              </div>
              {bills.length > 0 && (
                <span className="desk-bills-count">
                  {bills.length} {bills.length === 1 ? "bill" : "bills"}
                </span>
              )}
            </header>
            {bills.length === 0 && (
              <p className="desk-bills-empty">Add your first bill to see what you’ll owe each month.</p>
            )}
            {bills.map((bill) => {
              const closed = isBillClosed(bill);
              const estimated = isEstimatedBill(bill);
              const trial = !closed && isInTrial(bill, today) ? bill.trialEndDate : undefined;
              const due = getNextDueDate(bill, today);
              const average = monthlyAverageMinorUnits(bill);
              const amount = estimated ? average : bill.amountInMinorUnits;
              return (
                <article key={bill.id} className="desk-bill" data-closed={closed || undefined}>
                  <div className="desk-bill-info">
                    <BillLogo name={bill.name} />
                    <div className="desk-bill-title">
                      <strong>{bill.name}</strong>
                      <small>{billCategory(bill)} · {cycleLabel(bill)}</small>
                    </div>
                  </div>
                  <div className="desk-bill-date">
                    {trial ? (
                      <>
                        <strong data-tone="trial">Trial ends {billDate(trial)}</strong>
                        {due && <small>First charge {billDate(due)}</small>}
                      </>
                    ) : closed ? (
                      <span className="desk-bill-muted">Closed</span>
                    ) : due ? (
                      <time dateTime={due} data-overdue={due < today || undefined}>
                        {due < today && "Overdue · "}{billDate(due)}
                      </time>
                    ) : (
                      <span className="desk-bill-muted">No due date</span>
                    )}
                  </div>
                  <div className="desk-bill-amount">
                    <strong>{billMoney(amount, bill.currency)} <small>{bill.currency}</small></strong>
                    {estimated
                      ? <small>Estimate</small>
                      : !closed && bill.cycle !== "monthly" && bill.cycle !== "one_time" &&
                        <small>{billMoney(average, bill.currency)} / mo</small>}
                  </div>
                  <div className="desk-bill-actions">
                    <button
                      type="button"
                      disabled={busy || stale}
                      className="desk-icon"
                      aria-label={"Edit " + bill.name}
                      onClick={(event) => openForm(bill, event.currentTarget)}
                    >
                      <PencilSimpleIcon size={17} />
                    </button>
                    <button
                      type="button"
                      disabled={busy || stale}
                      className="desk-icon"
                      aria-label={"Delete " + bill.name}
                      onClick={() => void remove(bill)}
                    >
                      <TrashIcon size={17} />
                    </button>
                  </div>
                </article>
              );
            })}
          </section>
        )}
      </main>
      <footer className="desk-wrap desk-footer">
        <small>Product logos identify services and belong to their respective owners.</small>
      </footer>
    </>
  );
}
