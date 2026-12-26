"use client";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  BankIcon,
  CheckIcon,
  CreditCardIcon,
  DeviceMobileIcon,
  MoneyWavyIcon,
  PencilSimpleIcon,
  PlusIcon,
  TrashIcon,
  WalletIcon,
  type Icon,
} from "@phosphor-icons/react";
import type { Bill } from "../lib/bills";
import { useCatalog } from "../lib/i18n/react";
import { paymentMethodsCatalog } from "../lib/i18n/messages/payment-methods";
import {
  PAYMENT_COLORS,
  PAYMENT_ISSUER_MAX,
  PAYMENT_KINDS,
  PAYMENT_LABEL_MAX,
  hasPaymentSecret,
  type PaymentColor,
  type PaymentKind,
  type PaymentMethod,
  type PaymentMethodInput,
} from "../lib/payment-methods";
import { paymentMethodsApi } from "../lib/payment-methods-api";
import { ApiError } from "../lib/tracker-api";
import { ActionLabel, InlineRetryCard } from "./loading-ui";
import { StackedDialog } from "./promptpay";
import { forgetPaymentMethod, reloadPaymentMethods, storePaymentMethod, usePaymentMethods } from "./use-payment-methods";

const KIND_ICONS: Record<PaymentKind, Icon> = {
  card: CreditCardIcon,
  bank: BankIcon,
  wallet: DeviceMobileIcon,
  cash: MoneyWavyIcon,
  other: WalletIcon,
};

/** The colour a new method starts with, until the user picks one. */
const KIND_COLORS: Record<PaymentKind, PaymentColor> = {
  card: "forest",
  bank: "ocean",
  wallet: "violet",
  cash: "sand",
  other: "slate",
};

/** "Everyday card ••4242", as text wherever a full card face would be too much. */
export function methodTitle(method: Pick<PaymentMethod, "label" | "last4">): string {
  return method.last4 ? `${method.label} ••${method.last4}` : method.label;
}

/** A thumbnail of the card, or a hatched one for bills without a method. */
export function MethodSwatch({ method }: { method: Pick<PaymentMethod, "color"> | null }) {
  return <span className="pulse-pay-swatch" data-color={method?.color ?? "none"} aria-hidden="true" />;
}

export function MethodName({ method }: { method: PaymentMethod | null }) {
  const t = useCatalog(paymentMethodsCatalog);
  return (
    <span className="pulse-pay-name">
      <MethodSwatch method={method} />
      <span>
        {method ? method.label : t.none}
        {method?.last4 && (
          <>
            <span aria-hidden="true" className="pulse-tabular"> ••{method.last4}</span>
            <span className="pulse-sr-only"> {t.endingIn(method.last4)}</span>
          </>
        )}
      </span>
    </span>
  );
}

function CardFace({ method, children }: { method: PaymentMethodInput; children?: ReactNode }) {
  const t = useCatalog(paymentMethodsCatalog);
  const KindIcon = KIND_ICONS[method.kind];
  return (
    <span className="pulse-pay-card" data-color={method.color}>
      <span className="pulse-pay-card-top">
        <span className="pulse-pay-card-label">{method.label}</span>
        <KindIcon size={20} weight="duotone" aria-hidden="true" />
      </span>
      <span className="pulse-pay-card-bottom">
        <span className="pulse-pay-card-issuer">{method.issuer ?? t.kinds[method.kind]}</span>
        {method.last4 && (
          <span className="pulse-tabular">
            <span aria-hidden="true">•••• {method.last4}</span>
            <span className="pulse-sr-only">{t.endingIn(method.last4)}</span>
          </span>
        )}
      </span>
      {children}
    </span>
  );
}

/**
 * The wallet in the bill form. Every method sits in the pocket with its name showing; the chosen
 * one rises out far enough to read its issuer and last digits.
 */
