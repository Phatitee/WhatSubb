"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  clearAccountCache,
  getVerifiedAccount,
  setVerifiedAccount,
} from "../lib/session-cache";
import {
  api,
  ApiError,
  consumeReadyMeSync,
  type AccountProfile,
} from "../lib/tracker-api";
import { currentLocation, loginUrl } from "../lib/app-actions";
import { useAppShell } from "./app-shell";
import { InlineRetryCard, useDelayedVisible, useSlowWait } from "./loading-ui";
import { Tracker } from "./tracker";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

export function AccountTracker() {
  const shell = useAppShell();
  const [account, setAccount] = useState<AccountProfile | null>(() =>
    getVerifiedAccount(),
  );
  const [mode, setMode] = useState<"loading" | "ready" | "error">(() =>
    getVerifiedAccount() ? "ready" : "loading",
  );
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const revision = useRef(0);
  const inFlight = useRef(false);
  const channel = useRef<BroadcastChannel | null>(null);
  const previousAccountId = useRef<string | null>(getVerifiedAccount()?.id ?? null);
  const preVerifiedRef = useRef(false);
  const signingOutRef = useRef(false);

  // If the early HTML bootstrap already verified /api/v1/me before hydration,
  // promote synchronously before first paint so reloads never flash a blank frame.
  useIsomorphicLayoutEffect(() => {
    if (account) return;
    const ready = consumeReadyMeSync();
    if (!ready) return;
    preVerifiedRef.current = true;
    previousAccountId.current = ready.id;
    setVerifiedAccount(ready);
    setAccount(ready);
    setMode("ready");
  }, [account]);

  const showCheckingStatus = useDelayedVisible(mode === "loading", 250);
  const slowChecking = useSlowWait(mode === "loading", 5000);

  const redirectToLogin = useCallback(
    (reason?: string, keepDestination = true) => {
      revision.current++;
      clearAccountCache();
      shell?.clearAccount();
      previousAccountId.current = null;
      setAccount(null);
      const target = loginUrl(reason, keepDestination ? currentLocation() : null);
      window.location.replace(target);
    },
    [shell],
  );

  const expired = useCallback(() => {
    if (signingOutRef.current) return;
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
      }
    } catch (e) {
      if (id !== revision.current) return;
      if (e instanceof ApiError && (e.status === 401 || e.status === 404)) {
        redirectToLogin(previousAccountId.current ? "expired" : undefined);
      } else {
        clearAccountCache();
        shell?.clearAccount();
        setAccount(null);
        setMode("error");
      }
    } finally {
      inFlight.current = false;
      setRetrying(false);
    }
  }, [redirectToLogin, shell]);

  useEffect(() => {
    if (preVerifiedRef.current) {
      preVerifiedRef.current = false;
    } else {
      void check();
    }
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
        shell?.clearAccount();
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
  }, [check, shell]);

  async function logout() {
    signingOutRef.current = true;
    setBusy(true);
    setMessage("");
    try {
      await api("/auth/logout", "POST");
      clearAccountCache();
      shell?.clearAccount();
      channel.current?.postMessage("changed");
      redirectToLogin(undefined, false);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        redirectToLogin(undefined, false);
      } else {
        signingOutRef.current = false;
        setMessage("Couldn’t sign out. Try again.");
        setBusy(false);
      }
    }
  }

  // Only register the minimal shell slot while checking auth or on auth error;
  // once ready, <Tracker> owns the header slot (account, onLogout, onAdd).
  useIsomorphicLayoutEffect(() => {
    if (!shell || mode === "ready") return;
    shell.setSlot({
      account: null,
      authError: mode === "error",
    });
  }, [shell, mode]);

  if (mode === "loading") {
    return (
      <main id="main" className="pulse-main" tabIndex={-1} aria-busy="true">
        {showCheckingStatus && (
          <p role="status" className="pulse-loading-card">
            {slowChecking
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
          retrying={retrying}
          onRetry={() => {
            if (inFlight.current) return;
            setRetrying(true);
            setMode("loading");
            void check();
          }}
        />
      </main>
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
