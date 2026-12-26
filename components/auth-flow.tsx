"use client";
import { Fragment, useEffect, useRef, useState, type FormEvent } from "react";
import {
  EyeIcon,
  EyeSlashIcon,
} from "@phosphor-icons/react";
import { api, ApiError, postAuthWithLocaleFallback } from "../lib/tracker-api";
import { rememberPendingNext, safeAppPath } from "../lib/app-actions";
import { authCatalog } from "../lib/i18n/messages/auth";
import { useCatalog, useLocale } from "../lib/i18n/react";
import { GuestRedirect } from "./guest-redirect";
import { LanguageSwitch } from "./language-switch";
import { ActionLabel } from "./loading-ui";
import { PulseBrand } from "./pulse-brand";

function PhraseHeading({ text }: { text: string }) {
  const parts = text.split("|");
  if (parts.length === 1) return <>{text}</>;
  return (
    <>
      {parts.map((part, idx) => (
        <Fragment key={idx}>
          {idx > 0 && <wbr />}
          <span className="pulse-nowrap">{part}</span>
        </Fragment>
      ))}
    </>
  );
}

/** Where to go after signing in: a safe page inside the app from `next`, or the Schedule. */
function destinationAfterSignIn(): string {
  if (typeof window === "undefined") return "/app/";
  return safeAppPath(new URLSearchParams(window.location.search).get("next")) ?? "/app/";
}

type AuthMode = "signin" | "signup" | "verify" | "forgot";
type ForgotStep = "email" | "code" | "password";

type AuthStatusKey =
  | { kind: "sessionExpired" }
  | { kind: "verificationSent"; email: string }
  | { kind: "unverifiedSent" }
  | { kind: "freshCodeSent" }
  | { kind: "forgotSent" }
  | { kind: "codeVerified" };

type AuthErrorKey = keyof (typeof authCatalog)["en"]["errors"];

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

export function AuthPageShell({ initialMode = "signin" }: { initialMode?: AuthMode }) {
  const t = useCatalog(authCatalog);
  return (
    <div className="pulse-app pulse-auth-page">
      <a className="skip-link" href="#main">
        {t.skipToSignIn}
      </a>
      <main id="main" className="pulse-auth-shell" tabIndex={-1}>
        <AuthFlow initialMode={initialMode} />
        <a className="pulse-auth-back" href="/">
          {t.backToHome}
        </a>
      </main>
    </div>
  );
}

