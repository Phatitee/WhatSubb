"use client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  TrashIcon, WarningIcon, UserCircleIcon, BellIcon, WalletIcon, TrayArrowDownIcon,
  NewspaperIcon, DeviceMobileIcon, ArrowUpIcon,
} from "@phosphor-icons/react";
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
import { isLocale } from "../lib/i18n";
import { useCatalog, useLocale, useMessages } from "../lib/i18n/react";
import { accountCatalog } from "../lib/i18n/messages/account";
import { userInitials } from "../lib/user-initials";
import { useAppShell, useRegisterAppHeader } from "./app-shell";
import { BillLogo, billDate, billMoney } from "./bill-dashboard";
import { LanguageSwitch } from "./language-switch";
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

const sections = [
  ["profile", "profile-language", UserCircleIcon],
  ["alerts", "notifications", BellIcon],
  ["money", "money", WalletIcon],
  ["imports", "bill-import", TrayArrowDownIcon],
  ["feed", "feed-settings", NewspaperIcon],
  ["install", "installation", DeviceMobileIcon],
  ["data", "account-data", TrashIcon],
] as const;

function SettingsGroup({ index, children }: { index: number; children: React.ReactNode }) {
  const t = useCatalog(accountCatalog);
  const [key, id, Icon] = sections[index];
  return (
    <section className="pulse-settings-col" id={id} tabIndex={-1} aria-labelledby={id + "-title"}>
      <div className="pulse-settings-title">
        <h2 id={id + "-title"}><Icon aria-hidden="true" size={22} />{t.sections[key]}</h2>
        <a href="#account-sections" aria-label={t.sectionsLabel}><ArrowUpIcon size={18} aria-hidden="true" /></a>
      </div>
      {children}
    </section>
  );
}

