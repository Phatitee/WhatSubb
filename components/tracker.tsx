"use client";
import { useEffect, useState } from "react";
import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react";
import {
  api,
  ApiError,
  accountBill,
  type AccountProfile,
} from "../lib/tracker-api";
import { AppHeader } from "./app-header";
import { BillDashboard, BillLogo, billDate } from "./bill-dashboard";
import { BillForm, type Starter } from "./bill-form";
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
  const [starter, setStarter] = useState<Starter>();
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
    savedBill,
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
  } = useBillMutations({ today, onExpired, saveFocus: "confirmation" });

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

  return (
    <>
      <AppHeader
        account={account}
        onLogout={onLogout}
        busy={logoutBusy}
        activeNav="schedule"
        addButton={addButton}
        addDisabled={!ready || busy || stale}
        onAdd={(event) => {
          setStarter(undefined);
          openForm(null, event.currentTarget);
        }}
      />
      <main id="main" className="pulse-main" tabIndex={-1}>
        <div className="pulse-page-head">
          <h1>My bills</h1>
        </div>

        {accountMessage && (
          <p role="alert" className="pulse-banner pulse-banner-alert">
            {accountMessage}
          </p>
        )}
        {!savedBill && <p role="status" className={notice ? "pulse-banner pulse-banner-notice" : "sr"}>
          {notice}
        </p>}

        {formOpen && (
          <BillForm
            starter={starter}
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

        {ready && today && bills.length === 0 ? (
          <section hidden={formOpen} className="pulse-card-dark pulse-first-bill">
            <h2>Start your schedule</h2>
            <p>Enter a name and amount for a monthly bill. You can change the currency and cycle or add a due date later.</p>
            <button type="button" className="pulse-btn pulse-btn-accent pulse-btn-full"
              disabled={busy || stale}
              onClick={event => { setStarter(undefined); openForm(null, event.currentTarget); }}>
              Add your first bill
            </button>
            <div className="pulse-template-row">
              {(["Netflix", "Electricity (MEA)", undefined] as const).map(choice => (
                <button key={choice ?? "custom"} type="button" className="pulse-tpl-chip"
                  disabled={busy || stale}
                  onClick={event => { setStarter(choice); openForm(null, event.currentTarget); }}>
                  {choice && <BillLogo name={choice} size="xs" />}
                  {choice === "Electricity (MEA)" ? "Electricity" : choice ?? "Custom"}
                </button>
              ))}
            </div>
          </section>
        ) : ready && today ? (
          <BillDashboard
            savedBill={savedBill}
            updated={Boolean(editing)}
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
