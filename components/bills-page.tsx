"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowCounterClockwiseIcon,
  CheckIcon,
  MagnifyingGlassIcon,
  PencilSimpleIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import {
  DEFAULT_BILL_CATEGORY,
  getNextDueDate,
  isBillClosed,
  isEstimatedBill,
  isInTrial,
  monthlyAverageMinorUnits,
  type Bill,
  type BillCategory,
} from "../lib/bills";
import { daysUntil } from "../lib/cycles";
import {
  billCategory,
  billCategoryLabel,
  billCategorySlug,
  type BillOccurrence,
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
  billDate,
  billMoney,
  billShortDate,
  cycleLabel,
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

type LastPaymentNotice = {
  billId: string;
  billName: string;
  payment: PaymentRecord;
  nextDueDate: string | null;
  closed: boolean;
};

export function BillsPageView() {
  const [account, setAccount] = useState<AccountProfile | null>(null);
  const [mode, setMode] = useState<"loading" | "ready" | "error">("loading");
  const [bills, setBills] = useState<TrackerBill[]>([]);
  const [today, setToday] = useState("");
  const [search, setSearch] = useState("");
  const [currencyFilter, setCurrencyFilter] = useState<"ALL" | Bill["currency"]>("ALL");
  const [categoryFilter, setCategoryFilter] = useState<"all" | BillCategory>("all");
  const [selectedDetail, setSelectedDetail] = useState<ReceiptSelection | null>(null);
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
    setToday(localToday());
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

  const presentCurrencies = useMemo(() => {
    const set = new Set<Bill["currency"]>();
    for (const bill of bills) set.add(bill.currency);
    return (["THB", "USD"] as const).filter((code) => set.has(code));
  }, [bills]);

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

  const filteredBills = useMemo(() => {
    const query = search.trim().toLowerCase();
    return bills
      .filter((bill) => {
        if (currencyFilter !== "ALL" && bill.currency !== currencyFilter) return false;
        if (activeCategoryFilter !== "all" && billCategorySlug(bill) !== activeCategoryFilter) {
          return false;
        }
        if (query) {
          const hay = `${bill.name} ${billCategory(bill)} ${cycleLabel(bill)}`.toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const closedA = isBillClosed(a) ? 1 : 0;
        const closedB = isBillClosed(b) ? 1 : 0;
        if (closedA !== closedB) return closedA - closedB;
        const dueA = (today ? getNextDueDate(a, today) : a.nextBillingDate) || "9999-12-31";
        const dueB = (today ? getNextDueDate(b, today) : b.nextBillingDate) || "9999-12-31";
        return dueA.localeCompare(dueB) || a.name.localeCompare(b.name);
      });
  }, [bills, currencyFilter, activeCategoryFilter, search, today]);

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

  function openBillDetail(bill: TrackerBill, trigger: HTMLButtonElement) {
    const due = (today ? getNextDueDate(bill, today) : bill.nextBillingDate) || today;
    const trial = !isBillClosed(bill) && today && isInTrial(bill, today) ? bill.trialEndDate : undefined;
    const estimated = isEstimatedBill(bill);
    const amount = estimated ? monthlyAverageMinorUnits(bill) : bill.amountInMinorUnits;
    const entry: BillOccurrence<TrackerBill> = {
      bill,
      date: due || today,
      amountInMinorUnits: amount,
      trialEnds: Boolean(trial && due && trial === due),
    };
    setSelectedDetail({ entry, trigger });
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
            Loading your bills…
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
            Couldn’t load your bills.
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

  const activeDetailBill = selectedDetail
    ? bills.find((item) => item.id === selectedDetail.entry.bill.id) ?? selectedDetail.entry.bill
    : null;

  return (
    <>
      <AppHeader
        account={account}
        onLogout={() => void logout()}
        busy={busy}
        activeNav="bills"
        addButton={addButton}
        addDisabled={busy || stale}
        onAdd={(event) => openForm(null, event.currentTarget)}
      />
      <main id="main" className="pulse-main" tabIndex={-1}>
        <div className="pulse-page-head">
          <div>
            <h1>Your bills</h1>
            <p className="pulse-page-sub">
              {bills.length} recurring {bills.length === 1 ? "item" : "items"}
              {presentCurrencies.length > 0 ? ` · ${presentCurrencies.join(" & ")}` : ""}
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

        {stale && (
          <div style={{ marginBottom: 16 }}>
            <button
              type="button"
              className="pulse-btn pulse-btn-surface"
              onClick={() => {
                setFormOpen(false);
                setEditing(null);
                setStale(false);
                void loadAll();
              }}
            >
              Load latest bills
            </button>
          </div>
        )}

        {bills.length > 0 && (
          <>
            <div className="pulse-toolbar">
              <div className="pulse-search-box">
                <MagnifyingGlassIcon size={18} className="pulse-search-icon" aria-hidden="true" />
                <input
                  type="search"
                  className="pulse-search-input"
                  aria-label="Search bills"
                  placeholder="Search Netflix, Electricity..."
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
              {presentCurrencies.length > 1 && (
                <div className="pulse-seg" role="group" aria-label="Filter by currency">
                  <button
                    type="button"
                    className="pulse-seg-btn"
                    aria-pressed={currencyFilter === "ALL"}
                    onClick={() => setCurrencyFilter("ALL")}
                  >
                    All
                  </button>
                  {presentCurrencies.map((code) => (
                    <button
                      key={code}
                      type="button"
                      className="pulse-seg-btn"
                      aria-pressed={currencyFilter === code}
                      onClick={() => setCurrencyFilter(code)}
                    >
                      {code}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {categoryCounts.size > 1 && (
              <div
                className="pulse-chip-scroll"
                role="group"
                aria-label="Filter bills by category"
              >
                <button
                  type="button"
                  className="pulse-filter-chip"
                  aria-pressed={activeCategoryFilter === "all"}
                  onClick={() => setCategoryFilter("all")}
                >
                  All <span className="pulse-filter-count">{bills.length}</span>
                </button>
                {[...categoryCounts.entries()].map(([slug, count]) => (
                  <button
                    key={slug}
                    type="button"
                    className="pulse-filter-chip"
                    aria-pressed={activeCategoryFilter === slug}
                    onClick={() => setCategoryFilter(slug)}
                  >
                    {billCategoryLabel(slug)}{" "}
                    <span className="pulse-filter-count">{count}</span>
                  </button>
                ))}
              </div>
            )}
          </>
        )}

        <section className="billList pulse-bills-list" aria-label="All bills">
          {bills.length === 0 ? (
            <div className="pulse-card" style={{ textAlign: "center", padding: "32px 20px" }}>
              <p className="pulse-page-sub" style={{ margin: 0 }}>
                Add your first bill to see what you’ll owe each month.
              </p>
            </div>
          ) : filteredBills.length === 0 ? (
            <div className="pulse-card" style={{ textAlign: "center", padding: "28px 20px" }}>
              <p className="pulse-page-sub" style={{ margin: 0 }}>
                No bills match your search or filters.
              </p>
            </div>
          ) : (
            filteredBills.map((bill) => {
              const closed = isBillClosed(bill);
              const estimated = isEstimatedBill(bill);
              const trial = !closed && today && isInTrial(bill, today) ? bill.trialEndDate : undefined;
              const due = today ? getNextDueDate(bill, today) : bill.nextBillingDate;
              const average = monthlyAverageMinorUnits(bill);
              const amount = estimated ? average : bill.amountInMinorUnits;
              const isOverdue = Boolean(!closed && due && today && due < today);
              const diff = due && today ? daysUntil(today, due) : null;

              let statusBadge: { label: string; cls: string } | null = null;
              if (closed) {
                statusBadge = { label: "Closed", cls: "pulse-badge pulse-badge-soft" };
              } else if (isOverdue && diff !== null) {
                const late = Math.abs(diff);
                statusBadge = {
                  label: late === 1 ? "1 day overdue" : `${late} days overdue`,
                  cls: "pulse-badge pulse-badge-overdue",
                };
              } else if (trial) {
                statusBadge = {
                  label: `Trial ends ${billDate(trial)}`,
                  cls: "pulse-badge pulse-badge-trial",
                };
              } else if (diff !== null && diff === 0) {
                statusBadge = { label: "Due today", cls: "pulse-badge pulse-badge-lime" };
              } else if (diff !== null && diff > 0 && diff <= 3) {
                statusBadge = {
                  label: diff === 1 ? "Tomorrow" : `In ${diff} days`,
                  cls: "pulse-badge pulse-badge-lime",
                };
              } else if (diff !== null && diff > 3) {
                statusBadge = { label: `In ${diff} days`, cls: "pulse-badge pulse-badge-soft" };
              }

              return (
                <article
                  key={bill.id}
                  className="pulse-bills-row"
                  data-tone={isOverdue ? "late" : undefined}
                  data-closed={closed || undefined}
                >
                  <button
                    type="button"
                    className="pulse-bills-row-main"
                    aria-haspopup="dialog"
                    onClick={(event) => openBillDetail(bill, event.currentTarget)}
                  >
                    <BillLogo name={bill.name} logo={bill.logo} />
                    <div className="pulse-bill-mid">
                      <div className="pulse-bill-name-row">
                        <span className="pulse-bill-name">{bill.name}</span>
                        {statusBadge && (
                          <span className={statusBadge.cls}>{statusBadge.label}</span>
                        )}
                      </div>
                      <div className="pulse-bill-meta">
                        {billCategory(bill)} · {cycleLabel(bill)}
                        {trial && due
                          ? ` · First charge ${billDate(due)}`
                          : due && !closed
                            ? ` · Due ${billDate(due)}`
                            : ""}
                      </div>
                    </div>
                  </button>

                  <div className="pulse-bills-row-right">
                    <div className="pulse-bill-right">
                      <span className="pulse-bill-price">
                        {billMoney(amount, bill.currency)}
                      </span>
                      <span className="pulse-bill-subprice">
                        {estimated
                          ? `${bill.currency} · Estimate`
                          : !closed && bill.cycle !== "monthly" && bill.cycle !== "one_time"
                            ? `${billMoney(average, bill.currency)} / mo`
                            : bill.currency}
                      </span>
                    </div>

                    <div className="pulse-bills-row-actions">
                      {!closed && today && (
                        <button
                          type="button"
                          disabled={busy || stale}
                          className="pulse-quick-pay"
                          aria-label={`Mark ${bill.name} paid`}
                          onClick={() =>
                            void markPaid(bill, {
                              paidOn: today,
                              ...(due ? { dueDate: due } : {}),
                            })
                          }
                        >
                          <CheckIcon size={13} weight="bold" aria-hidden="true" />
                          <span>Mark paid</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy || stale}
                        className="pulse-btn-icon"
                        aria-label={"Edit " + bill.name}
                        onClick={(event) => openForm(bill, event.currentTarget)}
                      >
                        <PencilSimpleIcon size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        disabled={busy || stale}
                        className="pulse-btn-icon"
                        aria-label={"Delete " + bill.name}
                        onClick={() => void remove(bill)}
                      >
                        <TrashIcon size={16} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </article>
              );
            })
          )}
        </section>

        {selectedDetail && activeDetailBill && (
          <BillDetail
            selection={selectedDetail}
            currentBill={activeDetailBill}
            today={today}
            busy={busy || stale}
            onClose={() => setSelectedDetail(null)}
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
