"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type AccountProfile } from "../lib/tracker-api";
import { AppHeader } from "./app-header";
import { Brand } from "./brand";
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
        setMessage("ออกจากระบบไม่สำเร็จ กรุณาลองอีกครั้ง");
        setBusy(false);
      }
    }
  }

  if (mode === "loading") {
    return (
      <>
        <header className="nav">
          <a className="skip-link" href="#main">
            ข้ามไปเนื้อหา
          </a>
          <div className="wrap navInner">
            <Brand href="/app/" />
          </div>
        </header>
        <main id="main" className="wrap tracker" tabIndex={-1}>
          <p role="status">กำลังตรวจสอบบัญชี</p>
        </main>
      </>
    );
  }

  if (mode === "error" || !account) {
    return (
      <>
        <header className="nav">
          <a className="skip-link" href="#main">
            ข้ามไปเนื้อหา
          </a>
          <div className="wrap navInner">
            <Brand href="/app/" />
            <a className="navAction" href="/login/">
              เข้าสู่ระบบ
            </a>
          </div>
        </header>
        <main id="main" className="wrap tracker" tabIndex={-1}>
          <p role="alert" className="message">
            ตรวจสอบบัญชีไม่สำเร็จ กรุณาลองอีกครั้ง
          </p>
          <button
            className="secondary"
            onClick={() => {
              setMode("loading");
              void check();
            }}
          >
            ลองอีกครั้ง
          </button>
        </main>
      </>
    );
  }

  return (
    <>
      <AppHeader account={account} onLogout={() => void logout()} busy={busy} />
      <main id="main" className="wrap tracker" tabIndex={-1}>
        <h1>ตัวติดตามบิลสมาชิก</h1>
        {message && (
          <p role="alert" className="message">
            {message}
          </p>
        )}
        <Tracker key={account.id} onExpired={expired} />
      </main>
    </>
  );
}
