"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { clearAccountCache } from "../lib/session-cache";
import { api, ApiError, type AccountProfile } from "../lib/tracker-api";
import { InlineRetryCard, useDelayedVisible, useSlowWait } from "./loading-ui";
import { PulseBrand } from "./pulse-brand";
import { Tracker } from "./tracker";

export function AccountTracker() {
  const [account, setAccount] = useState<AccountProfile | null>(null);
  const [mode, setMode] = useState<"loading" | "ready" | "error">("loading");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const revision = useRef(0);
  const inFlight = useRef(false);
  const channel = useRef<BroadcastChannel | null>(null);
  const previousAccountId = useRef<string | null>(null);

  const showCheckingStatus = useDelayedVisible(mode === "loading", 250);
  const slowChecking = useSlowWait(mode === "loading", 5000);

  const redirectToLogin = useCallback((reason?: string) => {
    revision.current++;
    clearAccountCache();
    previousAccountId.current = null;
    setAccount(null);
    const target = reason ? `/login/?reason=${reason}` : "/login/";
    window.location.replace(target);
  }, []);

  const expired = useCallback(() => {
    redirectToLogin("expired");
  }, [redirectToLogin]);

  const check = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    const id = ++revision.current;
    try {
      const response = await api("/me");
      const me = (await response.json()) as Partial<AccountProfile>;
      if (!me.id || !me.email) throw Error();
      if (id === revision.current) {
        if (previousAccountId.current && previousAccountId.current !== me.id) {
          clearAccountCache();
        }
        previousAccountId.current = me.id;
        setAccount({
          id: me.id,
          email: me.email,
          name: me.name || me.email.split("@")[0],
          emailVerified: Boolean(me.emailVerified),
          timezone: me.timezone || "Asia/Bangkok",
          remindersEnabled: me.remindersEnabled ?? true,
        });
        setMode("ready");
      }
    } catch (e) {
      if (id !== revision.current) return;
      if (e instanceof ApiError && (e.status === 401 || e.status === 404)) {
        redirectToLogin(previousAccountId.current ? "expired" : undefined);
      } else {
        clearAccountCache();
        setAccount(null);
        setMode("error");
      }
    } finally {
      inFlight.current = false;
      setRetrying(false);
    }
  }, [redirectToLogin]);

  useEffect(() => {
    void check();
    const sync = () => {
      if (document.visibilityState === "visible") void check();
    };
    document.addEventListener("visibilitychange", sync);
    const timer = window.setInterval(sync, 60000);
    const bus =
      typeof BroadcastChannel === "function"
        ? new BroadcastChannel("whatsubb.session")
        : null;
    channel.current = bus;
    if (bus) {
      bus.onmessage = () => {
        clearAccountCache();
        setAccount(null);
        setMode("loading");
        setMessage("");
        void check();
      };
    }
    return () => {
      revision.current++;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", sync);
      bus?.close();
    };
  }, [check]);

  async function logout() {
    setBusy(true);
    setMessage("");
    try {
      await api("/auth/logout", "POST");
      clearAccountCache();
      channel.current?.postMessage("changed");
      redirectToLogin();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        redirectToLogin();
      } else {
        setMessage("Couldn’t sign out. Try again.");
        setBusy(false);
      }
    }
  }

  if (mode === "loading") {
    return (
      <>
        <header className="pulse-header">
          <a className="skip-link" href="#main">
            Skip to bills
          </a>
          <div className="pulse-header-inner">
            <PulseBrand href="/app/" label="WhatSubb home" />
          </div>
        </header>
        <main id="main" className="pulse-main" tabIndex={-1} aria-busy="true">
          {showCheckingStatus && (
            <p role="status" className="pulse-loading-card">
              {slowChecking
                ? "Still checking your account — this is taking longer than usual."
                : "Checking your account…"}
            </p>
          )}
        </main>
      </>
    );
  }

  if (mode === "error" || !account) {
    return (
      <>
        <header className="pulse-header">
          <a className="skip-link" href="#main">
            Skip to bills
          </a>
          <div className="pulse-header-inner">
            <PulseBrand href="/app/" label="WhatSubb home" />
            <a className="pulse-btn pulse-btn-sm pulse-btn-surface" href="/login/">
              Sign in
            </a>
          </div>
        </header>
        <main id="main" className="pulse-main" tabIndex={-1}>
          <InlineRetryCard
            message="Couldn’t check your account."
            retrying={retrying}
            onRetry={() => {
              if (inFlight.current) return;
              setRetrying(true);
              setMode("loading");
              void check();
            }}
          />
        </main>
      </>
    );
  }

  return (
    <Tracker
      key={account.id}
      account={account}
      onExpired={expired}
      onLogout={() => void logout()}
      logoutBusy={busy}
      accountMessage={message}
    />
  );
}
