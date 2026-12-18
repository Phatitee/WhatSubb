"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEFAULT_BILL_CATEGORY,
  getNextDueDate,
  isBillClosed,
  type Bill,
} from "../lib/bills";
import {
  accountBill,
  api,
  ApiError,
  type AccountProfile,
  type ApiSubscriptionRow,
  type PaymentRecord,
  type TrackerBill,
} from "../lib/tracker-api";
import type { MarkPaidInput, MarkPaidOutcome } from "./bill-dashboard";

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

type SaveFocus = "confirmation" | "trigger";

export function useBillMutations({
  today,
  onExpired,
  saveFocus,
}: {
  saveFocus: SaveFocus;
  today: string;
  onExpired: () => void;
}) {
  const [bills, setBills] = useState<TrackerBill[]>([]);
  const [editing, setEditing] = useState<TrackerBill | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [savedBill, setSavedBill] = useState<TrackerBill | null>(null);
  const [notice, setNotice] = useState("");
  const [paidBanner, setPaidBanner] = useState<LastPaymentNotice | null>(null);
  const [error, setError] = useState("");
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
      if (!savedBill) target?.focus();
      formTrigger.current = null;
    }
  }, [formOpen, editing, savedBill]);

  function openForm(bill: TrackerBill | null, trigger: HTMLButtonElement) {
    setSavedBill(null);
    formTrigger.current = trigger;
    setEditing(bill);
    setFormOpen(true);
    setError("");
    setNotice("");
  }

  async function mutate(action: () => Promise<void>) {
    setSavedBill(null);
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
        ? await api("/subscriptions/" + editing.id, "PATCH", payload, editing.version)
        : await api("/subscriptions", "POST", payload);
      const saved = accountBill(await response.json());
      setBills((items) =>
        editing ? items.map((b) => (b.id === saved.id ? saved : b)) : [...items, saved],
      );
      setFormOpen(false);
      setPaidBanner(null);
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

  return {
    bills,
    setBills,
    editing,
    setEditing,
    formOpen,
    setFormOpen,
    busy,
    setBusy,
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
  };
}

export function useSignedInPage(saveFocus: SaveFocus) {
  const [account, setAccount] = useState<AccountProfile | null>(null);
  const [mode, setMode] = useState<"loading" | "ready" | "error">("loading");
  const [today, setToday] = useState("");
  const channel = useRef<BroadcastChannel | null>(null);

  const redirectToLogin = useCallback((reason?: string) => {
    setAccount(null);
    window.location.replace(reason ? `/login/?reason=${reason}` : "/login/");
  }, []);

  const mutations = useBillMutations({
    today,
    saveFocus,
    onExpired: () => redirectToLogin("expired"),
  });
  const { setBills, setBusy, setError } = mutations;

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
  }, [redirectToLogin, setBills, setError]);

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

  return { ...mutations, account, mode, today, loadAll, logout };
}