export function AccountSettings() {
  const { locale, applyAccountLocale } = useLocale();
  const t = useCatalog(accountCatalog);
  const tRef = useRef(t);
  tRef.current = t;
  const common = useMessages();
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
          setBillsError(tRef.current.loadBillsError);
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
        locale: isLocale(me.locale) ? me.locale : null,
      };
      applyAccountLocale(verified.locale ?? null);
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
  }, [applyAccountLocale, loadBillsOnly, redirectToLogin, shell]);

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
        setError(t.signOutFailed);
        setBusy(false);
      }
    }
  }, [redirectToLogin, shell, t.signOutFailed]);

  const handleLogout = useCallback(() => {
    void logout();
  }, [logout]);

  const [currentSection, setCurrentSection] = useState<string>(sections[0][1]);
  // The static shell hydrates before these anchors exist. Restore the target on deep links
  // and history traversal, including links to individual settings inside a category.
  useEffect(() => {
    if (mode !== "ready") return;
    const groups = Array.from(document.querySelectorAll<HTMLElement>(".pulse-settings-groups > section"));
    if (!groups.length) return;
    let frame = 0;
    function measure() {
      frame = 0;
      const atEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1;
      // Several short sections can share the last viewport. Keep a focused jump target there.
      const focused = groups.find(group => group.contains(document.activeElement) && group.getBoundingClientRect().bottom > 90);
      const visible = groups.filter(group => group.getBoundingClientRect().top <= 130);
      const current = atEnd ? focused ?? groups[groups.length - 1] : visible[visible.length - 1] ?? groups[0];
      setCurrentSection(current.id);
    }
    function scheduleMeasure() {
      if (!frame) frame = window.requestAnimationFrame(measure);
    }
    function jump() {
      const id = window.location.hash.slice(1);
      // Payment methods mount only after the API responds. Their group is already in place.
      const target = document.getElementById(id) ?? (id === "payment-methods" ? document.getElementById("money") : null);
      if (!target?.closest(".pulse-settings-grid")) return;
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "start", behavior: "instant" });
      scheduleMeasure();
    }
    const observer = new ResizeObserver(scheduleMeasure);
    groups.forEach(group => observer.observe(group));
    const initial = window.requestAnimationFrame(jump);
    window.addEventListener("hashchange", jump);
    window.addEventListener("scroll", scheduleMeasure, { passive: true });
    window.addEventListener("resize", scheduleMeasure);
    return () => {
      observer.disconnect();
      window.cancelAnimationFrame(initial);
      window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", scheduleMeasure);
      window.removeEventListener("resize", scheduleMeasure);
      window.removeEventListener("hashchange", jump);
    };
  }, [mode]);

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
        locale: isLocale(updated.locale) ? updated.locale : previous.locale,
      };
      setVerifiedAccount(nextProfile);
      setAccount(nextProfile);
      setNotice(
        patch.remindersEnabled !== undefined
          ? patch.remindersEnabled
            ? t.remindersOnNotice
            : t.remindersPausedNotice
          : t.timezoneUpdatedNotice,
      );
    } catch (e) {
      setAccount(previous);
      if (e instanceof ApiError && e.status === 401) redirectToLogin("expired");
      else setError(t.savePrefsError);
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
        nextEnabled ? t.billRemindersOn(bill.name) : t.billRemindersOff(bill.name),
      );
    } catch (e) {
      setBills((items) =>
        items.map((item) =>
          item.id === bill.id ? { ...item, remindersEnabled: previousEnabled } : item,
        ),
      );
      if (e instanceof ApiError && e.status === 401) redirectToLogin("expired");
      else if (e instanceof ApiError && e.status === 412) {
        setError(t.billChangedElsewhere);
        void loadAll();
      } else {
        setError(t.updateReminderError);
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
      setNotice(t.dataDeletedNotice);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) redirectToLogin("expired");
      else setError(t.deleteDataError);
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
        setError(t.deleteAccountError);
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
            {slowAuthChecking ? t.slowCheckingAccount : t.checkingAccount}
          </p>
        )}
      </main>
    );
  }

  if (mode === "error" || !account) {
    return (
      <main id="main" className="pulse-main" tabIndex={-1}>
        <InlineRetryCard
          message={t.loadError}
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
    ? locale === "th"
      ? billMoney(getNextDueAmountInMinorUnits(previewTarget.bill, previewDueDate), previewTarget.bill.currency, locale)
      : formatMinorUnits(
          getNextDueAmountInMinorUnits(previewTarget.bill, previewDueDate),
          previewTarget.bill.currency,
        )
    : locale === "th"
      ? billMoney(34900, "THB", locale)
      : formatMinorUnits(34900, "THB");
  const previewDays = previewTarget?.bill.reminderOffsets?.[0] ?? 3;
  const previewSubjectDate = locale === "th" ? billDate(previewDueDate, locale) : previewDueDate;
  const previewSubject = previewIsTrial
    ? t.previewSubjectTrial(previewBillName, previewSubjectDate)
    : t.previewSubjectDue(previewBillName, previewSubjectDate);
  const timezoneOptions = TIMEZONES.includes(account.timezone as (typeof TIMEZONES)[number])
    ? [...TIMEZONES]
    : [account.timezone, ...TIMEZONES];

  return (
    <main id="main" className="pulse-main" tabIndex={-1}>
        <div className="pulse-page-head">
          <div>
            <h1>{t.pageTitle}</h1>
            <p className="pulse-page-sub">{t.pageSub}</p>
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
          <nav id="account-sections" className="pulse-settings-nav" aria-label={t.sectionsLabel} tabIndex={-1}>
            {sections.map(([key, id, Icon]) => (
              <a key={id} href={`#${id}`} aria-current={currentSection === id ? "location" : undefined}>
                <Icon size={20} aria-hidden="true" />
                {t.sections[key]}
              </a>
            ))}
          </nav>
          <div className="pulse-settings-groups">
            <SettingsGroup index={0}>
              <section className="pulse-card" aria-label={t.profileAria}>
                <div className="pulse-profile-row">
                  <div className="pulse-profile-id">
                    <span className="pulse-avatar pulse-avatar-lg" aria-hidden="true">
                      {userInitials(account.name)}
                    </span>
                    <div>
                      <strong>{account.name}</strong>
                      <span>{account.email} · {t.syncedAcrossDevices}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="pulse-btn pulse-btn-sm pulse-btn-surface"
                    disabled={busy}
                    onClick={() => void logout()}
                  >
                    {common.nav.signOut}
                  </button>
                </div>
              </section>

              <section className="pulse-card pulse-language-card" aria-labelledby="language-heading">
                <div className="pulse-section-head" style={{ marginBottom: 12 }}>
                  <div>
                    <h2 id="language-heading" className="pulse-section-title">
                      {t.languageSectionTitle}
                    </h2>
                    <p className="pulse-section-sub">{t.languageSectionSub}</p>
                  </div>
                </div>
                <LanguageSwitch
                  variant="full"
                  onSwitched={(next) => {
                    const updatedProfile: AccountProfile = { ...account, locale: next };
                    setVerifiedAccount(updatedProfile);
                    setAccount(updatedProfile);
                    setNotice(next === "th" ? "บันทึกภาษาที่แสดงแล้ว" : "Display language saved.");
                  }}
                />
                <p className="pulse-field-hint" style={{ marginTop: 10 }}>
                  {common.language.hint}
                </p>
              </section>
            </SettingsGroup>
            <SettingsGroup index={1}>
              <section className="pulse-card" aria-labelledby="reminders-heading">
                <h2 id="reminders-heading" className="pulse-section-title">
                  {t.remindersTitle}
                </h2>
                <p className="pulse-section-sub" style={{ marginBottom: 10 }}>
                  {t.remindersSub}
                </p>

                <div className="pulse-switch-row">
                  <div className="pulse-switch-info">
                    <strong>{t.masterSwitchTitle}</strong>
                    <small>
                      {remindersOn
                        ? t.masterSwitchOn(account.email)
                        : t.masterSwitchOff}
                    </small>
                  </div>
                  <label className="pulse-toggle">
                    <input
                      type="checkbox"
                      aria-label={t.masterSwitchAria}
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
                    <strong>{t.timezoneTitle}</strong>
                    <small>{t.timezoneSub}</small>
                  </div>
                  <select
                    aria-label={t.timezoneAria}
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
                      <p className="pulse-eyebrow-label">{t.perBillAlerts}</p>
                      <SectionRowsSkeleton
                        rows={2}
                        testId="account-bills-skeleton"
                        slowWait={slowBillsWait}
                        slowLabel={t.slowBillsLabel}
                      />
                    </div>
                  ) : null
                ) : bills.length > 0 ? (
                  <>
                    <p className="pulse-eyebrow-label">{t.perBillAlerts}</p>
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
                                  {offset === 0 ? t.onDueDate : t.daysBefore(offset)}
                                </small>
                              </div>
                            </div>
                            <label className="pulse-toggle">
                              <input
                                type="checkbox"
                                aria-label={t.billReminderAria(bill.name)}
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
              <aside className="pulse-card-lime" aria-labelledby="email-preview-heading">
                <div className="pulse-email-preview-head">
                  <span className="pulse-badge pulse-badge-lime">
                    {remindersOn ? t.previewBadgeOn : t.previewBadgePaused}
                  </span>
                  <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--ink-green)" }}>
                    09:00 · {account.timezone}
                  </span>
                </div>
                <h3 id="email-preview-heading" className="pulse-email-preview-subject">
                  {previewSubject}
                </h3>
                <p className="pulse-email-preview-body">
                  {t.previewBody(previewAmount, billDate(previewDueDate, locale), previewDays)}
                </p>
                <div className="pulse-email-preview-meta">
                  <span>
                    <strong>{t.previewTo}</strong> {account.email}
                  </span>
                </div>
              </aside>
            </SettingsGroup>
            <SettingsGroup index={2}>
              <PaymentMethodsCard bills={bills} onBillsChanged={() => void loadBillsOnly(account.id)} />

              <PromptPayCard />
            </SettingsGroup>
            <SettingsGroup index={3}>
              <EmailSyncSection />
              <ReceiptForwardingSection accountId={account.id} />
            </SettingsGroup>
            <SettingsGroup index={4}>
              <section className="pulse-card" aria-labelledby="feed-settings-heading">
                <div className="pulse-section-head" style={{ marginBottom: 0 }}>
                  <div>
                    <h2 id="feed-settings-heading" className="pulse-section-title">{t.feedTitle}</h2>
                    <p className="pulse-section-sub">{t.feedSub}</p>
                  </div>
                  <Link href="/app/feed/?settings=1" className="pulse-btn pulse-btn-sm pulse-btn-surface">{t.feedSettingsBtn}</Link>
                </div>
              </section>
            </SettingsGroup>
            <SettingsGroup index={5}>
              <InstallWhatSubbCard />
            </SettingsGroup>
            <SettingsGroup index={6}>
              <section className="pulse-card" aria-labelledby="deletion-heading">
                <h2 id="deletion-heading" className="pulse-section-title">
                  {t.deletionTitle}
                </h2>
                <p className="pulse-section-sub">
                  {t.deletionSub}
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
                      {t.deleteAllDataBtn}
                    </button>
                  ) : (
                    <div className="pulse-confirm-panel">
                      <p>
                        {t.deleteAllDataConfirmBody(bills.length)}
                      </p>
                      <label className="pulse-field">
                        <span>{t.typeDeleteData}</span>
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
                          {t.confirmDeleteDataBtn}
                        </button>
                        <button
                          type="button"
                          className="pulse-btn pulse-btn-sm pulse-btn-surface"
                          onClick={() => {
                            setConfirmDataOpen(false);
                            setConfirmDataText("");
                          }}
                        >
                          {common.actions.cancel}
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
                      {t.deleteAccountBtn}
                    </button>
                  ) : (
                    <div className="pulse-confirm-panel">
                      <p>
                        {t.deleteAccountConfirmBody}
                      </p>
                      <label className="pulse-field">
                        <span>{t.typeDeleteAccount}</span>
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
                          {t.confirmDeleteAccountBtn}
                        </button>
                        <button
                          type="button"
                          className="pulse-btn pulse-btn-sm pulse-btn-surface"
                          onClick={() => {
                            setConfirmAccountOpen(false);
                            setConfirmAccountText("");
                          }}
                        >
                          {common.actions.cancel}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </section>
            </SettingsGroup>
          </div>
        </div>
      </main>
  );
}
