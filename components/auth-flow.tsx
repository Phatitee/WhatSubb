"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  EyeIcon,
  EyeSlashIcon,
} from "@phosphor-icons/react";
import { api, ApiError } from "../lib/tracker-api";
import { rememberPendingNext, safeAppPath } from "../lib/app-actions";

/** Where to go after signing in: a safe page inside the app from `next`, or the Schedule. */
function destinationAfterSignIn(): string {
  if (typeof window === "undefined") return "/app/";
  return safeAppPath(new URLSearchParams(window.location.search).get("next")) ?? "/app/";
}
import { GuestRedirect } from "./guest-redirect";
import { ActionLabel } from "./loading-ui";
import { PulseBrand } from "./pulse-brand";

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
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [signupConsent, setSignupConsent] = useState(false);
  const [verifyCode, setVerifyCode] = useState("");
  const [forgotCodeInput, setForgotCodeInput] = useState("");
  const inFlightRef = useRef(false);
  const userTransitionedRef = useRef(false);
  const primaryInputRef = useRef<HTMLInputElement>(null);
  const busy = busyAction !== null;

  useEffect(() => {
    if (!userTransitionedRef.current) return;
    primaryInputRef.current?.focus();
  }, [mode, forgotStep]);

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
      setStatus("Your session expired. Sign in again to continue.");
    }
    const oauthError = params.get("error");
    if (oauthError === "google_cancelled") {
      setError("Google sign-in was cancelled.");
    } else if (oauthError === "google_unavailable") {
      setError("Google sign-in is not available right now.");
    } else if (oauthError === "google_failed") {
      setError("Google sign-in didn’t complete. Please try again.");
    } else if (oauthError === "consent_required") {
      setError("Accept the Terms of Service and Privacy Policy before continuing with Google.");
    }
  }, []);

  function switchMode(next: AuthMode, keepMessage = false) {
    userTransitionedRef.current = true;
    setMode(next);
    setForgotStep("email");
    setShowPassword(false);
    setVerifyCode("");
    setForgotCodeInput("");
    setError("");
    setPendingExpired(false);
    if (!keepMessage) setStatus("");
    const params = new URLSearchParams();
    if (next !== "signin") params.set("mode", next);
    const keep = safeAppPath(new URLSearchParams(window.location.search).get("next"));
    if (keep) params.set("next", keep);
    const query = params.toString();
    const url = query ? `/login/?${query}` : "/login/";
    window.history.replaceState(null, "", url);
  }

  async function handleSignIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlightRef.current) return;
    const data = new FormData(event.currentTarget);
    const enteredEmail = String(data.get("email") ?? "").trim().toLowerCase();
    const password = String(data.get("password") ?? "");
    inFlightRef.current = true;
    setBusyAction("signin");
    setError("");
    setStatus("");
    try {
      await api("/auth/login", "POST", { email: enteredEmail, password });
      broadcastSession();
      rememberPendingNext(null);
      window.location.replace(destinationAfterSignIn());
    } catch (e) {
      if (
        e instanceof ApiError &&
        e.status === 403 &&
        e.code === "verification_required"
      ) {
        setEmail(enteredEmail);
        setEmailLocked(true);
        setStatus("Your email isn’t verified yet. We sent a fresh 6-digit code to your inbox.");
        switchMode("verify", true);
      } else if (e instanceof ApiError && e.status === 429) {
        setError("Too many sign-in attempts. Wait 15 minutes and try again.");
      } else if (e instanceof ApiError && e.status === 401) {
        setError("Incorrect email or password.");
      } else {
        setError("Couldn’t sign in. Please try again.");
      }
    } finally {
      inFlightRef.current = false;
      setBusyAction(null);
    }
  }

  async function handleSignUp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlightRef.current) return;
    const data = new FormData(event.currentTarget);
    const name = String(data.get("name") ?? "").trim();
    const enteredEmail = String(data.get("email") ?? "").trim().toLowerCase();
    const password = String(data.get("password") ?? "");
    const consent = data.get("consent") === "on";
    if (!name) {
      setError("Enter your display name.");
      return;
    }
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (!consent) {
      setError("Accept the Terms of Service and Privacy Policy to continue.");
      return;
    }
    inFlightRef.current = true;
    setBusyAction("signup");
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
      setStatus(`We sent a 6-digit verification code to ${enteredEmail}.`);
      switchMode("verify", true);
    } catch (e) {
      if (e instanceof ApiError && e.status === 429) {
        setError("Too many requests. Please wait a moment and try again.");
      } else if (e instanceof ApiError && e.status === 400) {
        setError("Check your details and try again.");
      } else {
        setError("Couldn’t create your account. Please try again.");
      }
    } finally {
      inFlightRef.current = false;
      setBusyAction(null);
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
      setError("Verification window expired. Sign in or sign up again to get a new code.");
      return true;
    }
    return false;
  }

  async function handleVerifyEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlightRef.current) return;
    const targetEmail = email.trim().toLowerCase();
    const code = verifyCode.trim();
    inFlightRef.current = true;
    setBusyAction("verify");
    setError("");
    try {
      await api("/auth/verify-email", "POST", { email: targetEmail, code });
      broadcastSession();
      rememberPendingNext(null);
      window.location.replace(destinationAfterSignIn());
    } catch (e) {
      if (isPendingExpired(e)) {
        return;
      } else if (e instanceof ApiError && e.status === 429) {
        setError("Too many attempts. Please wait a moment and try again.");
      } else if (e instanceof ApiError && e.status === 401) {
        setError("That code is invalid or expired. Check it or request a new one.");
      } else {
        setError("Couldn’t verify your email. Please try again.");
      }
    } finally {
      inFlightRef.current = false;
      setBusyAction(null);
    }
  }

  async function handleResendVerify() {
    if (inFlightRef.current) return;
    const targetEmail = email.trim().toLowerCase();
    if (!targetEmail) {
      setError("Enter your email before requesting a new code.");
      return;
    }
    inFlightRef.current = true;
    setBusyAction("resend");
    setError("");
    setStatus("");
    try {
      await api("/auth/resend-verification", "POST", { email: targetEmail });
      setStatus("We sent a fresh 6-digit code to your inbox.");
    } catch (e) {
      if (isPendingExpired(e)) {
        return;
      } else if (e instanceof ApiError && e.status === 429) {
        setError("Too many code requests. Please wait a moment.");
      } else {
        setError("Couldn’t send a new code. Please try again.");
      }
    } finally {
      inFlightRef.current = false;
      setBusyAction(null);
    }
  }

  async function handleForgotEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlightRef.current) return;
    const data = new FormData(event.currentTarget);
    const enteredEmail = String(data.get("email") ?? "").trim().toLowerCase();
    inFlightRef.current = true;
    setBusyAction("forgot-email");
    setError("");
    setStatus("");
    try {
      await api("/auth/forgot-password", "POST", { email: enteredEmail });
      userTransitionedRef.current = true;
      setEmail(enteredEmail);
      setResetCode("");
      setForgotCodeInput("");
      setForgotStep("code");
      setStatus("If an account exists for that email, we sent a 6-digit code.");
    } catch (e) {
      if (e instanceof ApiError && e.status === 429) {
        setError("Too many requests. Please wait a moment and try again.");
      } else {
        setError("Couldn’t send a reset code. Please try again.");
      }
    } finally {
      inFlightRef.current = false;
      setBusyAction(null);
    }
  }

  async function handleForgotCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlightRef.current) return;
    const code = forgotCodeInput.trim();
    inFlightRef.current = true;
    setBusyAction("forgot-code");
    setError("");
    try {
      await api("/auth/verify-reset-code", "POST", { email, code });
      userTransitionedRef.current = true;
      setResetCode(code);
      setShowPassword(false);
      setForgotStep("password");
      setStatus("Code verified. Choose a new password to sign in.");
    } catch (e) {
      if (e instanceof ApiError && e.status === 429) {
        setError("Too many attempts. Please wait a moment and try again.");
      } else if (e instanceof ApiError && e.status === 401) {
        setError("That code is invalid or expired. Check it or request a new one.");
      } else {
        setError("Couldn’t check your code. Please try again.");
      }
    } finally {
      inFlightRef.current = false;
      setBusyAction(null);
    }
  }

  async function handleForgotReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlightRef.current) return;
    const data = new FormData(event.currentTarget);
    const password = String(data.get("password") ?? "");
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    inFlightRef.current = true;
    setBusyAction("forgot-reset");
    setError("");
    try {
      await api("/auth/reset-password", "POST", {
        email,
        code: resetCode,
        password,
      });
      broadcastSession();
      rememberPendingNext(null);
      window.location.replace(destinationAfterSignIn());
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        userTransitionedRef.current = true;
        setForgotStep("code");
        setError("Code expired or already used. Request a new code.");
      } else if (e instanceof ApiError && e.status === 429) {
        setError("Too many attempts. Please wait a moment and try again.");
      } else {
        setError("Couldn’t save your new password. Please try again.");
      }
    } finally {
      inFlightRef.current = false;
      setBusyAction(null);
    }
  }

  return (
    <>
      <GuestRedirect />
      <div className="pulse-auth-card">
        <div className="pulse-auth-brand">
          <PulseBrand href="/" label="WhatSubb home" />
        </div>

        {mode === "signin" && (
          <>
            <header key="signin" className="pulse-auth-heading pulse-auth-step-enter">
              <h1>Know every bill before it hits</h1>
              <p>Sign in with your email or Google. Syncs across mobile and desktop.</p>
            </header>
            {status && (
              <p role="status" className="pulse-banner pulse-banner-notice">
                {status}
              </p>
            )}
            {error && (
              <p role="alert" className="pulse-banner pulse-banner-alert">
                {error}
              </p>
            )}
            <a
              className="pulse-google-btn"
              href="/api/v1/auth/google"
              onClick={() => rememberPendingNext(destinationAfterSignIn())}
            >
              <GoogleMark />
              Continue with Google
            </a>
            <div className="pulse-divider-or" role="separator">
              <span>or sign in with email</span>
            </div>
            <form className="pulse-auth-form" onSubmit={handleSignIn}>
              <div className="pulse-field">
                <label htmlFor="signin-email">Email address</label>
                <input
                  ref={primaryInputRef}
                  id="signin-email"
                  className="pulse-input"
                  name="email"
                  type="email"
                  autoComplete="email"
                  placeholder="you@example.com"
                  defaultValue={email}
                  required
                />
              </div>
              <div className="pulse-field">
                <label htmlFor="signin-password">Password</label>
                <div className="pulse-password-wrap">
                  <input
                    id="signin-password"
                    className="pulse-input"
                    name="password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    required
                  />
                  <button
                    type="button"
                    className="pulse-password-toggle"
                    aria-label={showPassword ? "Hide password" : "Show password"}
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
              <button
                type="submit"
                className="pulse-btn pulse-btn-accent pulse-btn-full"
                disabled={busy}
              >
                <ActionLabel idle="Sign in" busy="Signing in…" isBusy={busyAction === "signin"} />
              </button>
            </form>
            <div className="pulse-auth-links">
              <button
                type="button"
                className="pulse-text-link"
                onClick={() => switchMode("forgot")}
              >
                Forgot password?
              </button>
              <p style={{ margin: 0 }}>
                New to WhatSubb?{" "}
                <button
                  type="button"
                  className="pulse-text-link"
                  onClick={() => switchMode("signup")}
                >
                  Create account
                </button>
              </p>
            </div>
          </>
        )}

        {mode === "signup" && (
          <>
            <header key="signup" className="pulse-auth-heading pulse-auth-step-enter">
              <h1>Create your account</h1>
              <p>Track recurring bills, free trials, and monthly averages in one place.</p>
            </header>
            {status && (
              <p role="status" className="pulse-banner pulse-banner-notice">
                {status}
              </p>
            )}
            {error && (
              <p role="alert" className="pulse-banner pulse-banner-alert">
                {error}
              </p>
            )}
            <form className="pulse-auth-form" onSubmit={handleSignUp}>
              <div className="pulse-field">
                <label htmlFor="signup-name">Display name</label>
                <input
                  ref={primaryInputRef}
                  id="signup-name"
                  className="pulse-input"
                  name="name"
                  type="text"
                  autoComplete="name"
                  placeholder="Your name"
                  maxLength={120}
                  required
                />
              </div>
              <div className="pulse-field">
                <label htmlFor="signup-email">Email address</label>
                <input
                  id="signup-email"
                  className="pulse-input"
                  name="email"
                  type="email"
                  autoComplete="email"
                  placeholder="you@example.com"
                  defaultValue={email}
                  required
                />
              </div>
              <div className="pulse-field">
                <label htmlFor="signup-password">Password</label>
                <div className="pulse-password-wrap">
                  <input
                    id="signup-password"
                    className="pulse-input"
                    name="password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    minLength={8}
                    maxLength={256}
                    required
                  />
                  <button
                    type="button"
                    className="pulse-password-toggle"
                    aria-label={showPassword ? "Hide password" : "Show password"}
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
                <small className="pulse-field-hint">At least 8 characters</small>
              </div>
              <label className="pulse-consent-row">
                <input
                  type="checkbox"
                  name="consent"
                  required
                  checked={signupConsent}
                  onChange={(e) => setSignupConsent(e.target.checked)}
                />
                <span>
                  I agree to the{" "}
                  <a href="/terms/" target="_blank" rel="noopener noreferrer">
                    Terms of Service
                  </a>{" "}
                  and{" "}
                  <a href="/privacy/" target="_blank" rel="noopener noreferrer">
                    Privacy Policy
                  </a>
                </span>
              </label>
              <button
                type="submit"
                className="pulse-btn pulse-btn-accent pulse-btn-full"
                disabled={busy}
              >
                <ActionLabel
                  idle="Create account"
                  busy="Creating…"
                  isBusy={busyAction === "signup"}
                />
              </button>
            </form>
            <div className="pulse-divider-or" role="separator">
              <span>or</span>
            </div>
            <button
              type="button"
              className="pulse-google-btn"
              disabled={!signupConsent}
              onClick={() => {
                rememberPendingNext(destinationAfterSignIn());
                window.location.assign("/api/v1/auth/google?consent=true");
              }}
            >
              <GoogleMark />
              Sign up with Google
            </button>
            <div className="pulse-auth-links">
              <p style={{ margin: 0 }}>
                Already have an account?{" "}
                <button
                  type="button"
                  className="pulse-text-link"
                  onClick={() => switchMode("signin")}
                >
                  Sign in
                </button>
              </p>
            </div>
          </>
        )}

        {mode === "verify" && (
          <>
            <header key="verify" className="pulse-auth-heading pulse-auth-step-enter">
              <h1>Verify your email</h1>
              <p>
                Enter the 6-digit code sent to{" "}
                <strong>{emailLocked ? email : "your email"}</strong> within 10 minutes.
              </p>
            </header>
            {status && (
              <p role="status" className="pulse-banner pulse-banner-notice">
                {status}
              </p>
            )}
            {error && (
              <p role="alert" className="pulse-banner pulse-banner-alert">
                {error}
              </p>
            )}
            <form className="pulse-auth-form" onSubmit={handleVerifyEmail}>
              {!emailLocked && (
                <div className="pulse-field">
                  <label htmlFor="verify-email">Email address</label>
                  <input
                    id="verify-email"
                    className="pulse-input"
                    name="email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                </div>
              )}
              <div className="pulse-field">
                <label htmlFor="verify-code">6-digit verification code</label>
                <input
                  ref={primaryInputRef}
                  id="verify-code"
                  className="pulse-input pulse-code-input"
                  name="code"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  autoComplete="one-time-code"
                  placeholder="000000"
                  value={verifyCode}
                  onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  required
                />
              </div>
              <button
                type="submit"
                className="pulse-btn pulse-btn-accent pulse-btn-full"
                disabled={busy}
              >
                <ActionLabel
                  idle="Verify and sign in"
                  busy="Verifying…"
                  isBusy={busyAction === "verify"}
                />
              </button>
            </form>
            <div className="pulse-auth-links">
              {pendingExpired ? (
                <>
                  <button
                    type="button"
                    className="pulse-text-link"
                    onClick={() => switchMode("signin")}
                  >
                    Sign in
                  </button>
                  <button
                    type="button"
                    className="pulse-text-link"
                    onClick={() => switchMode("signup")}
                  >
                    Create account
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="pulse-text-link"
                    disabled={busy}
                    onClick={() => void handleResendVerify()}
                  >
                    <ActionLabel
                      idle="Resend code"
                      busy="Sending…"
                      isBusy={busyAction === "resend"}
                    />
                  </button>
                  <button
                    type="button"
                    className="pulse-text-link"
                    onClick={() => switchMode("signin")}
                  >
                    Back to sign in
                  </button>
                </>
              )}
            </div>
          </>
        )}

        {mode === "forgot" && (
          <>
            <header
              key={`forgot-${forgotStep}`}
              className="pulse-auth-heading pulse-auth-step-enter"
            >
              <span className="pulse-auth-step">
                Step {forgotStep === "email" ? 1 : forgotStep === "code" ? 2 : 3} of 3
              </span>
              <h1>Reset your password</h1>
              {forgotStep === "email" && (
                <p>Enter your email address and we’ll send a 6-digit verification code.</p>
              )}
              {forgotStep === "code" && (
                <p>
                  Enter the 6-digit code sent to <strong>{email}</strong>.
                </p>
              )}
              {forgotStep === "password" && (
                <p>
                  Choose a new password for <strong>{email}</strong>. Other signed-in devices will be signed out.
                </p>
              )}
            </header>
            {status && (
              <p role="status" className="pulse-banner pulse-banner-notice">
                {status}
              </p>
            )}
            {error && (
              <p role="alert" className="pulse-banner pulse-banner-alert">
                {error}
              </p>
            )}

            {forgotStep === "email" && (
              <form className="pulse-auth-form" onSubmit={handleForgotEmail}>
                <div className="pulse-field">
                  <label htmlFor="forgot-email">Email address</label>
                  <input
                    ref={primaryInputRef}
                    id="forgot-email"
                    className="pulse-input"
                    name="email"
                    type="email"
                    autoComplete="email"
                    defaultValue={email}
                    required
                  />
                </div>
                <button
                  type="submit"
                  className="pulse-btn pulse-btn-accent pulse-btn-full"
                  disabled={busy}
                >
                  <ActionLabel
                    idle="Send 6-digit code"
                    busy="Sending…"
                    isBusy={busyAction === "forgot-email"}
                  />
                </button>
              </form>
            )}

            {forgotStep === "code" && (
              <form className="pulse-auth-form" onSubmit={handleForgotCode}>
                <div className="pulse-field">
                  <label htmlFor="forgot-code">6-digit verification code</label>
                  <input
                    ref={primaryInputRef}
                    id="forgot-code"
                    className="pulse-input pulse-code-input"
                    name="code"
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    autoComplete="one-time-code"
                    placeholder="000000"
                    value={forgotCodeInput}
                    onChange={(e) =>
                      setForgotCodeInput(e.target.value.replace(/\D/g, "").slice(0, 6))
                    }
                    required
                  />
                </div>
                <button
                  type="submit"
                  className="pulse-btn pulse-btn-accent pulse-btn-full"
                  disabled={busy}
                >
                  <ActionLabel
                    idle="Continue"
                    busy="Checking…"
                    isBusy={busyAction === "forgot-code"}
                  />
                </button>
                <button
                  type="button"
                  className="pulse-btn pulse-btn-surface pulse-btn-full"
                  disabled={busy}
                  onClick={() => {
                    userTransitionedRef.current = true;
                    setForgotStep("email");
                    setError("");
                    setStatus("");
                  }}
                >
                  Change email or resend
                </button>
              </form>
            )}

            {forgotStep === "password" && (
              <form className="pulse-auth-form" onSubmit={handleForgotReset}>
                <div className="pulse-field">
                  <label htmlFor="reset-password">New password</label>
                  <div className="pulse-password-wrap">
                    <input
                      ref={primaryInputRef}
                      id="reset-password"
                      className="pulse-input"
                      name="password"
                      type={showPassword ? "text" : "password"}
                      autoComplete="new-password"
                      minLength={8}
                      maxLength={256}
                      required
                    />
                    <button
                      type="button"
                      className="pulse-password-toggle"
                      aria-label={showPassword ? "Hide password" : "Show password"}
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
                  <small className="pulse-field-hint">At least 8 characters</small>
                </div>
                <button
                  type="submit"
                  className="pulse-btn pulse-btn-accent pulse-btn-full"
                  disabled={busy}
                >
                  <ActionLabel
                    idle="Save new password and sign in"
                    busy="Saving…"
                    isBusy={busyAction === "forgot-reset"}
                  />
                </button>
              </form>
            )}

            <div className="pulse-auth-links">
              <button
                type="button"
                className="pulse-text-link"
                onClick={() => switchMode("signin")}
              >
                Back to sign in
              </button>
            </div>
          </>
        )}
      </div>
    </>
  );
}
