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
import {
  ActionLabel,
  BillsListSkeleton,
  InlineRetryCard,
  prefersReducedMotion,
  useDelayedVisible,
  useSlowWait,
} from "./loading-ui";
import { useSignedInPage } from "./use-bill-mutations";
import { ApiError } from "../lib/tracker-api";
import { billsCatalog } from "../lib/i18n/messages/bills";
import { scheduleCatalog } from "../lib/i18n/messages/schedule";
import { useCatalog, useLocale, useMessages } from "../lib/i18n/react";
import type { BillPreset } from "./add-flow-context";
import { HOME_SPACE, billsInSpace, type Space } from "../lib/spaces";
import { isUuid, type Vehicle } from "../lib/vehicles";
import { vehiclesApi } from "../lib/vehicles-api";
import { paymentMethodsCatalog } from "../lib/i18n/messages/payment-methods";
import { MethodSwatch, methodTitle } from "./payment-methods";
import { usePaymentMethods } from "./use-payment-methods";
import { useSpaces } from "./use-spaces";
import { forgetVehicle, storeVehicle, useVehicles } from "./use-vehicles";
import {
  ArchiveVehicleDialog,
  ManageSpacesDialog,
  SpacePicker,
  VehicleEditorDialog,
  VehicleHeader,
  VehiclesView,
  spaceKey,
} from "./spaces";

/**
 * The filter lives in the URL so Back and refresh keep it: ?space=vehicles&vehicle=<id>,
 * ?space=home, or ?space=<id of one of the user's spaces>.
 */
function readSpaceFromUrl(): Space {
  if (typeof window === "undefined") return { kind: "all" };
  const params = new URLSearchParams(window.location.search);
  const space = params.get("space");
  if (space === HOME_SPACE) return { kind: "home" };
  if (isUuid(space)) return { kind: "custom", spaceId: space };
  if (space !== "vehicles") return { kind: "all" };
  const vehicle = params.get("vehicle");
  return isUuid(vehicle) ? { kind: "vehicles", vehicleId: vehicle } : { kind: "vehicles" };
}

function writeSpaceToUrl(space: Space) {
  const params = new URLSearchParams(window.location.search);
  params.delete("space");
  params.delete("vehicle");
  if (space.kind === "custom") params.set("space", space.spaceId);
  else if (space.kind !== "all") params.set("space", space.kind);
  if (space.kind === "vehicles" && space.vehicleId) params.set("vehicle", space.vehicleId);
  const query = params.toString();
  window.history.pushState(null, "", window.location.pathname + (query ? `?${query}` : "") + window.location.hash);
}

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

