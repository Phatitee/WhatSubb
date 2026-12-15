"use client";
import { useEffect, useState, type FormEvent } from "react";
import {
  ArrowRightIcon,
  EyeIcon,
  EyeSlashIcon,
} from "@phosphor-icons/react";
import { api, ApiError } from "../lib/tracker-api";
import { GuestRedirect } from "./guest-redirect";

type AuthMode = "signin" | "signup" | "verify" | "forgot";
type ForgotStep = "email" | "code" | "password";

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z"
      />
      <path
        fill="#34A853"
        d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.71H.96v2.33A9 9 0 0 0 9 18Z"
      />
      <path
        fill="#FBBC05"
        d="M3.97 10.71A5.41 5.41 0 0 1 3.69 9c0-.59.1-1.17.28-1.71V4.96H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.04l3.01-2.33Z"
      />
      <path
        fill="#EA4335"
        d="M9 3.58c1.32 0 2.51.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.96l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58Z"
      />
    </svg>
  );
}

function broadcastSession() {
  if (typeof BroadcastChannel === "function") {
    const bus = new BroadcastChannel("whatsubb.session");
    bus.postMessage("changed");
    bus.close();
  }
}

export function AuthFlow({ initialMode = "signin" }: { initialMode?: AuthMode }) {
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [forgotStep, setForgotStep] = useState<ForgotStep>("email");
  const [email, setEmail] = useState("");
  const [emailLocked, setEmailLocked] = useState(false);
  const [pendingExpired, setPendingExpired] = useState(false);
  const [resetCode, setResetCode] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [signupConsent, setSignupConsent] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const requested = params.get("mode");
    if (
      requested === "signup" ||
      requested === "forgot" ||
      requested === "verify" ||
      requested === "signin"
    ) {
      setMode(requested);
    }
    const reason = params.get("reason");
    if (reason === "expired") {
      setStatus("เซสชันหมดอายุ กรุณาเข้าสู่ระบบอีกครั้ง");
    }
    const oauthError = params.get("error");
    if (oauthError === "google_cancelled") {
      setError("ยกเลิกการเข้าสู่ระบบด้วย Google");
    } else if (oauthError === "google_unavailable") {
      setError("ยังไม่เปิดใช้งานการเข้าสู่ระบบด้วย Google ในขณะนี้");
    } else if (oauthError === "google_failed") {
      setError("เข้าสู่ระบบด้วย Google ไม่สำเร็จ กรุณาลองอีกครั้ง");
    } else if (oauthError === "consent_required") {
      setError(
        "กรุณายอมรับข้อกำหนดการใช้งานและนโยบายความเป็นส่วนตัวก่อนสมัครด้วย Google",
      );
    }
  }, []);

  function switchMode(next: AuthMode, keepMessage = false) {
    setMode(next);
    setForgotStep("email");
    setShowPassword(false);
    setError("");
    setPendingExpired(false);
    if (!keepMessage) setStatus("");
    const url = next === "signin" ? "/login/" : `/login/?mode=${next}`;
    window.history.replaceState(null, "", url);
  }

  async function handleSignIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const enteredEmail = String(data.get("email") ?? "").trim().toLowerCase();
    const password = String(data.get("password") ?? "");
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await api("/auth/login", "POST", { email: enteredEmail, password });
      broadcastSession();
      window.location.replace("/app/");
    } catch (e) {
      if (
        e instanceof ApiError &&
        e.status === 403 &&
        e.code === "verification_required"
      ) {
        setEmail(enteredEmail);
        setEmailLocked(true);
        setStatus(
          "บัญชียังไม่ยืนยันอีเมล ส่งรหัสยืนยัน 6 หลักใหม่ไปที่อีเมลของคุณแล้ว",
        );
        switchMode("verify", true);
      } else if (e instanceof ApiError && e.status === 429) {
        setError("พยายามเข้าสู่ระบบหลายครั้งเกินไป กรุณารอ 15 นาทีแล้วลองใหม่");
      } else if (e instanceof ApiError && e.status === 401) {
        setError("อีเมลหรือรหัสผ่านไม่ถูกต้อง");
      } else {
        setError("เข้าสู่ระบบไม่สำเร็จ กรุณาลองอีกครั้ง");
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSignUp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = String(data.get("name") ?? "").trim();
    const enteredEmail = String(data.get("email") ?? "").trim().toLowerCase();
    const password = String(data.get("password") ?? "");
    const consent = data.get("consent") === "on";
    if (!name) {
      setError("กรุณากรอกชื่อที่แสดง");
      return;
    }
    if (password.length < 8) {
      setError("รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร");
      return;
    }
    if (!consent) {
      setError("กรุณายอมรับข้อกำหนดการใช้งานและนโยบายความเป็นส่วนตัว");
      return;
    }
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await api("/auth/signup", "POST", {
        name,
        email: enteredEmail,
        password,
        consent: true,
      });
      setEmail(enteredEmail);
      setEmailLocked(true);
      setStatus(`ส่งรหัสยืนยัน 6 หลักไปที่ ${enteredEmail} แล้ว กรุณาตรวจอีเมล`);
      switchMode("verify", true);
    } catch (e) {
      if (e instanceof ApiError && e.status === 429) {
        setError("ส่งคำขอบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่");
      } else if (e instanceof ApiError && e.status === 400) {
        setError("กรุณาตรวจสอบข้อมูลที่กรอกอีกครั้ง");
      } else {
        setError("สร้างบัญชีไม่สำเร็จ กรุณาลองอีกครั้ง");
      }
    } finally {
      setBusy(false);
    }
  }

  function isPendingExpired(e: unknown) {
    if (
      e instanceof ApiError &&
      e.status === 401 &&
      e.code === "pending_expired"
    ) {
      setStatus("");
      setPendingExpired(true);
      setError(
        "หน้าต่างยืนยันอีเมลหมดอายุแล้ว กรุณาเข้าสู่ระบบหรือสมัครสมาชิกใหม่อีกครั้ง",
      );
      return true;
    }
    return false;
  }

  async function handleVerifyEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const targetEmail = email.trim().toLowerCase();
    const code = String(data.get("code") ?? "").trim();
    setBusy(true);
    setError("");
    try {
      await api("/auth/verify-email", "POST", { email: targetEmail, code });
      broadcastSession();
      window.location.replace("/app/");
    } catch (e) {
      if (isPendingExpired(e)) {
        return;
      } else if (e instanceof ApiError && e.status === 429) {
        setError("ลองยืนยันบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่");
      } else if (e instanceof ApiError && e.status === 401) {
        setError("รหัสไม่ถูกต้องหรือหมดอายุ กรุณาตรวจสอบหรือขอรหัสใหม่");
      } else {
        setError("ยืนยันอีเมลไม่สำเร็จ กรุณาลองอีกครั้ง");
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleResendVerify() {
    const targetEmail = email.trim().toLowerCase();
    if (!targetEmail) {
      setError("กรุณากรอกอีเมลก่อนขอรหัสใหม่");
      return;
    }
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await api("/auth/resend-verification", "POST", { email: targetEmail });
      setStatus("ส่งรหัสยืนยัน 6 หลักใหม่ไปที่อีเมลของคุณแล้ว");
    } catch (e) {
      if (isPendingExpired(e)) {
        return;
      } else if (e instanceof ApiError && e.status === 429) {
        setError("ขอรหัสบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่");
      } else {
        setError("ส่งรหัสใหม่ไม่สำเร็จ กรุณาลองอีกครั้ง");
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleForgotEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const enteredEmail = String(data.get("email") ?? "").trim().toLowerCase();
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await api("/auth/forgot-password", "POST", { email: enteredEmail });
      setEmail(enteredEmail);
      setResetCode("");
      setForgotStep("code");
      setStatus("หากมีบัญชีที่ใช้อีเมลนี้ ระบบได้ส่งรหัส 6 หลักไปแล้ว");
    } catch (e) {
      if (e instanceof ApiError && e.status === 429) {
        setError("ขอรหัสบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่");
      } else {
        setError("ส่งรหัสไม่สำเร็จ กรุณาลองอีกครั้ง");
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleForgotCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const code = String(data.get("code") ?? "").trim();
    setBusy(true);
    setError("");
    try {
      await api("/auth/verify-reset-code", "POST", { email, code });
      setResetCode(code);
      setShowPassword(false);
      setForgotStep("password");
      setStatus("รหัสถูกต้อง ตั้งรหัสผ่านใหม่เพื่อเข้าสู่ระบบ");
    } catch (e) {
      if (e instanceof ApiError && e.status === 429) {
        setError("ลองตรวจสอบบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่");
      } else if (e instanceof ApiError && e.status === 401) {
        setError("รหัสไม่ถูกต้องหรือหมดอายุ กรุณาตรวจสอบหรือขอรหัสใหม่");
      } else {
        setError("ตรวจสอบรหัสไม่สำเร็จ กรุณาลองอีกครั้ง");
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleForgotReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const password = String(data.get("password") ?? "");
    if (password.length < 8) {
      setError("รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api("/auth/reset-password", "POST", {
        email,
        code: resetCode,
        password,
      });
      broadcastSession();
      window.location.replace("/app/");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        setForgotStep("code");
        setError("รหัสหมดอายุหรือถูกใช้แล้ว กรุณาขอรหัสใหม่");
      } else if (e instanceof ApiError && e.status === 429) {
        setError("พยายามบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่");
      } else {
        setError("ตั้งรหัสผ่านใหม่ไม่สำเร็จ กรุณาลองอีกครั้ง");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <GuestRedirect />
      <div className="authShell">
        <div className="authPanel">
          {mode === "signin" && (
            <>
              <header className="authHeading">
                <h1>เข้าสู่ระบบ</h1>
                <p>เปิดดูรายการบิลสมาชิกและวันเรียกเก็บของคุณ</p>
              </header>
              {status && (
                <p role="status" className="message authNotice">
                  {status}
                </p>
              )}
              {error && (
                <p role="alert" className="message authError">
                  {error}
                </p>
              )}
              <form className="authForm" onSubmit={handleSignIn}>
                <div className="authField">
                  <label htmlFor="signin-email">อีเมล</label>
                  <input
                    id="signin-email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    defaultValue={email}
                    required
                  />
                </div>
                <div className="authField">
                  <label htmlFor="signin-password">รหัสผ่าน</label>
                  <div className="passwordControl">
                    <input
                      id="signin-password"
                      name="password"
                      type={showPassword ? "text" : "password"}
                      autoComplete="current-password"
                      required
                    />
                    <button
                      type="button"
                      className="passwordToggle"
                      aria-label={showPassword ? "ซ่อนรหัสผ่าน" : "แสดงรหัสผ่าน"}
                      aria-pressed={showPassword}
                      onClick={() => setShowPassword((value) => !value)}
                    >
                      {showPassword ? (
                        <EyeSlashIcon size={20} aria-hidden="true" />
                      ) : (
                        <EyeIcon size={20} aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>
                <button type="submit" className="primary authSubmit" disabled={busy}>
                  เข้าสู่ระบบ
                  <ArrowRightIcon weight="bold" aria-hidden="true" />
                </button>
              </form>
              <div className="authDivider" role="separator">
                <span>หรือ</span>
              </div>
              <a className="googleButton" href="/api/v1/auth/google">
                <GoogleMark />
                เข้าสู่ระบบด้วย Google
              </a>
              <div className="authLinks">
                <button
                  type="button"
                  className="textLink"
                  onClick={() => switchMode("forgot")}
                >
                  ลืมรหัสผ่าน?
                </button>
                <p className="authSwitch">
                  ยังไม่มีบัญชี?{" "}
                  <button
                    type="button"
                    className="textLink"
                    onClick={() => switchMode("signup")}
                  >
                    สมัครสมาชิก
                  </button>
                </p>
              </div>
            </>
          )}

          {mode === "signup" && (
            <>
              <header className="authHeading">
                <h1>สร้างบัญชีใหม่</h1>
                <p>เริ่มรวมบิลสมาชิกและดูยอดเฉลี่ยต่อเดือนในที่เดียว</p>
              </header>
              {status && (
                <p role="status" className="message authNotice">
                  {status}
                </p>
              )}
              {error && (
                <p role="alert" className="message authError">
                  {error}
                </p>
              )}
              <form className="authForm" onSubmit={handleSignUp}>
                <div className="authField">
                  <label htmlFor="signup-name">ชื่อที่แสดง</label>
                  <input
                    id="signup-name"
                    name="name"
                    type="text"
                    autoComplete="name"
                    maxLength={120}
                    required
                  />
                </div>
                <div className="authField">
                  <label htmlFor="signup-email">อีเมล</label>
                  <input
                    id="signup-email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    defaultValue={email}
                    required
                  />
                </div>
                <div className="authField">
                  <label htmlFor="signup-password">รหัสผ่าน</label>
                  <div className="passwordControl">
                    <input
                      id="signup-password"
                      name="password"
                      type={showPassword ? "text" : "password"}
                      autoComplete="new-password"
                      minLength={8}
                      maxLength={256}
                      required
                    />
                    <button
                      type="button"
                      className="passwordToggle"
                      aria-label={showPassword ? "ซ่อนรหัสผ่าน" : "แสดงรหัสผ่าน"}
                      aria-pressed={showPassword}
                      onClick={() => setShowPassword((value) => !value)}
                    >
                      {showPassword ? (
                        <EyeSlashIcon size={20} aria-hidden="true" />
                      ) : (
                        <EyeIcon size={20} aria-hidden="true" />
                      )}
                    </button>
                  </div>
                  <small className="fieldHint">อย่างน้อย 8 ตัวอักษร</small>
                </div>
                <label className="consentRow">
                  <input
                    type="checkbox"
                    name="consent"
                    required
                    checked={signupConsent}
                    onChange={(e) => setSignupConsent(e.target.checked)}
                  />
                  <span>
                    ฉันยินยอมให้เก็บรวบรวมและใช้ข้อมูลส่วนบุคคลตาม{" "}
                    <a href="/terms/" target="_blank" rel="noopener noreferrer">
                      ข้อกำหนดการใช้งาน
                    </a>{" "}
                    และ{" "}
                    <a
                      href="/privacy/"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      นโยบายความเป็นส่วนตัว
                    </a>
                  </span>
                </label>
                <button type="submit" className="primary authSubmit" disabled={busy}>
                  สร้างบัญชี
                  <ArrowRightIcon weight="bold" aria-hidden="true" />
                </button>
              </form>
              <div className="authDivider" role="separator">
                <span>หรือ</span>
              </div>
              <button
                type="button"
                className="googleButton"
                disabled={!signupConsent}
                onClick={() =>
                  window.location.assign("/api/v1/auth/google?consent=true")
                }
              >
                <GoogleMark />
                สมัครด้วย Google
              </button>
              <div className="authLinks">
                <p className="authSwitch">
                  มีบัญชีอยู่แล้ว?{" "}
                  <button
                    type="button"
                    className="textLink"
                    onClick={() => switchMode("signin")}
                  >
                    เข้าสู่ระบบ
                  </button>
                </p>
              </div>
            </>
          )}

          {mode === "verify" && (
            <>
              <header className="authHeading">
                <h1>ยืนยันอีเมล</h1>
                <p>
                  กรอกรหัส 6 หลักที่ส่งไปที่{" "}
                  <strong>{emailLocked ? email : "อีเมลของคุณ"}</strong> ภายใน 10 นาที
                </p>
              </header>
              {status && (
                <p role="status" className="message authNotice">
                  {status}
                </p>
              )}
              {error && (
                <p role="alert" className="message authError">
                  {error}
                </p>
              )}
              <form className="authForm" onSubmit={handleVerifyEmail}>
                {!emailLocked && (
                  <div className="authField">
                    <label htmlFor="verify-email">อีเมล</label>
                    <input
                      id="verify-email"
                      name="email"
                      type="email"
                      autoComplete="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      required
                    />
                  </div>
                )}
                <div className="authField">
                  <label htmlFor="verify-code">รหัสยืนยัน 6 หลัก</label>
                  <input
                    id="verify-code"
                    name="code"
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    autoComplete="one-time-code"
                    placeholder="000000"
                    className="codeInput"
                    required
                  />
                </div>
                <button type="submit" className="primary authSubmit" disabled={busy}>
                  ยืนยันและเข้าสู่ระบบ
                  <ArrowRightIcon weight="bold" aria-hidden="true" />
                </button>
              </form>
              <div className="authLinks">
                {pendingExpired ? (
                  <>
                    <button
                      type="button"
                      className="textLink"
                      onClick={() => switchMode("signin")}
                    >
                      เข้าสู่ระบบ
                    </button>
                    <button
                      type="button"
                      className="textLink"
                      onClick={() => switchMode("signup")}
                    >
                      สมัครสมาชิก
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="textLink"
                      disabled={busy}
                      onClick={() => void handleResendVerify()}
                    >
                      ส่งรหัสใหม่
                    </button>
                    <button
                      type="button"
                      className="textLink"
                      onClick={() => switchMode("signin")}
                    >
                      กลับไปหน้าเข้าสู่ระบบ
                    </button>
                  </>
                )}
              </div>
            </>
          )}

          {mode === "forgot" && (
            <>
              <header className="authHeading">
                <span className="stepCounter">
                  ขั้นตอนที่ {forgotStep === "email" ? 1 : forgotStep === "code" ? 2 : 3} จาก 3
                </span>
                <h1>ตั้งรหัสผ่านใหม่</h1>
                {forgotStep === "email" && (
                  <p>
                    กรอกอีเมลเพื่อรับรหัส 6 หลัก
                    หากเคยเข้าสู่ระบบด้วยรหัสอีเมลมาก่อน สามารถตั้งรหัสผ่านที่นี่ได้เช่นกัน
                  </p>
                )}
                {forgotStep === "code" && (
                  <p>
                    กรอกรหัส 6 หลักที่ส่งไปที่ <strong>{email}</strong>
                  </p>
                )}
                {forgotStep === "password" && (
                  <p>
                    ตั้งรหัสผ่านใหม่สำหรับ <strong>{email}</strong>{" "}
                    ระบบจะออกจากระบบในอุปกรณ์อื่นทั้งหมด
                  </p>
                )}
              </header>
              {status && (
                <p role="status" className="message authNotice">
                  {status}
                </p>
              )}
              {error && (
                <p role="alert" className="message authError">
                  {error}
                </p>
              )}

              {forgotStep === "email" && (
                <form className="authForm" onSubmit={handleForgotEmail}>
                  <div className="authField">
                    <label htmlFor="forgot-email">อีเมล</label>
                    <input
                      id="forgot-email"
                      name="email"
                      type="email"
                      autoComplete="email"
                      defaultValue={email}
                      required
                    />
                  </div>
                  <button
                    type="submit"
                    className="primary authSubmit"
                    disabled={busy}
                  >
                    ส่งรหัส 6 หลัก
                    <ArrowRightIcon weight="bold" aria-hidden="true" />
                  </button>
                </form>
              )}

              {forgotStep === "code" && (
                <form className="authForm" onSubmit={handleForgotCode}>
                  <div className="authField">
                    <label htmlFor="forgot-code">รหัสยืนยัน 6 หลัก</label>
                    <input
                      id="forgot-code"
                      name="code"
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]{6}"
                      maxLength={6}
                      autoComplete="one-time-code"
                      placeholder="000000"
                      className="codeInput"
                      required
                    />
                  </div>
                  <button
                    type="submit"
                    className="primary authSubmit"
                    disabled={busy}
                  >
                    ถัดไป
                    <ArrowRightIcon weight="bold" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="secondary authSecondary"
                    disabled={busy}
                    onClick={() => {
                      setForgotStep("email");
                      setError("");
                      setStatus("");
                    }}
                  >
                    เปลี่ยนอีเมลหรือขอรหัสใหม่
                  </button>
                </form>
              )}

              {forgotStep === "password" && (
                <form className="authForm" onSubmit={handleForgotReset}>
                  <div className="authField">
                    <label htmlFor="reset-password">รหัสผ่านใหม่</label>
                    <div className="passwordControl">
                      <input
                        id="reset-password"
                        name="password"
                        type={showPassword ? "text" : "password"}
                        autoComplete="new-password"
                        minLength={8}
                        maxLength={256}
                        required
                      />
                      <button
                        type="button"
                        className="passwordToggle"
                        aria-label={
                          showPassword ? "ซ่อนรหัสผ่าน" : "แสดงรหัสผ่าน"
                        }
                        aria-pressed={showPassword}
                        onClick={() => setShowPassword((value) => !value)}
                      >
                        {showPassword ? (
                          <EyeSlashIcon size={20} aria-hidden="true" />
                        ) : (
                          <EyeIcon size={20} aria-hidden="true" />
                        )}
                      </button>
                    </div>
                    <small className="fieldHint">อย่างน้อย 8 ตัวอักษร</small>
                  </div>
                  <button
                    type="submit"
                    className="primary authSubmit"
                    disabled={busy}
                  >
                    บันทึกรหัสผ่านใหม่และเข้าสู่ระบบ
                    <ArrowRightIcon weight="bold" aria-hidden="true" />
                  </button>
                </form>
              )}

              <div className="authLinks">
                <button
                  type="button"
                  className="textLink"
                  onClick={() => switchMode("signin")}
                >
                  กลับไปหน้าเข้าสู่ระบบ
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
