"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeftIcon, BellIcon, EnvelopeSimpleIcon, TrashIcon, WarningIcon } from "@phosphor-icons/react";
import {
  formatMinorUnits,
  getNextDueAmountInMinorUnits,
  getNextDueDate,
  isBillClosed,
  isInTrial,
} from "../lib/bills";
import {
  accountBill,
  api,
  ApiError,
  type AccountProfile,
  type TrackerBill,
} from "../lib/tracker-api";
import { AppHeader } from "./app-header";
import { BillLogo, billDate } from "./bill-dashboard";
import { Brand } from "./brand";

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
  const [account, setAccount] = useState<AccountProfile | null>(null);
  const [mode, setMode] = useState<"loading" | "ready" | "error">("loading");
  const [bills, setBills] = useState<TrackerBill[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [today, setToday] = useState("");

  // C-19 explicit deletion confirmations
  const [confirmDataOpen, setConfirmDataOpen] = useState(false);
  const [confirmDataText, setConfirmDataText] = useState("");
  const [confirmAccountOpen, setConfirmAccountOpen] = useState(false);
  const [confirmAccountText, setConfirmAccountText] = useState("");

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
      setAccount({
        ...previous,
        timezone: updated.timezone || previous.timezone,
        remindersEnabled: updated.remindersEnabled ?? previous.remindersEnabled,
      });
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
      redirectToLogin();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) redirectToLogin();
      else {
        setError("Couldn’t delete your account. Try again.");
        setBusy(false);
      }
    }
  }

  // Pick the next bill with reminders enabled for the realistic email preview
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
      <>
        <header className="desk-header">
          <div className="desk-wrap desk-header-inner">
            <Brand href="/app/" label="WhatSubb home" />
          </div>
        </header>
        <main id="main" className="desk-wrap desk-main" tabIndex={-1}>
          <p role="status" className="desk-loading">Loading your account…</p>
        </main>
      </>
    );
  }

  if (mode === "error" || !account) {
    return (
      <>
        <header className="desk-header">
          <div className="desk-wrap desk-header-inner">
            <Brand href="/app/" label="WhatSubb home" />
          </div>
        </header>
        <main id="main" className="desk-wrap desk-main" tabIndex={-1}>
          <p role="alert" className="message desk-alert">Couldn’t load your account.</p>
          <button type="button" className="secondary desk-reload" onClick={() => void loadAll()}>
            Try again
          </button>
        </main>
      </>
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
  const previewHeadline = previewIsTrial
    ? `${previewBillName} trial ends on ${previewDueDate}`
    : `${previewBillName} is due on ${previewDueDate}`;
  const timezoneOptions = TIMEZONES.includes(account.timezone as (typeof TIMEZONES)[number])
    ? [...TIMEZONES]
    : [account.timezone, ...TIMEZONES];

  return (
    <>
      <AppHeader
        account={account}
        onLogout={() => void logout()}
        busy={busy}
        activeNav="account"
      />
      <main id="main" className="desk-wrap desk-main desk-account-main" tabIndex={-1}>
        <div className="desk-intro">
          <div className="desk-intro-copy">
            <a className="desk-back-link" href="/app/">
              <ArrowLeftIcon size={14} aria-hidden="true" />
              Back to bill calendar
            </a>
            <h1>Account &amp; reminders</h1>
            <p className="desk-headline">
              Signed in as {account.name} ({account.email}). Manage email reminders, your timezone, and data deletion.
            </p>
          </div>
        </div>

        {notice && <p role="status" className="message desk-notice">{notice}</p>}
        {error && <p role="alert" className="message desk-alert">{error}</p>}

        <section className="desk-account-section" aria-labelledby="reminders-heading">
          <div className="desk-account-grid">
            <div>
              <header className="desk-section-head">
                <h2 id="reminders-heading">Email reminders</h2>
                <p>WhatSubb emails you at 09:00 local time before each bill or trial ends.</p>
              </header>

              <div className="desk-setting-row">
                <div>
                  <strong>Account reminder switch</strong>
                  <small>
                    {remindersOn
                      ? `Sending reminders to ${account.email}`
                      : "All reminder emails are currently paused."}
                  </small>
                </div>
                <label className="desk-toggle">
                  <input
                    type="checkbox"
                    aria-label="Enable account email reminders"
                    checked={remindersOn}
                    disabled={busy}
                    onChange={(event) =>
                      void updateAccount({ remindersEnabled: event.target.checked })
                    }
                  />
                  <span>{remindersOn ? "On" : "Paused"}</span>
                </label>
              </div>

              <div className="desk-setting-row">
                <div>
                  <strong>Timezone</strong>
                  <small>Used to schedule 09:00 reminder delivery.</small>
                </div>
                <select
                  aria-label="Account timezone"
                  className="desk-inline-select"
                  value={account.timezone}
                  disabled={busy}
                  onChange={(event) => void updateAccount({ timezone: event.target.value })}
                >
                  {timezoneOptions.map((tz) => (
                    <option key={tz} value={tz}>{tz}</option>
                  ))}
                </select>
              </div>

              {bills.length > 0 && (
                <div className="desk-bill-reminders">
                  <h3>Per-bill switches</h3>
                  <ul>
                    {bills.map((bill) => {
                      const enabled = bill.remindersEnabled ?? true;
                      const offset = bill.reminderOffsets?.[0] ?? 3;
                      return (
                        <li key={bill.id}>
                          <div className="desk-bill-reminder-info">
                            <BillLogo name={bill.name} logo={bill.logo} />
                            <div>
                              <strong>{bill.name}</strong>
                              <small>
                                {offset === 0
                                  ? "On due date"
                                  : `${offset} ${offset === 1 ? "day" : "days"} before`}
                              </small>
                            </div>
                          </div>
                          <label className="desk-toggle">
                            <input
                              type="checkbox"
                              aria-label={`Email reminders for ${bill.name}`}
                              checked={enabled}
                              disabled={busy}
                              onChange={(event) =>
                                void toggleBillReminder(bill, event.target.checked)
                              }
                            />
                            <span>{enabled ? "On" : "Off"}</span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>

            <aside className="desk-email-preview" aria-labelledby="email-preview-heading">
              <div className="desk-roll-meta">
                <span>
                  <EnvelopeSimpleIcon size={13} aria-hidden="true" /> REMINDER PREVIEW
                </span>
                <span>{remindersOn ? "ACTIVE" : "PAUSED"}</span>
              </div>
              <h3 id="email-preview-heading" className="sr">Reminder email preview</h3>
              <dl className="desk-email-headers">
                <div><dt>To</dt><dd>{account.email}</dd></div>
                <div><dt>Subject</dt><dd>{previewSubject}</dd></div>
                <div>
                  <dt>Schedule</dt>
                  <dd>
                    <BellIcon size={12} aria-hidden="true" />{" "}
                    {previewDays} {previewDays === 1 ? "day" : "days"} before at 09:00 ({account.timezone})
                  </dd>
                </div>
              </dl>
              <div className="desk-email-body">
                <p><strong>{previewHeadline}</strong></p>
                <p>Amount: <span>{previewAmount}</span></p>
                <p>Due date: <span>{billDate(previewDueDate)}</span></p>
                <p className="desk-email-cta">Manage this bill in WhatSubb → /app/</p>
              </div>
            </aside>
          </div>
        </section>

        <section className="desk-account-section desk-danger-zone" aria-labelledby="deletion-heading">
          <header className="desk-section-head">
            <h2 id="deletion-heading">Data &amp; account deletion</h2>
            <p>Both actions are permanent and recorded in the server deletion audit log.</p>
          </header>

          <div className="desk-danger-rows">
            <div className="desk-danger-item">
              <div>
                <h3>Delete all bill data</h3>
                <p>
                  Permanently removes all {bills.length} {bills.length === 1 ? "bill" : "bills"}, payment history, and pending reminders. Your WhatSubb account stays open.
                </p>
              </div>
              {!confirmDataOpen ? (
                <button
                  type="button"
                  className="desk-danger-btn"
                  disabled={busy}
                  onClick={() => {
                    setConfirmDataOpen(true);
                    setConfirmAccountOpen(false);
                    setError("");
                  }}
                >
                  <TrashIcon size={15} aria-hidden="true" />
                  Delete all data
                </button>
              ) : (
                <div className="desk-confirm-box">
                  <label>
                    Type <strong>DELETE DATA</strong> to confirm
                    <input
                      type="text"
                      value={confirmDataText}
                      onChange={(event) => setConfirmDataText(event.target.value)}
                      placeholder="DELETE DATA"
                    />
                  </label>
                  <div className="desk-confirm-actions">
                    <button
                      type="button"
                      className="desk-danger-btn desk-danger-solid"
                      disabled={busy || confirmDataText.trim() !== "DELETE DATA"}
                      onClick={() => void deleteAllData()}
                    >
                      Confirm delete all data
                    </button>
                    <button
                      type="button"
                      className="desk-receipt-edit"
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
            </div>

            <div className="desk-danger-item">
              <div>
                <h3>Delete account</h3>
                <p>
                  Permanently deletes your account, bills, payment history, reminders, and active sessions. You can sign up again later with the same email.
                </p>
              </div>
              {!confirmAccountOpen ? (
                <button
                  type="button"
                  className="desk-danger-btn"
                  disabled={busy}
                  onClick={() => {
                    setConfirmAccountOpen(true);
                    setConfirmDataOpen(false);
                    setError("");
                  }}
                >
                  <WarningIcon size={15} aria-hidden="true" />
                  Delete account
                </button>
              ) : (
                <div className="desk-confirm-box">
                  <label>
                    Type <strong>DELETE ACCOUNT</strong> to confirm
                    <input
                      type="text"
                      value={confirmAccountText}
                      onChange={(event) => setConfirmAccountText(event.target.value)}
                      placeholder="DELETE ACCOUNT"
                    />
                  </label>
                  <div className="desk-confirm-actions">
                    <button
                      type="button"
                      className="desk-danger-btn desk-danger-solid"
                      disabled={busy || confirmAccountText.trim() !== "DELETE ACCOUNT"}
                      onClick={() => void deleteAccount()}
                    >
                      Confirm delete account
                    </button>
                    <button
                      type="button"
                      className="desk-receipt-edit"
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
          </div>
        </section>
      </main>
    </>
  );
}