export function PaymentMethodPicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (id: string) => void;
}) {
  const t = useCatalog(paymentMethodsCatalog);
  const { methods, available, error, refresh } = usePaymentMethods();
  const [adding, setAdding] = useState(false);
  const [touched, setTouched] = useState(false);
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);
  const railRef = useRef<HTMLDivElement>(null);

  const reveal = useCallback((input: HTMLElement) => {
    // Moves the rail only, never the form around it.
    const rail = railRef.current;
    const slot = input.closest<HTMLElement>(".pulse-wallet-slot");
    if (!rail || !slot) return;
    const left = slot.offsetLeft - (rail.clientWidth - slot.offsetWidth) / 2;
    rail.scrollTo({ left, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, []);

  // Wait until the stacked dialog has unmounted (and run its focus cleanup) and the new radio exists.
  useEffect(() => {
    if (adding || !pendingFocusId) return;
    const input = Array.from(
      railRef.current?.querySelectorAll<HTMLInputElement>('input[name="paymentMethodId"]') ?? [],
    ).find((el) => el.value === pendingFocusId);
    if (!input) return;
    input.focus({ preventScroll: true });
    reveal(input);
    setPendingFocusId(null);
  }, [adding, pendingFocusId, methods, reveal]);

  if (error) {
    return (
      <div className="pulse-form-span-2">
        <InlineRetryCard message={t.errors.load} onRetry={() => void refresh()} />
      </div>
    );
  }
  if (!available || !methods) return null;
  const selected = methods.find((m) => m.id === value) ?? null;

  const choose = (id: string) => {
    setTouched(true);
    onChange(id);
  };

  return (
    <fieldset className="pulse-wallet pulse-form-span-2" data-touched={touched || undefined}>
      <legend>{t.legend}</legend>
      <div className="pulse-wallet-body">
        <div ref={railRef} className="pulse-wallet-rail">
          {methods.length > 0 && (
            <label className="pulse-wallet-slot pulse-wallet-slot-none">
              <input
                type="radio"
                name="paymentMethodId"
                value=""
                checked={!selected}
                onChange={(event) => {
                  choose("");
                  reveal(event.currentTarget);
                }}
              />
              <span className="pulse-wallet-ghost">{t.noneShort}</span>
            </label>
          )}
          {methods.map((method) => (
            <label key={method.id} className="pulse-wallet-slot">
              <input
                type="radio"
                name="paymentMethodId"
                value={method.id}
                checked={selected?.id === method.id}
                onChange={(event) => {
                  choose(method.id);
                  reveal(event.currentTarget);
                }}
              />
              <CardFace method={method}>
                <span className="pulse-pay-card-check" aria-hidden="true">
                  <CheckIcon size={12} weight="bold" />
                </span>
              </CardFace>
            </label>
          ))}
          <button
            type="button"
            className="pulse-wallet-slot pulse-wallet-add"
            data-only={methods.length === 0 || undefined}
            aria-label={t.add}
            onClick={() => setAdding(true)}
          >
            <span className="pulse-wallet-ghost">
              <PlusIcon size={16} weight="bold" aria-hidden="true" />
              {methods.length === 0 ? t.add : t.addShort}
            </span>
          </button>
        </div>
        <p className="pulse-wallet-lip">
          {methods.length === 0 ? t.emptyHint : <span key={selected?.id ?? "none"}>{selected ? methodTitle(selected) : t.none}</span>}
        </p>
      </div>
      {adding && (
        <PaymentMethodDialog
          method={null}
          onClose={() => setAdding(false)}
          onSaved={(method) => {
            choose(method.id);
            setPendingFocusId(method.id);
          }}
        />
      )}
    </fieldset>
  );
}

type FieldName = "label" | "issuer" | "last4";

export function PaymentMethodDialog({
  method,
  onClose,
  onSaved,
}: {
  method: PaymentMethod | null;
  onClose: () => void;
  onSaved: (method: PaymentMethod) => void;
}) {
  const t = useCatalog(paymentMethodsCatalog);
  const ids = useId();
  const [kind, setKind] = useState<PaymentKind>(method?.kind ?? "card");
  const [pickedColor, setPickedColor] = useState<PaymentColor | null>(method?.color ?? null);
  const [label, setLabel] = useState(method?.label ?? "");
  const [issuer, setIssuer] = useState(method?.issuer ?? "");
  const [last4, setLast4] = useState(method?.last4 ?? "");
  const [fieldError, setFieldError] = useState<{ field: FieldName; message: string } | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const last4Ref = useRef<HTMLInputElement>(null);
  const color = pickedColor ?? KIND_COLORS[kind];
  const isCash = kind === "cash";
  const input: PaymentMethodInput = {
    kind,
    label: label.trim() || (isCash ? "" : issuer.trim()) || t.kinds[kind],
    issuer: isCash ? null : issuer.trim() || null,
    last4: isCash ? null : last4 || null,
    color,
  };

  /** A full number, expiry or CVV never even reaches this component's state. */
  function typeText(field: "label" | "issuer", value: string) {
    if (hasPaymentSecret(value)) {
      setFieldError({ field, message: t.errors.secret });
      return;
    }
    setFieldError(null);
    (field === "label" ? setLabel : setIssuer)(value);
  }

  function typeDigits(value: string) {
    const digits = value.replace(/\D/g, "");
    if (digits.length > 4) {
      setFieldError({ field: "last4", message: t.errors.secret });
      return;
    }
    setFieldError(null);
    setLast4(digits);
  }

  async function save(event: FormEvent, close: () => void) {
    event.preventDefault();
    if (saving) return;
    setError("");
    if (input.last4 && input.last4.length !== 4) {
      setFieldError({ field: "last4", message: t.errors.last4 });
      last4Ref.current?.focus();
      return;
    }
    setSaving(true);
    try {
      const saved = method ? await paymentMethodsApi.update(method, input) : await paymentMethodsApi.create(input);
      storePaymentMethod(saved);
      onSaved(saved);
      close();
    } catch (e) {
      if (e instanceof ApiError && e.code === "payment_method_taken") setError(t.errors.taken);
      else if (e instanceof ApiError && e.code === "payment_secret_not_accepted") setError(t.errors.secret);
      else if (e instanceof ApiError && (e.status === 412 || e.status === 404)) {
        setError(t.errors.stale);
        reloadPaymentMethods();
      } else setError(t.errors.failed);
      setSaving(false);
    }
  }

  const described = (field: FieldName) => (fieldError?.field === field ? `${ids}-${field}-error` : undefined);
  const problem = (field: FieldName) =>
    fieldError?.field === field && (
      <small className="pulse-field-hint pulse-field-error" id={`${ids}-${field}-error`} role="alert">
        {fieldError.message}
      </small>
    );

  const dialog = (
    // Opened from inside the bill form. It is a form of its own, so it lives outside that one, and
    // React events must not reach it either: typing here is not a change to the bill.
    <div
      onSubmit={(event) => event.stopPropagation()}
      onInput={(event) => event.stopPropagation()}
      onChange={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <StackedDialog title={method ? t.editTitle : t.add} closeLabel={t.close} onClose={onClose}>
        {(close) => (
          <form className="pulse-pay-editor" noValidate onSubmit={(event) => void save(event, close)}>
            <div className="pulse-pay-preview" aria-hidden="true">
              <CardFace method={input} />
            </div>

            <fieldset className="pulse-pay-kinds">
              <legend>{t.kindLabel}</legend>
              {PAYMENT_KINDS.map((option) => {
                const KindIcon = KIND_ICONS[option];
                return (
                  <label key={option}>
                    <input
                      type="radio"
                      name="paymentKind"
                      value={option}
                      checked={kind === option}
                      onChange={() => {
                        setKind(option);
                        setFieldError(null);
                      }}
                    />
                    <span>
                      <KindIcon size={17} weight="duotone" aria-hidden="true" />
                      {t.kinds[option]}
                    </span>
                  </label>
                );
              })}
            </fieldset>

            <label className="pulse-field">
              <span>{t.name}</span>
              <input
                className="pulse-input"
                name="paymentLabel"
                autoComplete="off"
                maxLength={PAYMENT_LABEL_MAX}
                placeholder={t.namePlaceholder}
                value={label}
                aria-invalid={fieldError?.field === "label" || undefined}
                aria-describedby={described("label")}
                onChange={(event) => typeText("label", event.target.value)}
              />
              {problem("label")}
            </label>

            {!isCash && (
              <>
                <label className="pulse-field">
                  <span>{t.issuer}</span>
                  <input
                    className="pulse-input"
                    name="paymentIssuer"
                    autoComplete="off"
                    maxLength={PAYMENT_ISSUER_MAX}
                    placeholder={t.issuerPlaceholder}
                    value={issuer}
                    aria-invalid={fieldError?.field === "issuer" || undefined}
                    aria-describedby={described("issuer")}
                    onChange={(event) => typeText("issuer", event.target.value)}
                  />
                  {problem("issuer")}
                </label>
                <label className="pulse-field">
                  <span>{t.last4}</span>
                  {/* No maxLength: a pasted full number must be refused, not cut to its first 4. */}
                  <input
                    ref={last4Ref}
                    className="pulse-input pulse-tabular pulse-pay-digits"
                    name="paymentLast4"
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="4242"
                    value={last4}
                    aria-invalid={fieldError?.field === "last4" || undefined}
                    aria-describedby={described("last4") ?? `${ids}-last4-hint`}
                    onChange={(event) => typeDigits(event.target.value)}
                  />
                  {problem("last4") || (
                    <small className="pulse-field-hint" id={`${ids}-last4-hint`}>{t.last4Hint}</small>
                  )}
                </label>
              </>
            )}

            <fieldset className="pulse-pay-colors">
              <legend>{t.color}</legend>
              {PAYMENT_COLORS.map((option) => (
                <label key={option} title={t.colors[option]}>
                  <input
                    type="radio"
                    name="paymentColor"
                    value={option}
                    checked={color === option}
                    aria-label={t.colors[option]}
                    onChange={() => setPickedColor(option)}
                  />
                  <span data-color={option} aria-hidden="true">
                    <CheckIcon size={14} weight="bold" />
                  </span>
                </label>
              ))}
            </fieldset>

            {error && <p role="alert" className="pulse-banner pulse-banner-alert">{error}</p>}
            <div className="pulse-form-actions">
              <button type="button" className="pulse-btn pulse-btn-surface" onClick={close}>{t.cancel}</button>
              <button type="submit" className="pulse-btn pulse-btn-accent" disabled={saving}>
                <ActionLabel idle={t.save} busy={t.saving} isBusy={saving} />
              </button>
            </div>
          </form>
        )}
      </StackedDialog>
    </div>
  );
  return createPortal(dialog, document.querySelector(".pulse-app") ?? document.body);
}

/** Payment methods in Account: see every card, change one or delete it. */
export function PaymentMethodsCard({
  bills,
  onBillsChanged,
}: {
  bills: readonly Pick<Bill, "paymentMethodId">[];
  onBillsChanged: () => void;
}) {
  const t = useCatalog(paymentMethodsCatalog);
  const { methods, available, error: loadError, refresh } = usePaymentMethods();
  const [editing, setEditing] = useState<{ method: PaymentMethod | null } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [pendingFocus, setPendingFocus] = useState<{ kind: "add" } | { kind: "remove"; id: string } | null>(null);
  const [removing, setRemoving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const addRef = useRef<HTMLButtonElement>(null);
  const sectionRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (confirming !== null || !pendingFocus) return;
    if (pendingFocus.kind === "add") {
      addRef.current?.focus({ preventScroll: true });
      setPendingFocus(null);
      return;
    }
    const target = Array.from(
      sectionRef.current?.querySelectorAll<HTMLButtonElement>("button[data-remove-method]") ?? [],
    ).find((el) => el.dataset.removeMethod === pendingFocus.id);
    if (!target) return;
    target.focus({ preventScroll: true });
    setPendingFocus(null);
  }, [confirming, pendingFocus, methods]);

  if (!loadError && (!available || !methods)) return null;
  const count = (id: string) => bills.filter((b) => b.paymentMethodId === id).length;

  async function remove(method: PaymentMethod) {
    setRemoving(true);
    setError("");
    try {
      await paymentMethodsApi.remove(method);
      forgetPaymentMethod(method.id);
      setConfirming(null);
      setNotice(t.removed(methodTitle(method)));
      onBillsChanged();
      setPendingFocus({ kind: "add" });
    } catch (e) {
      const stale = e instanceof ApiError && (e.status === 412 || e.status === 404);
      setError(stale ? t.errors.stale : t.errors.remove);
      if (stale) {
        setConfirming(null);
        reloadPaymentMethods();
      }
    } finally {
      setRemoving(false);
    }
  }

  return (
    <section ref={sectionRef} className="pulse-card" id="payment-methods" aria-labelledby="payment-methods-heading">
      <div className="pulse-section-head">
        <div>
          <h2 id="payment-methods-heading" className="pulse-section-title">{t.settingsTitle}</h2>
          <p className="pulse-section-sub">{t.settingsSub}</p>
        </div>
        {!loadError && (
          <button
            ref={addRef}
            type="button"
            className="pulse-btn pulse-btn-sm pulse-btn-surface"
            aria-label={t.add}
            onClick={() => {
              setNotice("");
              setEditing({ method: null });
            }}
          >
            <PlusIcon size={14} weight="bold" aria-hidden="true" />
            {t.addShort}
          </button>
        )}
      </div>
      {loadError && <InlineRetryCard message={t.errors.load} onRetry={() => void refresh()} />}
      <p role="status" className={notice ? "pulse-banner pulse-banner-notice" : "pulse-sr-only"}>{notice}</p>
      {error && <p role="alert" className="pulse-banner pulse-banner-alert">{error}</p>}
      {methods && !loadError && methods.length === 0 && <p className="pulse-page-sub">{t.settingsEmpty}</p>}
      {methods && methods.length > 0 && (
        <ul className="pulse-pay-grid">
          {methods.map((method) => (
            <li key={method.id}>
              <CardFace method={method} />
              {confirming === method.id ? (
                <div
                  className="pulse-confirm-panel"
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.stopPropagation();
                      setConfirming(null);
                      setPendingFocus({ kind: "remove", id: method.id });
                    }
                  }}
                >
                  <p>{t.removeConfirm(methodTitle(method), count(method.id))}</p>
                  <div className="pulse-pay-actions">
                    <button
                      type="button"
                      className="pulse-btn pulse-btn-sm pulse-btn-surface"
                      autoFocus
                      onClick={() => {
                        setConfirming(null);
                        setPendingFocus({ kind: "remove", id: method.id });
                      }}
                    >
                      {t.keep}
                    </button>
                    <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-danger-solid" disabled={removing} onClick={() => void remove(method)}>
                      <ActionLabel idle={t.remove} busy={t.removing} isBusy={removing} />
                    </button>
                  </div>
                </div>
              ) : (
                <div className="pulse-pay-actions">
                  <span className="pulse-field-hint">{t.billCount(count(method.id))}</span>
                  <button
                    type="button"
                    className="pulse-btn-icon"
                    aria-label={t.editNamed(methodTitle(method))}
                    onClick={() => {
                      setNotice("");
                      setEditing({ method });
                    }}
                  >
                    <PencilSimpleIcon size={16} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="pulse-btn-icon"
                    data-remove-method={method.id}
                    aria-label={t.removeNamed(methodTitle(method))}
                    onClick={() => {
                      setNotice("");
                      setError("");
                      setConfirming(method.id);
                    }}
                  >
                    <TrashIcon size={16} aria-hidden="true" />
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <PaymentMethodDialog
          method={editing.method}
          onClose={() => setEditing(null)}
          onSaved={(saved) => setNotice(t.saved(methodTitle(saved)))}
        />
      )}
    </section>
  );
}
