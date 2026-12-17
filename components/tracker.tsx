"use client";
import { useEffect, useMemo, useState, useRef, type CSSProperties } from "react";
import {
  api,
  ApiError,
  accountBill,
  type AccountProfile,
  type ApiSubscriptionRow,
  type PaymentRecord,
  type TrackerBill,
} from "../lib/tracker-api";
import {
  ArrowCounterClockwiseIcon,
  CheckIcon,
  PencilSimpleIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import {
  DEFAULT_BILL_CATEGORY,
  type Bill,
  type BillCategory,
  getNextDueDate,
  isBillClosed,
  isEstimatedBill,
  isInTrial,
  monthlyAverageMinorUnits,
} from "../lib/bills";
import {
  agendaEntries,
  billCategory,
  billCategoryLabel,
  billCategorySlug,
  humanDueHeadline,
  stampAngle,
} from "../lib/dashboard";
import { AppHeader } from "./app-header";
import {
  BillDashboard,
  BillLogo,
  billDate,
  billMoney,
  deskStampDate,
  type MarkPaidInput,
  type MarkPaidOutcome,
} from "./bill-dashboard";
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

type LastPaymentNotice = {
  billId: string;
  billName: string;
  payment: PaymentRecord;
  nextDueDate: string | null;
  closed: boolean;
};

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
  const [paidBanner, setPaidBanner] = useState<LastPaymentNotice | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<TrackerBill | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<"all" | BillCategory>("all");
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

  const categoryCounts = useMemo(() => {
    const counts = new Map<BillCategory, number>();
    for (const bill of bills) {
      const slug = billCategorySlug(bill);
      counts.set(slug, (counts.get(slug) ?? 0) + 1);
    }
    return counts;
  }, [bills]);

  const activeCategoryFilter =
    categoryFilter === "all" || categoryCounts.has(categoryFilter)
      ? categoryFilter
      : "all";

  const filteredBills = useMemo(
    () =>
      activeCategoryFilter === "all"
        ? bills
        : bills.filter((bill) => billCategorySlug(bill) === activeCategoryFilter),
    [bills, activeCategoryFilter],
  );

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
      setPaidBanner(null);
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
      setBills((items) =>
        items.map((item) => (item.id === updated.id ? updated : item)),
      );
      const nextDue = getNextDueDate(updated, today);
      setPaidBanner({
        billId: updated.id,
        billName: updated.name,
        payment: data.payment,
        nextDueDate: nextDue,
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
      const data = (await response.json()) as {
        subscription: ApiSubscriptionRow;
      };
      const updated = accountBill(data.subscription);
      setBills((items) =>
        items.map((item) => (item.id === updated.id ? updated : item)),
      );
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

  return (
    <>
      <AppHeader
        account={account}
        onLogout={onLogout}
        busy={logoutBusy}
        activeNav="overview"
        addButton={addButton}
        addDisabled={!ready || busy || stale}
        onAdd={(event) => openForm(null, event.currentTarget)}
      />
      <main id="main" className="desk-wrap desk-main" tabIndex={-1}>
        <div className="desk-intro">
          <div className="desk-intro-copy">
            <h1 id="desk-title">Bill overview</h1>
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
        {paidBanner && (
          <div role="status" className="desk-paid-banner">
            <span
              className="desk-stamp desk-stamp-mini"
              style={{
                "--stamp-angle": `${stampAngle(paidBanner.payment.id)}deg`,
              } as CSSProperties}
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
            busy={busy || stale}
            onEditBill={(bill, trigger) => openForm(bill, trigger)}
            onMarkPaid={markPaid}
            onUndoPayment={undoPayment}
          />
        ) : (
          !error && <p role="status" className="desk-loading">Loading your bills…</p>
        )}
        {ready && (
          <section id="bill-list" className="billList desk-bills" aria-labelledby="desk-bill-list-title">
            <header className="desk-bills-head">
              <div>
                <h2 id="desk-bill-list-title">Your bills</h2>
              </div>
              {bills.length > 0 && (
                <span className="desk-bills-count">
                  {filteredBills.length === bills.length
                    ? `${bills.length} ${bills.length === 1 ? "bill" : "bills"}`
                    : `${filteredBills.length} of ${bills.length} bills`}
                </span>
              )}
            </header>
            {categoryCounts.size > 1 && (
              <div className="desk-category-filter" role="group" aria-label="Filter bills by category">
                <button
                  type="button"
                  aria-pressed={activeCategoryFilter === "all"}
                  onClick={() => setCategoryFilter("all")}
                >
                  All <span>{bills.length}</span>
                </button>
                {[...categoryCounts.entries()].map(([slug, count]) => (
                  <button
                    key={slug}
                    type="button"
                    aria-pressed={activeCategoryFilter === slug}
                    onClick={() => setCategoryFilter(slug)}
                  >
                    {billCategoryLabel(slug)} <span>{count}</span>
                  </button>
                ))}
              </div>
            )}
            {bills.length === 0 && (
              <p className="desk-bills-empty">Add your first bill to see what you’ll owe each month.</p>
            )}
            {filteredBills.map((bill) => {
              const closed = isBillClosed(bill);
              const estimated = isEstimatedBill(bill);
              const trial = !closed && isInTrial(bill, today) ? bill.trialEndDate : undefined;
              const due = getNextDueDate(bill, today);
              const average = monthlyAverageMinorUnits(bill);
              const amount = estimated ? average : bill.amountInMinorUnits;
              return (
                <article key={bill.id} className="desk-bill" data-closed={closed || undefined}>
                  <div className="desk-bill-info">
                    <BillLogo name={bill.name} logo={bill.logo} />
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
                    {!closed && today && (
                      <button
                        type="button"
                        disabled={busy || stale}
                        className="desk-pay-btn"
                        aria-label={`Mark ${bill.name} paid`}
                        onClick={() =>
                          void markPaid(bill, {
                            paidOn: today,
                            ...(due ? { dueDate: due } : {}),
                          })
                        }
                      >
                        <CheckIcon size={14} weight="bold" aria-hidden="true" />
                        <span>Paid</span>
                      </button>
                    )}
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
