"use client";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { api, ApiError } from "../lib/tracker-api";
import { Tracker } from "./tracker";

type Account = { id: string; email: string };
export function AccountTracker() {
  const [account, setAccount] = useState<Account | null>(null);
  const [mode, setMode] = useState<"loading" | "ready" | "error">("loading");
  const [available, setAvailable] = useState(true);
  const [step, setStep] = useState<"closed" | "email" | "code">("closed");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  const channel = useRef<BroadcastChannel | null>(null);
  const expired = useCallback(() => {
    revision.current++;
    setAccount(null);
    setStep("closed");
    setMode("ready");
    setMessage("เซสชันหมดอายุ กรุณาเข้าสู่ระบบอีกครั้ง");
  }, []);
  const check = useCallback(async () => {
    const id = ++revision.current;
    try {
      const response = await api("/me");
      const me: Account = await response.json();
      if (!me.id || !me.email) throw Error();
      if (id === revision.current) {
        setAccount(me);
        setAvailable(true);
        setMode("ready");
      }
    } catch (e) {
      if (id !== revision.current) return;
      if (e instanceof ApiError && (e.status === 401 || e.status === 404)) {
        setAccount(null);
        setAvailable(e.status !== 404);
        setMode("ready");
      } else {
        setAccount(null);
        setMode("error");
      }
    }
  }, []);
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
    if (bus)
      bus.onmessage = () => {
        setMode("loading");
        setStep("closed");
        setMessage("");
        void check();
      };
    return () => {
      revision.current++;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", sync);
      bus?.close();
    };
  }, [check]);
  async function authenticate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setMessage("");
    try {
      if (step === "email") {
        await api("/auth/request", "POST", { email: data.get("email") });
        setStep("code");
      } else {
        await api("/auth/verify", "POST", {
          code: String(data.get("code")).trim(),
        });
        setStep("closed");
        setMode("loading");
        channel.current?.postMessage("changed");
        await check();
      }
    } catch (e) {
      setMessage(
        e instanceof ApiError && e.status === 429
          ? "ขอรหัสบ่อยเกินไป กรุณาลองอีกครั้งภายหลัง"
          : e instanceof ApiError && e.status === 401
            ? "รหัสไม่ถูกต้องหรือหมดอายุ กรุณาขอรหัสใหม่"
            : "ติดต่อระบบบัญชีไม่สำเร็จ กรุณาลองอีกครั้ง",
      );
    } finally {
      setBusy(false);
    }
  }
  async function logout() {
    setBusy(true);
    setMessage("");
    try {
      await api("/auth/logout", "POST");
      revision.current++;
      setAccount(null);
      channel.current?.postMessage("changed");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) expired();
      else setMessage("ออกจากระบบไม่สำเร็จ กรุณาลองอีกครั้ง");
    } finally {
      setBusy(false);
    }
  }
  if (mode === "loading") return <p role="status">กำลังตรวจสอบบัญชี</p>;
  if (mode === "error")
    return (
      <div>
        <p role="alert">ตรวจสอบบัญชีไม่สำเร็จ</p>
        <button
          className="secondary"
          onClick={() => {
            setMode("loading");
            void check();
          }}
        >
          ลองอีกครั้ง
        </button>{" "}
        <button className="secondary" onClick={() => setMode("ready")}>
          เปิดรายการในเครื่อง
        </button>
      </div>
    );
  return (
    <>
      <div className="trackerAccount">
        {account ? (
          <>
            <span>{account.email}</span>
            <button className="secondary" disabled={busy} onClick={logout}>
              ออกจากระบบ
            </button>
          </>
        ) : (
          <>
            <span>รายการของคุณเก็บในเบราว์เซอร์นี้</span>
            {available && step === "closed" && (
              <button
                className="secondary"
                onClick={() => {
                  setMessage("");
                  setStep("email");
                }}
              >
                เข้าสู่ระบบ
              </button>
            )}
          </>
        )}
      </div>
      {!account && step !== "closed" && (
        <form key={step} className="manual" onSubmit={authenticate}>
          {step === "email" ? (
            <label>
              อีเมล
              <input name="email" type="email" autoComplete="email" required />
            </label>
          ) : (
            <label>
              รหัสจากอีเมล
              <input name="code" autoComplete="one-time-code" required />
            </label>
          )}
          <div className="actions">
            <button className="primary" disabled={busy}>
              {step === "email" ? "ส่งรหัส" : "ยืนยันรหัส"}
            </button>
            {step === "code" && (
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => {
                  setStep("email");
                  setMessage("");
                }}
              >
                ขอรหัสใหม่
              </button>
            )}
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => {
                setStep("closed");
                setMessage("");
              }}
            >
              ยกเลิก
            </button>
          </div>
        </form>
      )}
      {message && (
        <p role="alert" className="message">
          {message}
        </p>
      )}
      <Tracker
        key={account?.id ?? "local"}
        accountMode={!!account}
        onExpired={expired}
      />
    </>
  );
}