export function AuthFlow({ initialMode = "signin" }: { initialMode?: AuthMode }) {
  const { locale } = useLocale();
  const t = useCatalog(authCatalog);
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [forgotStep, setForgotStep] = useState<ForgotStep>("email");
  const [email, setEmail] = useState("");
  const [emailLocked, setEmailLocked] = useState(false);
  const [pendingExpired, setPendingExpired] = useState(false);
  const [resetCode, setResetCode] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorKey, setErrorKey] = useState<AuthErrorKey | null>(null);
  const [statusKey, setStatusKey] = useState<AuthStatusKey | null>(null);
  const [signupConsent, setSignupConsent] = useState(false);
  const [verifyCode, setVerifyCode] = useState("");
  const [forgotCodeInput, setForgotCodeInput] = useState("");
  const inFlightRef = useRef(false);
  const userTransitionedRef = useRef(false);
  const primaryInputRef = useRef<HTMLInputElement>(null);
  const busy = busyAction !== null;

  const error = errorKey ? t.errors[errorKey] : "";
  const status = statusKey
    ? statusKey.kind === "verificationSent"
      ? t.status.verificationSent(statusKey.email)
      : t.status[statusKey.kind]
    : "";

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
      setStatusKey({ kind: "sessionExpired" });
    }
    const oauthError = params.get("error");
    if (oauthError === "google_cancelled") {
      setErrorKey("googleCancelled");
    } else if (oauthError === "google_unavailable") {
      setErrorKey("googleUnavailable");
    } else if (oauthError === "google_failed") {
      setErrorKey("googleFailed");
    } else if (oauthError === "consent_required") {
      setErrorKey("consentRequired");
    }
  }, []);

  function switchMode(next: AuthMode, keepMessage = false) {
    userTransitionedRef.current = true;
    setMode(next);
    setForgotStep("email");
    setShowPassword(false);
    setVerifyCode("");
    setForgotCodeInput("");
    setErrorKey(null);
    setPendingExpired(false);
    if (!keepMessage) setStatusKey(null);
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
    setErrorKey(null);
    setStatusKey(null);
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
        setStatusKey({ kind: "unverifiedSent" });
        switchMode("verify", true);
      } else if (e instanceof ApiError && e.status === 429) {
        setErrorKey("tooManySignin");
      } else if (e instanceof ApiError && e.status === 401) {
        setErrorKey("invalidCredentials");
      } else {
        setErrorKey("signinFailed");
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
      setErrorKey("enterName");
      return;
    }
    if (password.length < 8) {
      setErrorKey("passwordTooShort");
      return;
    }
    if (!consent) {
      setErrorKey("acceptConsent");
      return;
    }
    inFlightRef.current = true;
    setBusyAction("signup");
    setErrorKey(null);
    setStatusKey(null);
    try {
      await postAuthWithLocaleFallback(
        "/auth/signup",
        {
          name,
          email: enteredEmail,
          password,
          consent: true,
        },
        locale,
      );
      setEmail(enteredEmail);
      setEmailLocked(true);
      setStatusKey({ kind: "verificationSent", email: enteredEmail });
      switchMode("verify", true);
    } catch (e) {
      if (e instanceof ApiError && e.status === 429) {
        setErrorKey("tooManyRequests");
      } else if (e instanceof ApiError && e.status === 400) {
        setErrorKey("checkDetails");
      } else {
        setErrorKey("signupFailed");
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
      setStatusKey(null);
      setPendingExpired(true);
      setErrorKey("pendingExpired");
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
    setErrorKey(null);
    try {
      await api("/auth/verify-email", "POST", { email: targetEmail, code });
      broadcastSession();
      rememberPendingNext(null);
      window.location.replace(destinationAfterSignIn());
    } catch (e) {
      if (isPendingExpired(e)) {
        return;
      } else if (e instanceof ApiError && e.status === 429) {
        setErrorKey("tooManyAttempts");
      } else if (e instanceof ApiError && e.status === 401) {
        setErrorKey("invalidCode");
      } else {
        setErrorKey("verifyFailed");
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
      setErrorKey("enterEmailFirst");
      return;
    }
    inFlightRef.current = true;
    setBusyAction("resend");
    setErrorKey(null);
    setStatusKey(null);
    try {
      await postAuthWithLocaleFallback(
        "/auth/resend-verification",
        { email: targetEmail },
        locale,
      );
      setStatusKey({ kind: "freshCodeSent" });
    } catch (e) {
      if (isPendingExpired(e)) {
        return;
      } else if (e instanceof ApiError && e.status === 429) {
        setErrorKey("tooManyCodeRequests");
      } else {
        setErrorKey("resendFailed");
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
    setErrorKey(null);
    setStatusKey(null);
    try {
      await postAuthWithLocaleFallback(
        "/auth/forgot-password",
        { email: enteredEmail },
        locale,
      );
      userTransitionedRef.current = true;
      setEmail(enteredEmail);
      setResetCode("");
      setForgotCodeInput("");
      setForgotStep("code");
      setStatusKey({ kind: "forgotSent" });
    } catch (e) {
      if (e instanceof ApiError && e.status === 429) {
        setErrorKey("tooManyRequests");
      } else {
        setErrorKey("forgotSendFailed");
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
    setErrorKey(null);
    try {
      await api("/auth/verify-reset-code", "POST", { email, code });
      userTransitionedRef.current = true;
      setResetCode(code);
      setShowPassword(false);
      setForgotStep("password");
      setStatusKey({ kind: "codeVerified" });
    } catch (e) {
      if (e instanceof ApiError && e.status === 429) {
        setErrorKey("tooManyAttempts");
      } else if (e instanceof ApiError && e.status === 401) {
        setErrorKey("invalidCode");
      } else {
        setErrorKey("checkCodeFailed");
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
      setErrorKey("passwordTooShort");
      return;
    }
    inFlightRef.current = true;
    setBusyAction("forgot-reset");
    setErrorKey(null);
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
        setErrorKey("resetCodeExpired");
      } else if (e instanceof ApiError && e.status === 429) {
        setErrorKey("tooManyAttempts");
      } else {
        setErrorKey("savePasswordFailed");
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
          <PulseBrand href="/" label={t.homeLabel} />
          <LanguageSwitch variant="compact" />
        </div>

        {mode === "signin" && (
          <>
            <header key="signin" className="pulse-auth-heading pulse-auth-step-enter">
              <h1>
                <PhraseHeading text={t.signinTitle} />
              </h1>
              <p>{t.signinSubtitle}</p>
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
              {t.continueWithGoogle}
            </a>
            <div className="pulse-divider-or" role="separator">
              <span>{t.orSignInEmail}</span>
            </div>
            <form className="pulse-auth-form" onSubmit={handleSignIn}>
              <div className="pulse-field">
                <label htmlFor="signin-email">{t.emailLabel}</label>
                <input
                  ref={primaryInputRef}
                  id="signin-email"
                  className="pulse-input"
                  name="email"
                  type="email"
                  autoComplete="email"
                  placeholder={t.emailPlaceholder}
                  defaultValue={email}
                  required
                />
              </div>
              <div className="pulse-field">
                <label htmlFor="signin-password">{t.passwordLabel}</label>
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
                    aria-label={showPassword ? t.hidePassword : t.showPassword}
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
                <ActionLabel
                  idle={t.signIn}
                  busy={t.signingIn}
                  isBusy={busyAction === "signin"}
                />
              </button>
            </form>
            <div className="pulse-auth-links">
              <button
                type="button"
                className="pulse-text-link"
                onClick={() => switchMode("forgot")}
              >
                {t.forgotPassword}
              </button>
              <p style={{ margin: 0 }}>
                {t.newToWhatSubb}{" "}
                <button
                  type="button"
                  className="pulse-text-link"
                  onClick={() => switchMode("signup")}
                >
                  {t.createAccount}
                </button>
              </p>
            </div>
          </>
        )}

        {mode === "signup" && (
          <>
            <header key="signup" className="pulse-auth-heading pulse-auth-step-enter">
              <h1>{t.signupTitle}</h1>
              <p>{t.signupSubtitle}</p>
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
                <label htmlFor="signup-name">{t.nameLabel}</label>
                <input
                  ref={primaryInputRef}
                  id="signup-name"
                  className="pulse-input"
                  name="name"
                  type="text"
                  autoComplete="name"
                  placeholder={t.namePlaceholder}
                  maxLength={120}
                  required
                />
              </div>
              <div className="pulse-field">
                <label htmlFor="signup-email">{t.emailLabel}</label>
                <input
                  id="signup-email"
                  className="pulse-input"
                  name="email"
                  type="email"
                  autoComplete="email"
                  placeholder={t.emailPlaceholder}
                  defaultValue={email}
                  required
                />
              </div>
              <div className="pulse-field">
                <label htmlFor="signup-password">{t.passwordLabel}</label>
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
                    aria-label={showPassword ? t.hidePassword : t.showPassword}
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
                <small className="pulse-field-hint">{t.passwordHint}</small>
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
                  {t.consentBefore}
                  <a href="/terms/" target="_blank" rel="noopener noreferrer">
                    {t.terms}
                  </a>
                  {t.consentAnd}
                  <a href="/privacy/" target="_blank" rel="noopener noreferrer">
                    {t.privacy}
                  </a>
                </span>
              </label>
              <button
                type="submit"
                className="pulse-btn pulse-btn-accent pulse-btn-full"
                disabled={busy}
              >
                <ActionLabel
                  idle={t.createAccount}
                  busy={t.creatingAccount}
                  isBusy={busyAction === "signup"}
                />
              </button>
            </form>
            <div className="pulse-divider-or" role="separator">
              <span>{t.or}</span>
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
              {t.signUpWithGoogle}
            </button>
            <div className="pulse-auth-links">
              <p style={{ margin: 0 }}>
                {t.alreadyHaveAccount}{" "}
                <button
                  type="button"
                  className="pulse-text-link"
                  onClick={() => switchMode("signin")}
                >
                  {t.signIn}
                </button>
              </p>
            </div>
          </>
        )}

        {mode === "verify" && (
          <>
            <header key="verify" className="pulse-auth-heading pulse-auth-step-enter">
              <h1>{t.verifyTitle}</h1>
              <p>
                {t.verifyLeadBefore}
                <strong>{emailLocked ? email : t.verifyLeadFallback}</strong>
                {t.verifyLeadAfter}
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
                  <label htmlFor="verify-email">{t.emailLabel}</label>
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
                <label htmlFor="verify-code">{t.codeLabel}</label>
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
                  idle={t.verifyAndSignIn}
                  busy={t.verifying}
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
                    {t.signIn}
                  </button>
                  <button
                    type="button"
                    className="pulse-text-link"
                    onClick={() => switchMode("signup")}
                  >
                    {t.createAccount}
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
                      idle={t.resendCode}
                      busy={t.sending}
                      isBusy={busyAction === "resend"}
                    />
                  </button>
                  <button
                    type="button"
                    className="pulse-text-link"
                    onClick={() => switchMode("signin")}
                  >
                    {t.backToSignIn}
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
                {t.forgotStep(forgotStep === "email" ? 1 : forgotStep === "code" ? 2 : 3)}
              </span>
              <h1>{t.forgotTitle}</h1>
              {forgotStep === "email" && <p>{t.forgotEmailLead}</p>}
              {forgotStep === "code" && (
                <p>
                  {t.forgotCodeLead}{" "}
                  <strong>{email}</strong>
                  {locale === "en" ? "." : ""}
                </p>
              )}
              {forgotStep === "password" && (
                <p>
                  {t.forgotPasswordLeadBefore}
                  <strong>{email}</strong>
                  {t.forgotPasswordLeadAfter}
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
                  <label htmlFor="forgot-email">{t.emailLabel}</label>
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
                    idle={t.sendCode}
                    busy={t.sending}
                    isBusy={busyAction === "forgot-email"}
                  />
                </button>
              </form>
            )}

            {forgotStep === "code" && (
              <form className="pulse-auth-form" onSubmit={handleForgotCode}>
                <div className="pulse-field">
                  <label htmlFor="forgot-code">{t.codeLabel}</label>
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
                    idle={t.continueBtn}
                    busy={t.checking}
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
                    setErrorKey(null);
                    setStatusKey(null);
                  }}
                >
                  {t.changeEmailOrResend}
                </button>
              </form>
            )}

            {forgotStep === "password" && (
              <form className="pulse-auth-form" onSubmit={handleForgotReset}>
                <div className="pulse-field">
                  <label htmlFor="reset-password">{t.newPasswordLabel}</label>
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
                      aria-label={showPassword ? t.hidePassword : t.showPassword}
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
                  <small className="pulse-field-hint">{t.passwordHint}</small>
                </div>
                <button
                  type="submit"
                  className="pulse-btn pulse-btn-accent pulse-btn-full"
                  disabled={busy}
                >
                  <ActionLabel
                    idle={t.savePasswordAndSignIn}
                    busy={t.saving}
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
                {t.backToSignIn}
              </button>
            </div>
          </>
        )}
      </div>
    </>
  );
}
