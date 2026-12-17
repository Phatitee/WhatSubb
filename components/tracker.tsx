"use client";
import { useEffect, useMemo, useState } from "react";
import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react";
import {
  api,
  ApiError,
  accountBill,
  type AccountProfile,
} from "../lib/tracker-api";
import { agendaEntries, humanDueHeadline } from "../lib/dashboard";
import { AppHeader } from "./app-header";
import {
  BillDashboard,
  billDate,
  billMoney,
  deskStampDate,
} from "./bill-dashboard";
import { BillForm } from "./bill-form";
import { localToday, useBillMutations } from "./use-bill-mutations";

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
  const [reload, setReload] = useState(0);
  const [ready, setReady] = useState(false);
  const [today, setToday] = useState("");
  const {
    bills,
    setBills,
    editing,
    setEditing,
    formOpen,
    setFormOpen,
    busy,
    stale,
    setStale,
    notice,
    error,
    setError,
    paidBanner,
    nameInput,
    addButton,
    openForm,
    submitBill,
    markPaid,
    undoPayment,
    remove,
  } = useBillMutations({ today, onExpired });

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
  }, [onExpired, reload, setBills, setError]);

  const headline = useMemo(() => {
    if (!ready || !today) return "";
    if (bills.length === 0) return "Add your first bill to start tracking.";
    return humanDueHeadline(agendaEntries(bills, today), today, billMoney);
  }, [bills, ready, today]);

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
