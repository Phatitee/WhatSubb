"use client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_BILL_CATEGORY,
  getNextDueDate,
  isBillClosed,
  type Bill,
} from "../lib/bills";
import {
  clearAccountCache,
  formatUpdatedTime,
  getCachedAccountBills,
  getVerifiedAccount,
  setCachedAccountBills,
  setVerifiedAccount,
} from "../lib/session-cache";
import {
  accountBill,
  api,
  ApiError,
  consumeReadyMeSync,
  type AccountProfile,
  type ApiSubscriptionRow,
  type PaymentRecord,
  type TrackerBill,
} from "../lib/tracker-api";
import type { MarkPaidInput, MarkPaidOutcome } from "./bill-dashboard";
import { useAppShell } from "./app-shell";
import { announceReviewChange, BILLS_CHANGED_EVENT } from "../lib/review-api";
import { currentLocation, loginUrl } from "../lib/app-actions";
import { spacePayload } from "../lib/bill-draft";
import { useCatalog } from "../lib/i18n/react";
import { paymentMethodsCatalog } from "../lib/i18n/messages/payment-methods";
import { paymentMethodPayload } from "../lib/payment-methods";
import { reloadPaymentMethods } from "./use-payment-methods";
import { useAddFlow, useRegisterManualForm, type BillPreset, type ManualFormAdapter } from "./add-flow-context";
import type { Starter } from "./bill-form";
import { reloadSpaces } from "./use-spaces";
import { reloadVehicles } from "./use-vehicles";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

export function localToday() {
  const now = new Date();
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
}

export type LastPaymentNotice = {
  billId: string;
  billName: string;
  payment: PaymentRecord;
  nextDueDate: string | null;
  closed: boolean;
};

const SAVE_NOTICE_MS = 3500;
const SAVE_HIGHLIGHT_MS = 600;
const UNDO_TOAST_MS = 8500;

type SaveFocus = "confirmation" | "trigger";

