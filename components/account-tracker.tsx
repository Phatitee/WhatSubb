"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type AccountProfile } from "../lib/tracker-api";
import { PulseBrand } from "./pulse-brand";
import { Tracker } from "./tracker";

export function AccountTracker() {
  const [account, setAccount] = useState<AccountProfile | null>(null);
  const [mode, setMode] = useState<"loading" | "ready" | "error">("loading");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  const channel = useRef<BroadcastChannel | null>(null);

  const redirectToLogin = useCallback((reason?: string) => {
    revision.current++;
    setAccount(null);
    const target = reason ? `/login/?reason=${reason}` : "/login/";
    window.location.replace(target);
  }, []);

  const expired = useCallback(() => {
    redirectToLogin("expired");
  }, [redirectToLogin]);

  const check = useCallback(async () => {
    const id = ++revision.current;
    try {
      const response = await api("/me");
      const me = (await response.json()) as Partial<AccountProfile>;
      if (!me.id || !me.email) throw Error();
      if (id === revision.current) {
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
        redirectToLogin();
      } else {
        setAccount(null);
        setMode("error");
      }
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
        <main id="main" className="pulse-main" tabIndex={-1}>
          <p role="status" className="pulse-loading-card">
            Checking your account…
          </p>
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
          <p role="alert" className="pulse-banner pulse-banner-alert">
            Couldn’t check your account. Try again.
          </p>
          <button
            type="button"
            className="pulse-btn pulse-btn-surface"
            onClick={() => {
              setMode("loading");
              void check();
            }}
          >
            Try again
          </button>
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
