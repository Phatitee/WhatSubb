"use client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { TrashIcon, WarningIcon } from "@phosphor-icons/react";
import {
  formatMinorUnits,
  getNextDueAmountInMinorUnits,
  getNextDueDate,
  isBillClosed,
  isInTrial,
} from "../lib/bills";
import {
  clearAccountCache,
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
  type TrackerBill,
} from "../lib/tracker-api";
import { currentLocation, loginUrl } from "../lib/app-actions";
import { userInitials } from "../lib/user-initials";
import { useAppShell, useRegisterAppHeader } from "./app-shell";
import { BillLogo, billDate } from "./bill-dashboard";
import {
  InlineRetryCard,
  SectionRowsSkeleton,
  useDelayedVisible,
  useSlowWait,
} from "./loading-ui";
import { EmailSyncSection } from "./email-sync";
import { useAddFlow } from "./add-flow-context";
import { InstallWhatSubbCard } from "./install-guide";
import { PaymentMethodsCard } from "./payment-methods";
import { PromptPayCard } from "./promptpay";
import { ReceiptForwardingSection } from "./receipt-forwarding";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

const TIMEZONES = [
  "Asia/Bangkok",
  "Asia/Singapore",
  "Asia/Tokyo",
  "UTC",
  "Europe/London",
  "America/New_York",
  "America/Los_Angeles",
] as const;

function localToday() {
  const now = new Date();
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
}