export function useBillMutations({
  today,
  onExpired,
  saveFocus = "trigger",
  accountId,
  initialBills,
  shellOverlay = true,
  addContext,
}: {
  saveFocus?: SaveFocus;
  today: string;
  onExpired: () => void;
  accountId?: string;
  initialBills?: TrackerBill[];
  /** Show this page's form in the shared Add a bill overlay. The shell's own copy passes false. */
  shellOverlay?: boolean;
  /** What the page is showing, so + starts a bill in that context (e.g. the open vehicle). */
  addContext?: BillPreset;
}) {
  const flow = useAddFlow();
  const paymentText = useCatalog(paymentMethodsCatalog);
  const showManual = shellOverlay ? flow?.showManual : undefined;
  const [starter, setStarter] = useState<Starter | undefined>();
  const [preset, setPreset] = useState<BillPreset | undefined>();
  const [bills, setBills] = useState<TrackerBill[]>(() => initialBills ?? []);
  const [editing, setEditing] = useState<TrackerBill | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [payingBillId, setPayingBillId] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [savedBill, setSavedBill] = useState<TrackerBill | null>(null);
  const [notice, setNotice] = useState("");
  const [paidBanner, setPaidBanner] = useState<LastPaymentNotice | null>(null);
  const [paidToastPaused, setPaidToastPaused] = useState(false);
  const [lastSavedBillId, setLastSavedBillId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const formTrigger = useRef<HTMLElement | null>(null);
  const inFlightRef = useRef(false);

  const syncCache = useCallback(
    (nextBills: TrackerBill[]) => {
      if (accountId) {
        setCachedAccountBills(accountId, nextBills);
      }
    },
    [accountId],
  );

  useEffect(() => {
    // The overlay focuses the form once, when it opens. Doing it here as well would pull the
    // user back to the first field every time a save starts or ends.
    if (!formOpen && formTrigger.current && !busy) {
      const target = formTrigger.current.isConnected
        ? formTrigger.current
        : addButton.current;
      if (!savedBill && target) {
        // Closing the overlay leaves the page where it was.
        if ((target as HTMLButtonElement).disabled) {
          requestAnimationFrame(() => target.focus({ preventScroll: true }));
        } else {
          target.focus({ preventScroll: true });
        }
      }
      formTrigger.current = null;
    }
  }, [formOpen, editing, savedBill, busy]);

  // M10: auto-clear transient save confirmation after 3.5s (errors stay visible until resolved)
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), SAVE_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // M10: highlight changed row for 600ms
  useEffect(() => {
    if (!lastSavedBillId) return;
    const timer = window.setTimeout(() => setLastSavedBillId(null), SAVE_HIGHLIGHT_MS);
    return () => window.clearTimeout(timer);
  }, [lastSavedBillId]);

  // M11: keep Undo available for >= 8s and pause dismissal on hover or focus
  useEffect(() => {
    if (!paidBanner || paidToastPaused) return;
    const timer = window.setTimeout(() => setPaidBanner(null), UNDO_TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [paidBanner, paidToastPaused]);

  const openForm = useCallback(
    (
      bill: TrackerBill | null,
      trigger: HTMLElement | null,
      nextStarter?: Starter,
      nextPreset?: BillPreset,
    ) => {
      setSavedBill(null);
      formTrigger.current = trigger;
      setEditing(bill);
      setStarter(bill ? undefined : nextStarter);
      setPreset(bill ? undefined : nextPreset);
      setFormOpen(true);
      setError("");
      setNotice("");
      showManual?.(trigger, bill ? "edit" : "add");
    },
    [showManual],
  );

  const closeForm = useCallback(() => {
    setFormOpen(false);
    setError("");
  }, []);

  // The overlay calls the latest submit, while its own props stay stable between renders.
  const submitRef = useRef<(item: Bill, options?: { linkCandidateIds?: string[] }) => Promise<void>>(
    async () => {},
  );
  const stableSubmit = useCallback(
    (item: Bill, options?: { linkCandidateIds?: string[] }) => submitRef.current(item, options),
    [],
  );
  const startAdd = useCallback(
    (opener: HTMLElement) => openForm(null, opener, undefined, addContext),
    [openForm, addContext],
  );
  // The page sets how it reloads its bills; the overlay and the page's own button share it.
  const reloadRef = useRef<(() => void) | null>(null);
  const loadLatest = useCallback(() => {
    setFormOpen(false);
    setEditing(null);
    setStale(false);
    reloadRef.current?.();
  }, []);
  const [owner] = useState(() => Symbol("bill-form"));
  const adapter = useMemo<ManualFormAdapter | null>(
    () =>
      shellOverlay
        ? {
            open: formOpen,
            formKey: `${editing?.id ?? "new"}:${starter ?? ""}:${preset?.choice ?? ""}:${preset?.vehicleId ?? ""}`,
            editing,
            starter,
            preset,
            bills,
            busy,
            stale,
            error,
            nameInput,
            onError: setError,
            onCancel: closeForm,
            onSubmit: stableSubmit,
            onStartAdd: startAdd,
            onLoadLatest: loadLatest,
          }
        : null,
    [shellOverlay, formOpen, editing, starter, preset, bills, busy, stale, error, closeForm, stableSubmit, startAdd, loadLatest],
  );
  useRegisterManualForm(owner, adapter);

  async function mutate(action: () => Promise<void>) {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setSavedBill(null);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        clearAccountCache();
        onExpired();
        return;
      }
      if (e instanceof ApiError && (e.status === 412 || e.status === 404)) {
        setStale(true);
        setError("This bill changed on another device. Load the latest bills before editing.");
      } else if (e instanceof ApiError && e.code === "space_unavailable") {
        setError("That space is no longer available. Choose another bill type and save again.");
        reloadSpaces();
      } else if (e instanceof ApiError && e.code === "vehicle_unavailable") {
        setError("That vehicle is no longer available. Choose another vehicle or bill type and save again.");
        reloadVehicles();
      } else if (e instanceof ApiError && e.code === "payment_method_unavailable") {
        setError(paymentText.errors.unavailable);
        reloadPaymentMethods();
      } else {
        setError("Couldn’t save. Check your connection and try again.");
      }
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  }

  submitRef.current = submitBill;

  async function submitBill(item: Bill, options: { linkCandidateIds?: string[] } = {}) {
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
      vehicleId: item.vehicleId ?? null,
      vehicleRenewalType: item.vehicleId ? (item.vehicleRenewalType ?? null) : null,
      ...spacePayload(item.space, editing?.space),
      ...paymentMethodPayload(item.paymentMethodId, editing?.paymentMethodId),
      ...(editing && item.status ? { status: item.status } : {}),
      ...(!editing && options.linkCandidateIds?.length ? { linkCandidateIds: options.linkCandidateIds } : {}),
    };
    await mutate(async () => {
      const response = editing
        ? await api("/subscriptions/" + editing.id, "PATCH", payload, editing.version)
        : await api("/subscriptions", "POST", payload);
      const saved = accountBill(await response.json());
      setBills((items) => {
        const next = editing
          ? items.map((b) => (b.id === saved.id ? saved : b))
          : [...items, saved];
        syncCache(next);
        return next;
      });
      setFormOpen(false);
      setPaidBanner(null);
      setLastSavedBillId(saved.id);
      // Saving can resolve Pending Review items and changes the confirmed totals.
      announceReviewChange();
      if (saveFocus === "confirmation") {
        setSavedBill(saved);
      } else {
        setNotice(editing ? "Changes saved." : saved.name + " added.");
      }
    });
  }

  async function markPaid(
    bill: TrackerBill,
    input: MarkPaidInput,
  ): Promise<MarkPaidOutcome | null> {
    if (inFlightRef.current) return null;
    let outcome: MarkPaidOutcome | null = null;
    setPayingBillId(bill.id);
    try {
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
        setBills((items) => {
          const next = items.map((item) => (item.id === updated.id ? updated : item));
          syncCache(next);
          return next;
        });
        setPaidToastPaused(false);
        setPaidBanner({
          billId: updated.id,
          billName: updated.name,
          payment: data.payment,
          nextDueDate: getNextDueDate(updated, today),
          closed: isBillClosed(updated),
        });
        outcome = { payment: data.payment, subscription: updated };
      });
    } finally {
      setPayingBillId(null);
    }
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
      setBills((items) => {
        const next = items.map((item) => (item.id === updated.id ? updated : item));
        syncCache(next);
        return next;
      });
      setPaidBanner(null);
      setLastSavedBillId(updated.id);
      setNotice(`Undid payment for ${updated.name}.`);
      restored = updated;
    });
    return restored;
  }

  async function remove(b: TrackerBill) {
    if (inFlightRef.current) return;
    if (!window.confirm("Delete " + b.name + "?")) return;
    await mutate(async () => {
      await api("/subscriptions/" + b.id, "DELETE", undefined, b.version);
      setBills((items) => {
        const next = items.filter((item) => item.id !== b.id);
        syncCache(next);
        return next;
      });
      if (editing?.id === b.id) setFormOpen(false);
      if (paidBanner?.billId === b.id) setPaidBanner(null);
      setNotice("Bill deleted.");
    });
  }

  return {
    bills,
    setBills,
    editing,
    setEditing,
    formOpen,
    setFormOpen,
    closeForm,
    starter,
    busy,
    setBusy,
    payingBillId,
    stale,
    setStale,
    reloadRef,
    loadLatest,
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
  };
}