export function BillsPageView() {
  const { locale } = useLocale();
  const common = useMessages();
  const t = useCatalog(billsCatalog).page;
  const sched = useCatalog(scheduleCatalog);
  const loadT = sched.loading;
  const calT = sched.calendar;
  const [space, setSpaceState] = useState<Space>({ kind: "all" });
  const vehicleState = useVehicles();
  const vehicles = vehicleState.vehicles;
  const selectedVehicle: Vehicle | null =
    space.kind === "vehicles" && space.vehicleId
      ? (vehicles?.find((v) => v.id === space.vehicleId) ?? null)
      : null;
  const spaceState = useSpaces();
  const customSpace =
    space.kind === "custom" ? (spaceState.spaces?.find((s) => s.id === space.spaceId) ?? null) : null;
  // + starts a bill in what the page is showing. All Bills is only a filter, so it starts an
  // ordinary bill. The user can still change it in the form.
  const presetChoice = space.kind === "vehicles" ? "vehicle" : space.kind === "home" ? HOME_SPACE : customSpace?.id;
  const presetVehicleId = selectedVehicle && selectedVehicle.archivedAt === null ? selectedVehicle.id : undefined;
  const addContext = useMemo<BillPreset | undefined>(
    () => (presetChoice ? { choice: presetChoice, vehicleId: presetVehicleId } : undefined),
    [presetChoice, presetVehicleId],
  );
  const groupName = space.kind === "home" ? t.homeGroup : (customSpace?.name ?? null);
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
    formOpen,
    busy,
    payingBillId,
    stale,
    loadLatest,
    notice,
    savedBill,
    error,
    paidBanner,
    setPaidToastPaused,
    lastSavedBillId,
    addButton,
    openForm,
    markPaid,
    undoPayment,
    remove,
  } = useSignedInPage("confirmation", addContext);
  const [vehicleNotice, setVehicleNotice] = useState("");
  const [vehicleBusy, setVehicleBusy] = useState(false);
  const [editor, setEditor] = useState<{ vehicle: Vehicle | null; trigger: HTMLElement | null } | null>(null);
  const [managing, setManaging] = useState<{ trigger: HTMLElement | null } | null>(null);
  const [archiving, setArchiving] = useState<{ vehicle: Vehicle; trigger: HTMLElement | null } | null>(null);

  useEffect(() => {
    setSpaceState(readSpaceFromUrl());
    const onPop = () => setSpaceState(readSpaceFromUrl());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const setSpace = useCallback((next: Space) => {
    setSpaceState((current) => {
      if (spaceKey(current) !== spaceKey(next)) writeSpaceToUrl(next);
      return next;
    });
    setVehicleNotice("");
    window.scrollTo({ top: 0 });
  }, []);

  const scopedBills = useMemo(() => billsInSpace(bills, space), [bills, space]);
  const vehicleNames = useMemo(
    () => new Map((vehicles ?? []).map((v) => [v.id, v.archivedAt ? t.archivedSuffix(v.name) : v.name])),
    [vehicles, t],
  );
  const showVehicleList = space.kind === "vehicles" && !space.vehicleId;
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
      openForm(null, addButton.current, undefined, addContext);
      params.delete("add");
      const nextSearch = params.toString();
      window.history.replaceState(
        null,
        "",
        window.location.pathname + (nextSearch ? `?${nextSearch}` : "") + window.location.hash,
      );
    }
  }, [mode, billsLoading, openForm, addButton, addContext]);

  const presentCurrencies = useMemo(() => {
    const set = new Set<Bill["currency"]>();
    for (const bill of bills) set.add(bill.currency);
    return (["THB", "USD"] as const).filter((code) => set.has(code));
  }, [bills]);

  const categoryCounts = useMemo(() => {
    const counts = new Map<BillCategory, number>();
    for (const bill of scopedBills) {
      const slug = billCategorySlug(bill);
      counts.set(slug, (counts.get(slug) ?? 0) + 1);
    }
    return counts;
  }, [scopedBills]);

  // C-07: "none" shows the bills without a method. A deleted method's filter falls back to all.
  const paymentText = useCatalog(paymentMethodsCatalog);
  const { methods } = usePaymentMethods();
  const [methodFilter, setMethodFilter] = useState("all");
  const methodOf = useCallback(
    (bill: Bill) => methods?.find((m) => m.id === bill.paymentMethodId) ?? null,
    [methods],
  );
  const activeMethodFilter =
    methodFilter === "none" || methods?.some((m) => m.id === methodFilter) ? methodFilter : "all";

  const activeCategoryFilter =
    categoryFilter === "all" || categoryCounts.has(categoryFilter)
      ? categoryFilter
      : "all";

  const hasActiveFilter =
    search.trim().length > 0 ||
    currencyFilter !== "ALL" ||
    activeCategoryFilter !== "all" ||
    activeMethodFilter !== "all";

  const filteredBills = useMemo(() => {
    const query = search.trim().toLowerCase();
    return scopedBills
      .filter((bill) => {
        if (currencyFilter !== "ALL" && bill.currency !== currencyFilter) return false;
        if (activeCategoryFilter !== "all" && billCategorySlug(bill) !== activeCategoryFilter) {
          return false;
        }
        const method = methodOf(bill);
        if (activeMethodFilter !== "all" && (method?.id ?? "none") !== activeMethodFilter) return false;
        if (query) {
          const vehicleName = bill.vehicleId ? (vehicleNames.get(bill.vehicleId) ?? "") : "";
          const hay = `${bill.name} ${billCategory(bill, locale)} ${cycleLabel(bill, locale)} ${vehicleName} ${method ? methodTitle(method) : ""}`.toLowerCase();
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
  }, [scopedBills, currencyFilter, activeCategoryFilter, activeMethodFilter, methodOf, search, today, vehicleNames, locale]);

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
    setMethodFilter("all");
    searchInputRef.current?.focus();
  }

  const handleAdd = useCallback(
    (trigger: HTMLButtonElement) => openForm(null, trigger, undefined, addContext),
    [openForm, addContext],
  );
  function addBillForVehicle(vehicle: Vehicle, trigger: HTMLButtonElement) {
    openForm(null, trigger, undefined, { choice: "vehicle", vehicleId: vehicle.id });
  }

  async function restoreVehicle(vehicle: Vehicle) {
    if (vehicleBusy) return;
    setVehicleBusy(true);
    setVehicleNotice("");
    try {
      const restored = await vehiclesApi.restore(vehicle);
      storeVehicle(restored);
      setVehicleNotice(t.vehicleRestored(restored.name));
    } catch (e) {
      setVehicleNotice(
        e instanceof ApiError && e.code === "vehicle_name_taken"
          ? t.vehicleRestoreTaken(vehicle.name)
          : t.vehicleRestoreFailed,
      );
      void vehicleState.refresh();
    } finally {
      setVehicleBusy(false);
    }
  }

  async function deleteVehicle(vehicle: Vehicle) {
    if (vehicleBusy) return;
    if (!window.confirm(t.vehicleDeleteConfirm(vehicle.name))) return;
    setVehicleBusy(true);
    setVehicleNotice("");
    try {
      await vehiclesApi.remove(vehicle);
      forgetVehicle(vehicle.id);
      setSpace({ kind: "vehicles" });
      setVehicleNotice(t.vehicleDeleted(vehicle.name));
    } catch (e) {
      setVehicleNotice(
        e instanceof ApiError && e.code === "vehicle_has_bills"
          ? t.vehicleDeleteHasBills
          : t.vehicleDeleteFailed,
      );
      void vehicleState.refresh();
      void loadAll();
    } finally {
      setVehicleBusy(false);
    }
  }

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
            {slowAuthChecking ? loadT.checkingAccountSlow : loadT.checkingAccount}
          </p>
        )}
      </main>
    );
  }

  if (mode === "error" || !account) {
    return (
      <main id="main" className="pulse-main" tabIndex={-1}>
        <InlineRetryCard
          message={loadT.checkAccountFailed}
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
            <h1>{t.title}</h1>
            <p className="pulse-page-sub pulse-tabular">
              {billsLoading
                ? t.loadingItems
                : showVehicleList
                  ? t.vehicleCount((vehicles ?? []).filter((v) => v.archivedAt === null).length)
                  : hasActiveFilter || space.kind !== "all"
                  ? t.filteredCount(filteredBills.length, bills.length)
                  : t.totalCount(bills.length, presentCurrencies.join(" & "))}
            </p>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            {(showUpdatingPill || updatedLabel) && !billsLoading && (
              <div className="pulse-refresh-meta">
                {showUpdatingPill && (
                  <span className="pulse-updating-pill">
                    <span className="pulse-updating-dot" aria-hidden="true" />
                    {loadT.updating}
                  </span>
                )}
                {updatedLabel && !showUpdatingPill && <span>{loadT.updatedAt(updatedLabel)}</span>}
              </div>
            )}
            <ReceiptInboxLink key={account.id} accountId={account.id} />
          </div>
        </div>

        {savedBill ? (
          <SavedBillNotice accountReminders={account.remindersEnabled !== false} bill={savedBill} today={today} updated={Boolean(editing)}
            onView={(entry, trigger) => setSelectedDetail({ entry, trigger })} onEdit={openForm} />
        ) : (
          <p role="status" className={notice || vehicleNotice ? "pulse-banner pulse-banner-notice" : "sr"}>
            {notice || vehicleNotice}
          </p>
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

        {!billsError && (
          <div className="pulse-space-row">
            <SpacePicker
              space={space}
              spaces={spaceState.spaces}
              loadError={spaceState.error}
              onRetry={() => void spaceState.refresh()}
              bills={bills}
              onChange={setSpace}
              onManage={(trigger) => setManaging({ trigger })}
            />
          </div>
        )}

        {space.kind === "vehicles" && space.vehicleId && !selectedVehicle && !vehicleState.loading && (
          <div className="pulse-card pulse-vehicle-empty">
            <p className="pulse-page-sub">
              {vehicleState.error ? t.vehicleUnavailableError : t.vehicleUnavailableGone}
            </p>
            <button
              type="button"
              className="pulse-btn pulse-btn-sm pulse-btn-surface"
              onClick={() => (vehicleState.error ? void vehicleState.refresh() : setSpace({ kind: "vehicles" }))}
            >
              {vehicleState.error ? common.actions.retry : t.showAllVehicles}
            </button>
          </div>
        )}

        {space.kind === "custom" && !customSpace && !spaceState.loading && (
          <div className="pulse-card pulse-vehicle-empty">
            <p className="pulse-page-sub">
              {spaceState.error ? t.spaceUnavailableError : t.spaceUnavailableGone}
            </p>
            <button
              type="button"
              className="pulse-btn pulse-btn-sm pulse-btn-surface"
              onClick={() => (spaceState.error ? void spaceState.refresh() : setSpace({ kind: "all" }))}
            >
              {spaceState.error ? common.actions.retry : t.showAllBills}
            </button>
          </div>
        )}

        {selectedVehicle && (
          <VehicleHeader
            vehicle={selectedVehicle}
            bills={bills}
            today={today}
            busy={busy || stale || vehicleBusy}
            onBack={() => setSpace({ kind: "vehicles" })}
            onEdit={(trigger) => setEditor({ vehicle: selectedVehicle, trigger })}
            onArchive={(trigger) => setArchiving({ vehicle: selectedVehicle, trigger })}
            onDelete={() => void deleteVehicle(selectedVehicle)}
            onRestore={() => void restoreVehicle(selectedVehicle)}
            onAddBill={(trigger) => addBillForVehicle(selectedVehicle, trigger)}
          />
        )}

        {showVehicleList && (
          <VehiclesView
            vehicles={vehicles}
            loading={vehicleState.loading}
            error={vehicleState.error}
            onRetry={() => void vehicleState.refresh()}
            bills={bills}
            today={today}
            onOpen={(vehicle) => setSpace({ kind: "vehicles", vehicleId: vehicle.id })}
            onAdd={(trigger) => setEditor({ vehicle: null, trigger })}
            onRestore={(vehicle) => void restoreVehicle(vehicle)}
          />
        )}

        {stale && (
          <div style={{ marginBottom: 16 }}>
            <button
              type="button"
              className="pulse-btn pulse-btn-surface"
              onClick={loadLatest}
            >
              {t.loadLatest}
            </button>
          </div>
        )}

        {!showVehicleList && (billsLoading || scopedBills.length > 0) && !billsError && (
          <>
            <div className="pulse-toolbar">
              <div className="pulse-search-box">
                <MagnifyingGlassIcon size={18} className="pulse-search-icon" aria-hidden="true" />
                <input
                  ref={searchInputRef}
                  type="search"
                  className="pulse-search-input"
                  aria-label={t.searchAria}
                  placeholder={t.searchPlaceholder}
                  value={search}
                  disabled={billsLoading}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
              {presentCurrencies.length > 1 && (
                <div className="pulse-seg" role="group" aria-label={t.filterCurrencyAria}>
                  <button
                    type="button"
                    className="pulse-seg-btn"
                    aria-pressed={currencyFilter === "ALL"}
                    onClick={() => setCurrencyFilter("ALL")}
                  >
                    {t.all}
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
                aria-label={t.filterCategoryAria}
              >
                <button
                  type="button"
                  className="pulse-filter-chip"
                  aria-pressed={activeCategoryFilter === "all"}
                  onClick={() => setCategoryFilter("all")}
                >
                  {t.all} <span className="pulse-filter-count">{scopedBills.length}</span>
                </button>
                {[...categoryCounts.entries()].map(([slug, count]) => (
                  <button
                    key={slug}
                    type="button"
                    className="pulse-filter-chip"
                    aria-pressed={activeCategoryFilter === slug}
                    onClick={() => setCategoryFilter(slug)}
                  >
                    {billCategoryLabel(slug, locale)}{" "}
                    <span className="pulse-filter-count">{count}</span>
                  </button>
                ))}
              </div>
            )}

            {methods && methods.length > 0 && !billsLoading && (
              <div className="pulse-chip-scroll" role="group" aria-label={paymentText.filterLabel}>
                <button
                  type="button"
                  className="pulse-filter-chip"
                  aria-pressed={activeMethodFilter === "all"}
                  onClick={() => setMethodFilter("all")}
                >
                  {paymentText.filterAll}
                </button>
                {[...methods, null].map((method) => {
                  const key = method?.id ?? "none";
                  const count = scopedBills.filter((bill) => (methodOf(bill)?.id ?? "none") === key).length;
                  return (
                    <button
                      key={key}
                      type="button"
                      className="pulse-filter-chip"
                      aria-pressed={activeMethodFilter === key}
                      onClick={() => setMethodFilter(key)}
                    >
                      <MethodSwatch method={method} />
                      {method ? methodTitle(method) : paymentText.none}{" "}
                      <span className="pulse-filter-count">{count}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}

        {!showVehicleList && (space.kind !== "custom" || customSpace) && (
        <section
          className="billList pulse-bills-list"
          aria-label={selectedVehicle ? t.billsAriaVehicle(selectedVehicle.name) : groupName ? t.billsAriaGroup(groupName) : t.billsAriaAll}
        >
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
          ) : space.kind !== "all" && scopedBills.length === 0 ? (
            <div className="pulse-card" style={{ textAlign: "center", padding: "28px 20px" }}>
              <p className="pulse-page-sub" style={{ margin: "0 0 12px" }}>
                {selectedVehicle
                  ? t.emptyVehicle(selectedVehicle.name)
                  : space.kind === "home"
                    ? t.emptyHome
                    : groupName
                      ? t.emptyGroup(groupName)
                      : t.emptyVehicleGeneric}
              </p>
              {selectedVehicle && selectedVehicle.archivedAt === null && (
                <button
                  type="button"
                  className="pulse-btn pulse-btn-sm pulse-btn-accent"
                  onClick={(event) => addBillForVehicle(selectedVehicle, event.currentTarget)}
                >
                  {t.addBillForVehicle(selectedVehicle.name)}
                </button>
              )}
              {groupName && (
                <button
                  type="button"
                  className="pulse-btn pulse-btn-sm pulse-btn-accent"
                  disabled={busy || stale}
                  onClick={(event) => handleAdd(event.currentTarget)}
                >
                  {t.addBillToGroup(groupName)}
                </button>
              )}
            </div>
          ) : bills.length === 0 ? (
            <div className="pulse-card" style={{ textAlign: "center", padding: "32px 20px" }}>
              <p className="pulse-page-sub" style={{ margin: "0 0 14px" }}>
                {t.emptyAll}
              </p>
              <button
                type="button"
                className="pulse-btn pulse-btn-accent"
                onClick={(event) => openForm(null, event.currentTarget)}
              >
                {t.addFirstBill}
              </button>
            </div>
          ) : filteredBills.length === 0 ? (
            <div className="pulse-card" style={{ textAlign: "center", padding: "28px 20px" }}>
              <p className="pulse-page-sub" style={{ margin: "0 0 12px" }}>
                {t.noFilterMatch}
              </p>
              <button
                type="button"
                className="pulse-btn pulse-btn-sm pulse-btn-surface"
                onClick={clearFilters}
              >
                {t.clearFilters}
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
                statusBadge = { label: t.closedBadge, cls: "pulse-badge pulse-badge-soft" };
              } else if (isOverdue && diff !== null) {
                const late = Math.abs(diff);
                statusBadge = {
                  label: t.overdueDays(late),
                  cls: "pulse-badge pulse-badge-overdue",
                };
              } else if (trial) {
                statusBadge = {
                  label: t.trialEnds(billDate(trial, locale)),
                  cls: "pulse-badge pulse-badge-trial",
                };
              } else if (diff !== null && diff === 0) {
                statusBadge = { label: t.dueToday, cls: "pulse-badge pulse-badge-lime" };
              } else if (diff !== null && diff > 0 && diff <= 3) {
                statusBadge = {
                  label: diff === 1 ? t.tomorrow : t.inDays(diff),
                  cls: "pulse-badge pulse-badge-warn",
                };
              } else if (diff !== null && diff > 3) {
                statusBadge = { label: t.inDays(diff), cls: "pulse-badge pulse-badge-soft" };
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
                        {billCategory(bill, locale)} · {cycleLabel(bill, locale)}
                        {trial && due
                          ? t.firstCharge(billDate(due, locale))
                          : due && !closed
                            ? t.dueOn(billDate(due, locale))
                            : ""}
                        {bill.vehicleId && !selectedVehicle && vehicleNames.get(bill.vehicleId) && (
                          <span className="pulse-bill-vehicle"> · {vehicleNames.get(bill.vehicleId)}</span>
                        )}
                      </div>
                    </div>
                  </button>

                  <div className="pulse-bills-row-right">
                    <div className="pulse-bill-right">
                      <span className="pulse-bill-price">
                        {billMoney(amount, bill.currency, locale)}
                      </span>
                      <span className="pulse-bill-subprice">
                        {estimated
                          ? t.estimateSuffix(bill.currency)
                          : !closed && bill.cycle !== "monthly" && bill.cycle !== "one_time"
                            ? t.perMonthAvg(billMoney(average, bill.currency, locale))
                            : locale === "en"
                              ? bill.currency
                              : ""}
                      </span>
                    </div>

                    <div className="pulse-bills-row-actions">
                      {!closed && today && (
                        <button
                          type="button"
                          disabled={busy || stale}
                          className="pulse-quick-pay"
                          aria-label={t.markPaidAria(bill.name)}
                          onClick={() =>
                            void markPaid(bill, {
                              paidOn: today,
                              ...(due ? { dueDate: due } : {}),
                            })
                          }
                        >
                          <CheckIcon size={13} weight="bold" aria-hidden="true" />
                          <ActionLabel
                            idle={t.markPaid}
                            busy={t.recording}
                            isBusy={payingBillId === bill.id}
                          />
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy || stale}
                        className="pulse-btn-icon"
                        aria-label={t.editAria(bill.name)}
                        onClick={(event) => openForm(bill, event.currentTarget)}
                      >
                        <PencilSimpleIcon size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        disabled={busy || stale}
                        className="pulse-btn-icon"
                        aria-label={t.deleteAria(bill.name)}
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
        )}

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

      {editor && (
        <VehicleEditorDialog
          vehicle={editor.vehicle}
          trigger={editor.trigger}
          onClose={() => {
            setEditor(null);
            void vehicleState.refresh();
          }}
          onSaved={(vehicle, created) => {
            setVehicleNotice(created ? t.vehicleAdded(vehicle.name) : t.vehicleSaved);
            if (created) setSpace({ kind: "vehicles", vehicleId: vehicle.id });
          }}
        />
      )}

      {managing && (
        <ManageSpacesDialog
          spaces={spaceState.spaces}
          loading={spaceState.loading}
          loadError={spaceState.error}
          onRetry={() => void spaceState.refresh()}
          bills={bills}
          trigger={managing.trigger}
          onClose={() => setManaging(null)}
          onArchived={(archived, count) => {
            if (space.kind === "custom" && space.spaceId === archived.id) setSpace({ kind: "all" });
            setVehicleNotice(
              count > 0
                ? t.spaceArchivedWithBills(archived.name, count)
                : t.spaceArchivedEmpty(archived.name),
            );
            void loadAll();
          }}
        />
      )}

      {archiving && (
        <ArchiveVehicleDialog
          vehicle={archiving.vehicle}
          activeBills={bills.filter(
            (b) => b.vehicleId === archiving.vehicle.id && (b.status ?? "active") === "active",
          )}
          trigger={archiving.trigger}
          onClose={() => setArchiving(null)}
          onArchived={(vehicle, cancelled) => {
            setVehicleNotice(
              cancelled
                ? t.vehicleArchivedCancelled(vehicle.name)
                : t.vehicleArchivedKept(vehicle.name),
            );
            if (cancelled) void loadAll();
          }}
          onBillsChanged={() => void loadAll()}
        />
      )}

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
            {calT.paidToastPrefix} <strong>{paidBanner.billName}</strong> {calT.paidToastSuffix} ·{" "}
            {paidBanner.closed
              ? calT.paidToastClosed
              : paidBanner.nextDueDate
                ? calT.paidToastNextDue(billShortDate(paidBanner.nextDueDate, locale))
                : calT.paidToastRecorded}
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
            {common.actions.undo}
          </button>
        </div>
      )}

      {!billsLoading && bills.length > 0 && (
        <footer className="pulse-footer">
          <small>{calT.logosFootnote}</small>
        </footer>
      )}
    </>
  );
}
