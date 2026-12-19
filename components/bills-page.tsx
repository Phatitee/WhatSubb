"use client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowCounterClockwiseIcon,
  CheckIcon,
  MagnifyingGlassIcon,
  PencilSimpleIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import {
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
import { formatUpdatedTime } from "../lib/session-cache";
import type { TrackerBill } from "../lib/tracker-api";
import { useRegisterAppHeader } from "./app-shell";
import {
  BillDetail,
  SavedBillNotice,
  BillLogo,
  billDate,
  billMoney,
  billShortDate,
  cycleLabel,
  type ReceiptSelection,
} from "./bill-dashboard";
import { ReceiptInboxLink } from "./receipt-entry";
import { BillForm } from "./bill-form";
import {
  ActionLabel,
  BillsListSkeleton,
  InlineRetryCard,
  prefersReducedMotion,
  useDelayedVisible,
  useSlowWait,
} from "./loading-ui";
import { useSignedInPage } from "./use-bill-mutations";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

export function BillsPageView() {
  const {
    account,
    mode,
    billsLoading,
    billsRefreshing,
    billsError,
    refreshError,
    lastUpdatedAt,
    today,
    loadAll,
    logout,
    bills,
    editing,
    setEditing,
    formOpen,
    setFormOpen,
    busy,
    payingBillId,
    stale,
    setStale,
    notice,
    savedBill,
    error,
    setError,
    paidBanner,
    setPaidToastPaused,
    lastSavedBillId,
    nameInput,
    addButton,
    openForm,
    submitBill,
    markPaid,
    undoPayment,
    remove,
  } = useSignedInPage("confirmation");
  const [search, setSearch] = useState("");
  const [currencyFilter, setCurrencyFilter] = useState<"ALL" | Bill["currency"]>("ALL");
  const [categoryFilter, setCategoryFilter] = useState<"all" | BillCategory>("all");
  const [selectedDetail, setSelectedDetail] = useState<ReceiptSelection | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const prevVisibleIdsRef = useRef<Set<string> | null>(null);
  const rowRefs = useRef<Map<string, HTMLElement>>(new Map());
  const prevRowTops = useRef<Map<string, number>>(new Map());
  const prevOrderKeyRef = useRef<string>("");
  const openedAddParamRef = useRef(false);

  const showAuthChecking = useDelayedVisible(mode === "loading", 250);
  const slowAuthChecking = useSlowWait(mode === "loading", 5000);
  const showBillsSkeleton = useDelayedVisible(mode === "ready" && billsLoading, 250);
  const slowBillsWait = useSlowWait(mode === "ready" && billsLoading, 5000);
  const showUpdatingPill = useDelayedVisible(billsRefreshing, 250);

  // Support deep link from L08 "Enter manually" or Account header "+ Add bill"
  useEffect(() => {
    if (mode !== "ready" || billsLoading || openedAddParamRef.current) return;
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("add") === "1") {
      openedAddParamRef.current = true;
      setEditing(null);
      setFormOpen(true);
      params.delete("add");
      const nextSearch = params.toString();
      window.history.replaceState(
        null,
        "",
        window.location.pathname + (nextSearch ? `?${nextSearch}` : "") + window.location.hash,
      );
    }
  }, [mode, billsLoading, setEditing, setFormOpen]);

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

  const hasActiveFilter =
    search.trim().length > 0 ||
    currencyFilter !== "ALL" ||
    activeCategoryFilter !== "all";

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

  // M08: Fade ONLY newly appearing rows when filtering/searching (never stagger whole list)
  const newlyVisibleIds = useMemo(() => {
    const prev = prevVisibleIdsRef.current;
    if (!prev) return new Set<string>();
    const added = new Set<string>();
    for (const bill of filteredBills) {
      if (!prev.has(bill.id)) added.add(bill.id);
    }
    return added;
  }, [filteredBills]);

  useEffect(() => {
    if (!billsLoading) {
      prevVisibleIdsRef.current = new Set(filteredBills.map((b) => b.id));
    }
  }, [filteredBills, billsLoading]);

  // M11: FLIP-reposition affected rows over 180ms ONLY when visible row order actually
  // changes (e.g. after payment/undo/edit/filter) — never on font swap or identical-order refresh.
  useIsomorphicLayoutEffect(() => {
    const orderKey = filteredBills.map((b) => b.id).join(",");
    const orderChanged =
      prevOrderKeyRef.current !== "" && prevOrderKeyRef.current !== orderKey;
    prevOrderKeyRef.current = orderKey;

    const nextTops = new Map<string, number>();
    const reduced = prefersReducedMotion();
    for (const [id, el] of rowRefs.current.entries()) {
      if (!el.isConnected) continue;
      const top = el.getBoundingClientRect().top;
      nextTops.set(id, top);
      const prevTop = prevRowTops.current.get(id);
      if (orderChanged && !reduced && prevTop !== undefined) {
        const dy = prevTop - top;
        if (Math.abs(dy) >= 4 && Math.abs(dy) < 700) {
          el.getAnimations().forEach((anim) => anim.cancel());
          el.animate(
            [{ transform: `translateY(${dy}px)` }, { transform: "none" }],
            { duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
          );
        }
      }
    }
    prevRowTops.current = nextTops;
  }, [filteredBills]);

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

  function clearFilters() {
    setSearch("");
    setCurrencyFilter("ALL");
    setCategoryFilter("all");
    searchInputRef.current?.focus();
  }

  const handleAdd = useCallback(
    (trigger: HTMLButtonElement) => openForm(null, trigger),
    [openForm],
  );
  const handleLogout = useCallback(() => {
    void logout();
  }, [logout]);

  useRegisterAppHeader({
    account: mode === "ready" ? account : null,
    onLogout: handleLogout,
    busy,
    onAdd: mode === "ready" ? handleAdd : undefined,
    addButton,
    addDisabled: billsLoading || busy || stale,
    authError: mode === "error",
  });

  if (mode === "loading") {
    return (
      <main id="main" className="pulse-main" tabIndex={-1} aria-busy="true">
        {showAuthChecking && (
          <p role="status" className="pulse-loading-card">
            {slowAuthChecking
              ? "Still checking your account — this is taking longer than usual."
              : "Checking your account…"}
          </p>
        )}
      </main>
    );
  }

  if (mode === "error" || !account) {
    return (
      <main id="main" className="pulse-main" tabIndex={-1}>
        <InlineRetryCard
          message="Couldn’t check your account."
          onRetry={() => void loadAll()}
        />
      </main>
    );
  }

  const activeDetailBill = selectedDetail
    ? bills.find((item) => item.id === selectedDetail.entry.bill.id) ?? selectedDetail.entry.bill
    : null;
  const updatedLabel = lastUpdatedAt ? formatUpdatedTime(lastUpdatedAt) : "";

  return (
    <>
      <main
        id="main"
        className="pulse-main"
        tabIndex={-1}
        aria-busy={billsLoading || billsRefreshing}
      >
        <div className="pulse-page-head">
          <div>
            <h1>Your bills</h1>
            <p className="pulse-page-sub pulse-tabular">
              {billsLoading
                ? "Loading recurring items…"
                : hasActiveFilter
                  ? `${filteredBills.length} of ${bills.length} recurring ${bills.length === 1 ? "item" : "items"}`
                  : `${bills.length} recurring ${bills.length === 1 ? "item" : "items"}${presentCurrencies.length > 0 ? ` · ${presentCurrencies.join(" & ")}` : ""}`}
            </p>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            {(showUpdatingPill || updatedLabel) && !billsLoading && (
              <div className="pulse-refresh-meta">
                {showUpdatingPill && (
                  <span className="pulse-updating-pill">
                    <span className="pulse-updating-dot" aria-hidden="true" />
                    Updating…
                  </span>
                )}
                {updatedLabel && !showUpdatingPill && <span>Updated {updatedLabel}</span>}
              </div>
            )}
            <ReceiptInboxLink key={account.id} accountId={account.id} />
          </div>
        </div>

        {savedBill ? (
          <SavedBillNotice bill={savedBill} today={today} updated={Boolean(editing)}
            onView={(entry, trigger) => setSelectedDetail({ entry, trigger })} onEdit={openForm} />
        ) : (
          <p role="status" className={notice ? "pulse-banner pulse-banner-notice" : "sr"}>
            {notice}
          </p>
        )}

        {formOpen && (
          <BillForm
            key={editing?.id ?? "new"}
            existingBills={bills}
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

        {refreshError && !billsLoading && (
          <InlineRetryCard
            message={refreshError}
            retrying={billsRefreshing}
            onRetry={() => void loadAll()}
          />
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

        {(billsLoading || bills.length > 0) && !billsError && (
          <>
            <div className="pulse-toolbar">
              <div className="pulse-search-box">
                <MagnifyingGlassIcon size={18} className="pulse-search-icon" aria-hidden="true" />
                <input
                  ref={searchInputRef}
                  type="search"
                  className="pulse-search-input"
                  aria-label="Search bills"
                  placeholder="Search Netflix, Electricity..."
                  value={search}
                  disabled={billsLoading}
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
          {billsError ? (
            <InlineRetryCard
              message={billsError}
              retrying={billsLoading}
              onRetry={() => void loadAll()}
            />
          ) : billsLoading ? (
            showBillsSkeleton ? (
              <BillsListSkeleton rows={5} slowWait={slowBillsWait} />
            ) : null
          ) : bills.length === 0 ? (
            <div className="pulse-card" style={{ textAlign: "center", padding: "32px 20px" }}>
              <p className="pulse-page-sub" style={{ margin: "0 0 14px" }}>
                Add your first bill to see what you’ll owe each month.
              </p>
              <button
                type="button"
                className="pulse-btn pulse-btn-accent"
                onClick={(event) => openForm(null, event.currentTarget)}
              >
                Add first bill
              </button>
            </div>
          ) : filteredBills.length === 0 ? (
            <div className="pulse-card" style={{ textAlign: "center", padding: "28px 20px" }}>
              <p className="pulse-page-sub" style={{ margin: "0 0 12px" }}>
                No bills match your search or filters.
              </p>
              <button
                type="button"
                className="pulse-btn pulse-btn-sm pulse-btn-surface"
                onClick={clearFilters}
              >
                Clear search and filters
              </button>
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
              const isRowSaved = lastSavedBillId === bill.id;
              const isRowNew = newlyVisibleIds.has(bill.id);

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
                  cls: "pulse-badge pulse-badge-warn",
                };
              } else if (diff !== null && diff > 3) {
                statusBadge = { label: `In ${diff} days`, cls: "pulse-badge pulse-badge-soft" };
              }

              return (
                <article
                  key={bill.id}
                  ref={(el) => {
                    if (el) rowRefs.current.set(bill.id, el);
                    else rowRefs.current.delete(bill.id);
                  }}
                  className={`pulse-bills-row${isRowSaved ? " pulse-row-saved" : isRowNew ? " pulse-row-fade-in" : ""}`}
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
                          <ActionLabel
                            idle="Mark paid"
                            busy="Recording…"
                            isBusy={payingBillId === bill.id}
                          />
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
        <div
          role="status"
          className="pulse-toast"
          onMouseEnter={() => setPaidToastPaused(true)}
          onMouseLeave={() => setPaidToastPaused(false)}
          onFocus={() => setPaidToastPaused(true)}
          onBlur={() => setPaidToastPaused(false)}
        >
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

      {!billsLoading && bills.length > 0 && (
        <footer className="pulse-footer">
          <small>Product logos identify services and belong to their respective owners.</small>
        </footer>
      )}
    </>
  );
}