export function AccountSettings() {
  const shell = useAppShell();
  const initialAccount = getVerifiedAccount();
  const initialBillsCache = initialAccount
    ? getCachedAccountBills(initialAccount.id)
    : null;
  const [account, setAccount] = useState<AccountProfile | null>(() => initialAccount);
  const [mode, setMode] = useState<"loading" | "ready" | "error">(() =>
    initialAccount ? "ready" : "loading",
  );
  const [bills, setBills] = useState<TrackerBill[]>(
    () => initialBillsCache?.bills ?? [],
  );
  const [billsLoading, setBillsLoading] = useState(() => !initialBillsCache);
  const [billsError, setBillsError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [today, setToday] = useState(() =>
    initialAccount && typeof window !== "undefined" ? localToday() : "",
  );

  // C-19 explicit deletion confirmations
  const [confirmDataOpen, setConfirmDataOpen] = useState(false);
  const [confirmDataText, setConfirmDataText] = useState("");
  const [confirmAccountOpen, setConfirmAccountOpen] = useState(false);
  const [confirmAccountText, setConfirmAccountText] = useState("");

  const channel = useRef<BroadcastChannel | null>(null);
  const loadInFlightRef = useRef(false);
  const billsInFlightRef = useRef(false);
  const accountIdRef = useRef<string | null>(initialAccount?.id ?? null);
  const preVerifiedAccountRef = useRef<AccountProfile | null>(null);

  const showAuthChecking = useDelayedVisible(mode === "loading", 250);
  const slowAuthChecking = useSlowWait(mode === "loading", 5000);
  const showBillsSkeleton = useDelayedVisible(mode === "ready" && billsLoading, 250);
  const slowBillsWait = useSlowWait(mode === "ready" && billsLoading, 5000);

  const redirectToLogin = useCallback(
    (reason?: string, keepDestination = true) => {
      clearAccountCache();
      shell?.clearAccount();
      accountIdRef.current = null;
      setAccount(null);
      setBills([]);
      window.location.replace(loginUrl(reason, keepDestination ? currentLocation() : null));
    },
    [shell],
  );

  const loadBillsOnly = useCallback(
    async (targetAccountId: string) => {
      if (billsInFlightRef.current) return;
      billsInFlightRef.current = true;
      setBillsError("");
      const cached = getCachedAccountBills(targetAccountId);
      if (cached) {
        setBills(cached.bills);
        setBillsLoading(false);
      } else {
        setBillsLoading(true);
      }
      try {
        const subRes = await api("/subscriptions");
        const rows = await subRes.json();
        const mapped = Array.isArray(rows) ? rows.map(accountBill) : [];
        setCachedAccountBills(targetAccountId, mapped);
        setBills(mapped);
        setBillsError("");
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) {
          redirectToLogin("expired");
          return;
        }
        if (!cached) {
          setBillsError("Couldn’t load per-bill reminder settings.");
        }
      } finally {
        setBillsLoading(false);
        billsInFlightRef.current = false;
      }
    },
    [redirectToLogin],
  );

  const loadAll = useCallback(async () => {
    if (loadInFlightRef.current) return;
    loadInFlightRef.current = true;
    setError("");
    setBillsError("");
    try {
      const meRes = await api("/me");
      const me = (await meRes.json()) as Partial<AccountProfile>;
      if (!me.id || !me.email) throw Error();
      if (accountIdRef.current && accountIdRef.current !== me.id) {
        clearAccountCache();
        setBills([]);
      }
      accountIdRef.current = me.id;
      const verified: AccountProfile = {
        id: me.id,
        email: me.email,
        name: me.name || me.email.split("@")[0],
        emailVerified: Boolean(me.emailVerified),
        timezone: me.timezone || "Asia/Bangkok",
        remindersEnabled: me.remindersEnabled ?? true,
      };
      setVerifiedAccount(verified);
      setAccount(verified);
      setMode("ready");
      loadInFlightRef.current = false;
      // L06: load bills independently so profile & preferences appear immediately
      void loadBillsOnly(me.id);
    } catch (e) {
      loadInFlightRef.current = false;
      if (e instanceof ApiError && (e.status === 401 || e.status === 404)) {
        redirectToLogin(accountIdRef.current ? "expired" : undefined);
      } else {
        clearAccountCache();
        shell?.clearAccount();
        setAccount(null);
        setBills([]);
        setMode("error");
      }
    }
  }, [loadBillsOnly, redirectToLogin, shell]);

  // Synchronously promote already-verified bootstrap /me before first paint on reload
  useIsomorphicLayoutEffect(() => {
    if (accountIdRef.current) return;
    const ready = consumeReadyMeSync();
    if (!ready) return;
    preVerifiedAccountRef.current = ready;
    accountIdRef.current = ready.id;
    setVerifiedAccount(ready);
    setAccount(ready);
    setMode("ready");
    setToday(localToday());
    const cached = getCachedAccountBills(ready.id);
    if (cached) {
      setBills(cached.bills);
      setBillsLoading(false);
    }
  }, []);

  useEffect(() => {
    setToday(localToday());
    const preVerified = preVerifiedAccountRef.current;
    preVerifiedAccountRef.current = null;
    if (preVerified) {
      void loadBillsOnly(preVerified.id);
    } else {
      void loadAll();
    }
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
        setMode("loading");
        void loadAll();
      };
    }
    return () => bus?.close();
  }, [loadAll, shell]);

  const logout = useCallback(async () => {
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
        setError("Couldn’t sign out. Try again.");
        setBusy(false);
      }
    }
  }, [redirectToLogin, shell]);

  const handleLogout = useCallback(() => {
    void logout();
  }, [logout]);

  // The receipt inbox moved into Add bill › Scan receipt. Old links open the scan step here.
  const addFlow = useAddFlow();
  const openedLegacyInbox = useRef(false);
  useEffect(() => {
    if (mode !== "ready" || !addFlow?.available || openedLegacyInbox.current) return;
    if (window.location.hash !== "#receipt-inbox") return;
    openedLegacyInbox.current = true;
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    addFlow.openStep("scan", null);
  }, [mode, addFlow]);

  useRegisterAppHeader({
    account: mode === "ready" ? account : null,
    onLogout: handleLogout,
    busy,
    authError: mode === "error",
  });

  async function updateAccount(patch: { remindersEnabled?: boolean; timezone?: string }) {
    if (!account) return;
    const previous = account;
    setAccount({
      ...account,
      ...(patch.timezone !== undefined ? { timezone: patch.timezone } : {}),
      ...(patch.remindersEnabled !== undefined
        ? { remindersEnabled: patch.remindersEnabled }
        : {}),
    });
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await api("/me", "PATCH", patch);
      const updated = (await res.json()) as AccountProfile;
      const nextProfile: AccountProfile = {
        ...previous,
        timezone: updated.timezone || previous.timezone,
        remindersEnabled: updated.remindersEnabled ?? previous.remindersEnabled,
      };
      setVerifiedAccount(nextProfile);
      setAccount(nextProfile);
      setNotice(
        patch.remindersEnabled !== undefined
          ? patch.remindersEnabled
            ? "Email reminders turned on."
            : "Email reminders paused."
          : "Timezone updated.",
      );
    } catch (e) {
      setAccount(previous);
      if (e instanceof ApiError && e.status === 401) redirectToLogin("expired");
      else setError("Couldn’t save account preferences.");
    } finally {
      setBusy(false);
    }
  }

  async function toggleBillReminder(bill: TrackerBill, nextEnabled: boolean) {
    const previousEnabled = bill.remindersEnabled ?? true;
    setBills((items) =>
      items.map((item) =>
        item.id === bill.id ? { ...item, remindersEnabled: nextEnabled } : item,
      ),
    );
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await api(
        `/subscriptions/${bill.id}/reminders`,
        "PUT",
        {
          remindersEnabled: nextEnabled,
          reminderOffsets: bill.reminderOffsets?.length ? bill.reminderOffsets : [3],
        },
        bill.version,
      );
      const updated = (await res.json()) as {
        version: number;
        remindersEnabled: boolean;
        reminderOffsets: number[];
      };
      setBills((items) =>
        items.map((item) =>
          item.id === bill.id
            ? {
                ...item,
                version: updated.version,
                remindersEnabled: updated.remindersEnabled,
                reminderOffsets: updated.reminderOffsets,
              }
            : item,
        ),
      );
      setNotice(
        nextEnabled
          ? `Reminders turned on for ${bill.name}.`
          : `Reminders turned off for ${bill.name}.`,
      );
    } catch (e) {
      setBills((items) =>
        items.map((item) =>
          item.id === bill.id ? { ...item, remindersEnabled: previousEnabled } : item,
        ),
      );
      if (e instanceof ApiError && e.status === 401) redirectToLogin("expired");
      else if (e instanceof ApiError && e.status === 412) {
        setError("That bill changed on another device. Reloading…");
        void loadAll();
      } else {
        setError("Couldn’t update reminder settings.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function deleteAllData() {
    if (confirmDataText.trim() !== "DELETE DATA") return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api("/me/data", "DELETE");
      setBills([]);
      setConfirmDataOpen(false);
      setConfirmDataText("");
      setNotice("All bills, payment history, and scheduled reminders were deleted.");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) redirectToLogin("expired");
      else setError("Couldn’t delete your data. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteAccount() {
    if (confirmAccountText.trim() !== "DELETE ACCOUNT") return;
    setBusy(true);
    setError("");
    try {
      await api("/me", "DELETE");
      channel.current?.postMessage("changed");
      redirectToLogin(undefined, false);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) redirectToLogin(undefined, false);
      else {
        setError("Couldn’t delete your account. Try again.");
        setBusy(false);
      }
    }
  }

  const previewTarget = useMemo(() => {
    const active = bills.filter(
      (b) => !isBillClosed(b) && (b.remindersEnabled ?? true),
    );
    const dated = active
      .map((bill) => {
        const trial = isInTrial(bill, today) ? bill.trialEndDate : null;
        const due = getNextDueDate(bill, today);
        const date = trial ?? due;
        return { bill, date, isTrial: Boolean(trial) };
      })
      .filter((entry): entry is { bill: TrackerBill; date: string; isTrial: boolean } =>
        Boolean(entry.date),
      )
      .sort((a, b) => a.date.localeCompare(b.date));
    return dated[0] ?? null;
  }, [bills, today]);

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
          message="Couldn’t load your account."
          onRetry={() => {
            setMode("loading");
            void loadAll();
          }}
        />
      </main>
    );
  }

  const remindersOn = account.remindersEnabled ?? true;
  const previewBillName = previewTarget?.bill.name ?? "Netflix";
  const previewDueDate = previewTarget?.date ?? (today || "2026-12-20");
  const previewIsTrial = previewTarget?.isTrial ?? false;
  const previewAmount = previewTarget
    ? formatMinorUnits(
        getNextDueAmountInMinorUnits(previewTarget.bill, previewDueDate),
        previewTarget.bill.currency,
      )
    : formatMinorUnits(34900, "THB");
  const previewDays = previewTarget?.bill.reminderOffsets?.[0] ?? 3;
  const previewSubject = previewIsTrial
    ? `WhatSubb reminder: ${previewBillName} trial ends on ${previewDueDate}`
    : `WhatSubb reminder: ${previewBillName} due on ${previewDueDate}`;
  const timezoneOptions = TIMEZONES.includes(account.timezone as (typeof TIMEZONES)[number])
    ? [...TIMEZONES]
    : [account.timezone, ...TIMEZONES];

  return (
    <main id="main" className="pulse-main" tabIndex={-1}>
        <div className="pulse-page-head">
          <div>
            <h1>Account &amp; reminders</h1>
            <p className="pulse-page-sub">Reminders, timezone &amp; data</p>
          </div>
        </div>

        {notice && (
          <p role="status" className="pulse-banner pulse-banner-notice">
            {notice}
          </p>
        )}
        {error && (
          <p role="alert" className="pulse-banner pulse-banner-alert">
            {error}
          </p>
        )}

        <div className="pulse-settings-grid">
          <div className="pulse-settings-col">
            <section className="pulse-card" aria-label="Account profile">
              <div className="pulse-profile-row">
                <div className="pulse-profile-id">
                  <span className="pulse-avatar pulse-avatar-lg" aria-hidden="true">
                    {userInitials(account.name)}
                  </span>
                  <div>
                    <strong>{account.name}</strong>
                    <span>{account.email} · Synced across devices</span>
                  </div>
                </div>
                <button
                  type="button"
                  className="pulse-btn pulse-btn-sm pulse-btn-surface"
                  disabled={busy}
                  onClick={() => void logout()}
                >
                  Sign out
                </button>
              </div>
            </section>

            <ReceiptForwardingSection accountId={account.id} />

            <EmailSyncSection />

            <section className="pulse-card" aria-labelledby="feed-settings-heading">
              <div className="pulse-section-head" style={{ marginBottom: 0 }}>
                <div>
                  <h2 id="feed-settings-heading" className="pulse-section-title">Feed</h2>
                  <p className="pulse-section-sub">Country, providers and other optional answers for offers.</p>
                </div>
                <Link href="/app/feed/?settings=1" className="pulse-btn pulse-btn-sm pulse-btn-surface">Feed settings</Link>
              </div>
            </section>

            <InstallWhatSubbCard />

            <section className="pulse-card" aria-labelledby="reminders-heading">
              <h2 id="reminders-heading" className="pulse-section-title">
                Email reminders
              </h2>
              <p className="pulse-section-sub" style={{ marginBottom: 10 }}>
                Delivered at 09:00 local time before each bill or free trial ends.
              </p>

              <div className="pulse-switch-row">
                <div className="pulse-switch-info">
                  <strong>Master reminder switch</strong>
                  <small>
                    {remindersOn
                      ? `Send reminders to ${account.email}`
                      : "All reminder emails are currently paused."}
                  </small>
                </div>
                <label className="pulse-toggle">
                  <input
                    type="checkbox"
                    aria-label="Enable account email reminders"
                    checked={remindersOn}
                    disabled={busy}
                    onChange={(event) =>
                      void updateAccount({ remindersEnabled: event.target.checked })
                    }
                  />
                  <span className="pulse-toggle-track" aria-hidden="true" />
                </label>
              </div>

              <div className="pulse-switch-row" style={{ flexWrap: "wrap" }}>
                <div className="pulse-switch-info">
                  <strong>Timezone</strong>
                  <small>Used to schedule 09:00 delivery</small>
                </div>
                <select
                  aria-label="Account timezone"
                  className="pulse-select"
                  style={{ width: "auto", minWidth: 180, height: 40, fontSize: 13.5 }}
                  value={account.timezone}
                  disabled={busy}
                  onChange={(event) => void updateAccount({ timezone: event.target.value })}
                >
                  {timezoneOptions.map((tz) => (
                    <option key={tz} value={tz}>
                      {tz}
                    </option>
                  ))}
                </select>
              </div>

              {billsError ? (
                <div style={{ marginTop: 14 }}>
                  <InlineRetryCard
                    message={billsError}
                    retrying={billsLoading}
                    onRetry={() => void loadBillsOnly(account.id)}
                  />
                </div>
              ) : billsLoading ? (
                showBillsSkeleton ? (
                  <div style={{ marginTop: 14 }}>
                    <p className="pulse-eyebrow-label">Per-bill alerts</p>
                    <SectionRowsSkeleton
                      rows={2}
                      testId="account-bills-skeleton"
                      slowWait={slowBillsWait}
                      slowLabel="Still loading per-bill alerts…"
                    />
                  </div>
                ) : null
              ) : bills.length > 0 ? (
                <>
                  <p className="pulse-eyebrow-label">Per-bill alerts</p>
                  <ul className="pulse-bill-alert-list">
                    {bills.map((bill) => {
                      const enabled = bill.remindersEnabled ?? true;
                      const offset = bill.reminderOffsets?.[0] ?? 3;
                      return (
                        <li key={bill.id} className="pulse-switch-row">
                          <div className="pulse-bill-alert-info">
                            <BillLogo name={bill.name} logo={bill.logo} size="sm" />
                            <div className="pulse-switch-info">
                              <strong>{bill.name}</strong>
                              <small>
                                {offset === 0
                                  ? "On due date"
                                  : `${offset} ${offset === 1 ? "day" : "days"} before`}
                              </small>
                            </div>
                          </div>
                          <label className="pulse-toggle">
                            <input
                              type="checkbox"
                              aria-label={`Email reminders for ${bill.name}`}
                              checked={enabled}
                              disabled={busy}
                              onChange={(event) =>
                                void toggleBillReminder(bill, event.target.checked)
                              }
                            />
                            <span className="pulse-toggle-track" aria-hidden="true" />
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </>
              ) : null}
            </section>
          </div>

          <div className="pulse-settings-col">
            <aside className="pulse-card-lime" aria-labelledby="email-preview-heading">
              <div className="pulse-email-preview-head">
                <span className="pulse-badge pulse-badge-lime">
                  {remindersOn ? "Next scheduled email" : "Reminders paused"}
                </span>
                <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--ink-green)" }}>
                  09:00 · {account.timezone}
                </span>
              </div>
              <h3 id="email-preview-heading" className="pulse-email-preview-subject">
                {previewSubject}
              </h3>
              <p className="pulse-email-preview-body">
                {previewAmount} due on {billDate(previewDueDate)}. Scheduled{" "}
                {previewDays} {previewDays === 1 ? "day" : "days"} before at 09:00.
              </p>
              <div className="pulse-email-preview-meta">
                <span>
                  <strong>To:</strong> {account.email}
                </span>
              </div>
            </aside>

            <PaymentMethodsCard bills={bills} onBillsChanged={() => void loadBillsOnly(account.id)} />

            <PromptPayCard />

            <section className="pulse-card" aria-labelledby="deletion-heading">
              <h2 id="deletion-heading" className="pulse-section-title">
                Data &amp; account deletion
              </h2>
              <p className="pulse-section-sub">
                Both actions are permanent and logged in the deletion audit trail.
              </p>

              <div className="pulse-danger-actions">
                {!confirmDataOpen ? (
                  <button
                    type="button"
                    className="pulse-btn pulse-btn-danger-outline pulse-btn-full"
                    disabled={busy}
                    onClick={() => {
                      setConfirmDataOpen(true);
                      setConfirmAccountOpen(false);
                      setError("");
                    }}
                  >
                    <TrashIcon size={16} aria-hidden="true" />
                    Delete all data
                  </button>
                ) : (
                  <div className="pulse-confirm-panel">
                    <p>
                      Permanently removes all {bills.length}{" "}
                      {bills.length === 1 ? "bill" : "bills"}, payment history, splits
                      with friends, payment methods, your PromptPay number, and scheduled reminders. Your account stays open.
                    </p>
                    <label className="pulse-field">
                      <span>Type DELETE DATA to confirm</span>
                      <input
                        className="pulse-input"
                        type="text"
                        value={confirmDataText}
                        onChange={(event) => setConfirmDataText(event.target.value)}
                        placeholder="DELETE DATA"
                      />
                    </label>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="pulse-btn pulse-btn-sm pulse-btn-danger-solid"
                        disabled={busy || confirmDataText.trim() !== "DELETE DATA"}
                        onClick={() => void deleteAllData()}
                      >
                        Confirm delete all data
                      </button>
                      <button
                        type="button"
                        className="pulse-btn pulse-btn-sm pulse-btn-surface"
                        onClick={() => {
                          setConfirmDataOpen(false);
                          setConfirmDataText("");
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                {!confirmAccountOpen ? (
                  <button
                    type="button"
                    className="pulse-btn pulse-btn-danger-outline pulse-btn-full"
                    disabled={busy}
                    onClick={() => {
                      setConfirmAccountOpen(true);
                      setConfirmDataOpen(false);
                      setError("");
                    }}
                  >
                    <WarningIcon size={16} aria-hidden="true" />
                    Delete account
                  </button>
                ) : (
                  <div className="pulse-confirm-panel">
                    <p>
                      Permanently deletes your WhatSubb account, bills, payment
                      history, reminders, and active sessions.
                    </p>
                    <label className="pulse-field">
                      <span>Type DELETE ACCOUNT to confirm</span>
                      <input
                        className="pulse-input"
                        type="text"
                        value={confirmAccountText}
                        onChange={(event) => setConfirmAccountText(event.target.value)}
                        placeholder="DELETE ACCOUNT"
                      />
                    </label>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="pulse-btn pulse-btn-sm pulse-btn-danger-solid"
                        disabled={busy || confirmAccountText.trim() !== "DELETE ACCOUNT"}
                        onClick={() => void deleteAccount()}
                      >
                        Confirm delete account
                      </button>
                      <button
                        type="button"
                        className="pulse-btn pulse-btn-sm pulse-btn-surface"
                        onClick={() => {
                          setConfirmAccountOpen(false);
                          setConfirmAccountText("");
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </section>
          </div>
        </div>
      </main>
  );
}
