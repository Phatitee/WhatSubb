"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react";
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
  DEFAULT_BILL_CATEGORY,
  type Bill,
  getNextDueDate,
  isBillClosed,
} from "../lib/bills";
import { agendaEntries, humanDueHeadline } from "../lib/dashboard";
import { AppHeader } from "./app-header";
import {
  BillDashboard,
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

type LastPaymentNotice = {
  billId: string;
  billName: string;
  payment: PaymentRecord;
  nextDueDate: string | null;
  closed: boolean;
};

export function Tracker({
  account,
  onExpired,
  onLogout,
  logoutBusy,
  accountMessage,
}: {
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
    if (bills.length === 0) return "Add your first bill to start tracking.";
    return humanDueHeadline(agendaEntries(bills, today), today, billMoney);
  }, [bills, ready, today]);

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
        activeNav="schedule"
        addButton={addButton}
        addDisabled={!ready || busy || stale}
        onAdd={(event) => openForm(null, event.currentTarget)}
      />
      <main id="main" className="pulse-main" tabIndex={-1}>
        <div className="pulse-page-head">
          <div>
            <h1>My bills</h1>
            <p className="pulse-page-sub">
              {today ? deskStampDate(today) : ""}
              {headline ? ` · ${headline}` : ""}
            </p>
          </div>
        </div>

        {accountMessage && (
          <p role="alert" className="pulse-banner pulse-banner-alert">
            {accountMessage}
          </p>
        )}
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

        {(stale || (!ready && error)) && (
          <div style={{ marginBottom: 16 }}>
            <button
              type="button"
              className="pulse-btn pulse-btn-surface"
              onClick={() => {
                setFormOpen(false);
                setEditing(null);
                setStale(false);
                setReload((n) => n + 1);
              }}
            >
              {stale ? "Load latest bills" : "Try again"}
            </button>
          </div>
        )}

        {ready && today ? (
          <BillDashboard
            bills={bills}
            today={today}
            busy={busy || stale}
            onEditBill={(bill, trigger) => openForm(bill, trigger)}
            onDeleteBill={remove}
            onMarkPaid={markPaid}
            onUndoPayment={undoPayment}
          />
        ) : (
          !error && (
            <p role="status" className="pulse-loading-card">
              Loading your bills…
            </p>
          )
        )}
      </main>

      {paidBanner && (
        <div role="status" className="pulse-toast">
          <p>
            Marked <strong>{paidBanner.billName}</strong> paid ·{" "}
            {paidBanner.closed
              ? "Bill closed"
              : paidBanner.nextDueDate
                ? `Next due ${billDate(paidBanner.nextDueDate)}`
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