export function useSignedInPage(
  saveFocus: SaveFocus = "trigger",
  addContext?: BillPreset,
) {
  const shell = useAppShell();
  const initialAccount = getVerifiedAccount();
  const initialCache = initialAccount
    ? getCachedAccountBills(initialAccount.id)
    : null;
  const [account, setAccount] = useState<AccountProfile | null>(() => initialAccount);
  const [authMode, setAuthMode] = useState<"checking" | "ready" | "error">(() =>
    initialAccount ? "ready" : "checking",
  );
  const [billsLoading, setBillsLoading] = useState(() => !initialCache);
  const [billsRefreshing, setBillsRefreshing] = useState(() => Boolean(initialCache));
  const [billsError, setBillsError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(
    () => initialCache?.updatedAt ?? null,
  );
  const [today, setToday] = useState(() =>
    initialAccount && typeof window !== "undefined" ? localToday() : "",
  );
  const channel = useRef<BroadcastChannel | null>(null);
  const loadInFlightRef = useRef(false);
  const revisionRef = useRef(0);
  const accountIdRef = useRef<string | null>(initialAccount?.id ?? null);
  const preVerifiedAccountRef = useRef<AccountProfile | null>(null);
  const signingOutRef = useRef(false);

  const redirectToLogin = useCallback(
    (reason?: string, keepDestination = true) => {
      revisionRef.current++;
      clearAccountCache();
      shell?.clearAccount();
      accountIdRef.current = null;
      setAccount(null);
      window.location.replace(loginUrl(reason, keepDestination ? currentLocation() : null));
    },
    [shell],
  );

  const mutations = useBillMutations({
    today,
    saveFocus,
    onExpired: () => {
      if (!signingOutRef.current) redirectToLogin("expired");
    },
    accountId: account?.id,
    initialBills: initialCache?.bills,
    addContext,
  });
  const { setBills, setBusy, setError } = mutations;

  const loadAll = useCallback(async (preVerified?: AccountProfile | null) => {
    if (loadInFlightRef.current) return;
    loadInFlightRef.current = true;
    const rev = ++revisionRef.current;
    setError("");
    setBillsError("");
    setRefreshError("");

    let verifiedAccount: AccountProfile | null = preVerified ?? null;
    if (!verifiedAccount) {
      try {
        const meRes = await api("/me");
        const me = (await meRes.json()) as Partial<AccountProfile>;
        if (!me.id || !me.email) throw Error();
        if (rev !== revisionRef.current) return;
        verifiedAccount = {
          id: me.id,
          email: me.email,
          name: me.name || me.email.split("@")[0],
          emailVerified: Boolean(me.emailVerified),
          timezone: me.timezone || "Asia/Bangkok",
          remindersEnabled: me.remindersEnabled ?? true,
        };
        if (accountIdRef.current && accountIdRef.current !== verifiedAccount.id) {
          clearAccountCache();
          setBills([]);
          setLastUpdatedAt(null);
        }
        accountIdRef.current = verifiedAccount.id;
        setVerifiedAccount(verifiedAccount);
        setAccount(verifiedAccount);
        setAuthMode("ready");
      } catch (e) {
        if (rev !== revisionRef.current) return;
        if (e instanceof ApiError && (e.status === 401 || e.status === 404)) {
          redirectToLogin(accountIdRef.current ? "expired" : undefined);
        } else {
          clearAccountCache();
          shell?.clearAccount();
          setAccount(null);
          setBills([]);
          setAuthMode("error");
        }
        loadInFlightRef.current = false;
        return;
      }
    }

    // L09: For the same authenticated account, retain valid cached data while refreshing
    const cached = getCachedAccountBills(verifiedAccount.id);
    if (cached) {
      setBills(cached.bills);
      setLastUpdatedAt(cached.updatedAt);
      setBillsLoading(false);
      setBillsRefreshing(true);
    } else {
      setBills([]);
      setBillsLoading(true);
      setBillsRefreshing(false);
    }

    try {
      const subRes = await api("/subscriptions");
      const rows = await subRes.json();
      if (rev !== revisionRef.current) return;
      const mapped = Array.isArray(rows) ? rows.map(accountBill) : [];
      const saved = setCachedAccountBills(verifiedAccount.id, mapped);
      setBills(mapped);
      setLastUpdatedAt(saved.updatedAt);
      setBillsLoading(false);
      setBillsRefreshing(false);
      setBillsError("");
      setRefreshError("");
    } catch (e) {
      if (rev !== revisionRef.current) return;
      if (e instanceof ApiError && e.status === 401) {
        redirectToLogin("expired");
        return;
      }
      setBillsLoading(false);
      setBillsRefreshing(false);
      if (cached) {
        const stamp = formatUpdatedTime(cached.updatedAt);
        setRefreshError(
          stamp
            ? `Couldn’t refresh your bills — showing data from ${stamp}.`
            : "Couldn’t refresh your bills — showing previously loaded data.",
        );
      } else {
        setBillsError("Couldn’t load your bills.");
      }
    } finally {
      loadInFlightRef.current = false;
    }
  }, [redirectToLogin, setBills, setError]);

  // If the early HTML bootstrap already verified /api/v1/me before hydration,
  // hydrate account + same-account cached bills synchronously before first paint.
  useIsomorphicLayoutEffect(() => {
    if (accountIdRef.current) return;
    const ready = consumeReadyMeSync();
    if (!ready) return;
    preVerifiedAccountRef.current = ready;
    accountIdRef.current = ready.id;
    setVerifiedAccount(ready);
    setAccount(ready);
    setAuthMode("ready");
    setToday(localToday());
    const cached = getCachedAccountBills(ready.id);
    if (cached) {
      setBills(cached.bills);
      setLastUpdatedAt(cached.updatedAt);
      setBillsLoading(false);
      setBillsRefreshing(true);
    }
  }, [setBills]);

  useEffect(() => {
    setToday(localToday());
    const preVerified = preVerifiedAccountRef.current;
    preVerifiedAccountRef.current = null;
    void loadAll(preVerified);
    const bus =
      typeof BroadcastChannel === "function"
        ? new BroadcastChannel("whatsubb.session")
        : null;
    channel.current = bus;
    if (bus) {
      bus.onmessage = () => {
        clearAccountCache();
        shell?.clearAccount();
        setAccount(null);
        setBills([]);
        setAuthMode("checking");
        setBillsLoading(true);
        void loadAll();
      };
    }
    return () => {
      revisionRef.current++;
      bus?.close();
    };
  }, [loadAll, setBills, shell]);

  const { reloadRef } = mutations;
  useEffect(() => {
    reloadRef.current = () => void loadAll();
    return () => {
      reloadRef.current = null;
    };
  }, [loadAll, reloadRef]);

  // A save from another view, a scan or a review decision can add or change bills.
  useEffect(() => {
    const reload = () => {
      if (accountIdRef.current) void loadAll(accountIdRef.current ? getVerifiedAccount() : null);
    };
    window.addEventListener(BILLS_CHANGED_EVENT, reload);
    return () => window.removeEventListener(BILLS_CHANGED_EVENT, reload);
  }, [loadAll]);

  const logout = useCallback(async () => {
    signingOutRef.current = true;
    setBusy(true);
    try {
      await api("/auth/logout", "POST");
      clearAccountCache();
      shell?.clearAccount();
      channel.current?.postMessage("changed");
      redirectToLogin(undefined, false);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) redirectToLogin(undefined, false);
      else {
        signingOutRef.current = false;
        setError("Couldn’t sign out. Try again.");
        setBusy(false);
      }
    }
  }, [redirectToLogin, setBusy, setError, shell]);

  const mode: "loading" | "ready" | "error" =
    authMode === "checking"
      ? "loading"
      : authMode === "error"
        ? "error"
        : "ready";

  return {
    ...mutations,
    account,
    mode,
    authMode,
    billsLoading,
    billsRefreshing,
    billsError,
    refreshError,
    lastUpdatedAt,
    today,
    loadAll,
    logout,
  };
}
