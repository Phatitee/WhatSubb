"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { XIcon } from "@phosphor-icons/react";
import { PROMPTPAY_NAME_MAX, parsePromptPayId, type PromptPayKind } from "../lib/promptpay";
import {
  loadPromptPay,
  removePromptPay,
  savePromptPay,
  splitError,
  type PromptPayProfile,
  type PromptPayView,
} from "../lib/splits-api";
import { ApiError } from "../lib/tracker-api";
import { useCatalog, useLocale, useMessages } from "../lib/i18n/react";
import { receiptsCatalog } from "../lib/i18n/messages/receipts";
import { ActionLabel, InlineRetryCard } from "./loading-ui";

/**
 * A dialog that can sit on top of the bill detail dialog.
 *
 * React passes a dialog's close event up to its parent component, which would close the bill as
 * well, so it stops here. The browser also sends that event a moment after the dialog closed; a
 * key pressed in between would reach the card below. Closing therefore tells the parent at once.
 */
export function StackedDialog({
  title,
  closeLabel,
  onClose,
  children,
}: {
  title: string;
  closeLabel?: string;
  onClose: () => void;
  children: (close: () => void) => React.ReactNode;
}) {
  const common = useMessages();
  const dialog = useRef<HTMLDialogElement>(null);
  const finished = useRef(false);
  useEffect(() => {
    const modal = dialog.current;
    if (!modal || modal.open) return;
    const opener = document.activeElement;
    modal.showModal();
    // showModal focuses the Close button; a form starts at its first field instead.
    modal.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  const finish = () => {
    if (finished.current) return;
    finished.current = true;
    onClose();
  };
  const close = () => {
    dialog.current?.close();
    finish();
  };
  return (
    <dialog
      ref={dialog}
      className="pulse-dialog pulse-dialog-narrow"
      aria-label={title}
      onCancel={(event) => {
        event.stopPropagation();
        event.preventDefault();
        close();
      }}
      onClose={(event) => {
        event.stopPropagation();
        finish();
      }}
    >
      <div className="pulse-dialog-sheet">
        <div className="pulse-dialog-bar">
          <h2 className="pulse-dialog-title">{title}</h2>
          <button type="button" className="pulse-btn-icon" aria-label={closeLabel ?? common.actions.close} onClick={close}>
            <XIcon size={17} aria-hidden="true" />
          </button>
        </div>
        {children(close)}
      </div>
    </dialog>
  );
}

export function PromptPayDialog({
  profile,
  onClose,
  onSaved,
}: {
  profile: PromptPayProfile | null;
  onClose: () => void;
  onSaved: (view: PromptPayView) => void;
}) {
  const { locale } = useLocale();
  const t = useCatalog(receiptsCatalog).split.promptPay;
  const common = useMessages();
  const [kind, setKind] = useState<PromptPayKind>(profile?.kind ?? "phone");
  const [id, setId] = useState("");
  const [displayName, setDisplayName] = useState(profile?.displayName ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // The saved number is never sent back to the browser, so an empty field means "keep it".
  const keeps = profile !== null && profile.kind === kind && !id.trim();

  async function save(event: React.FormEvent, close: () => void) {
    event.preventDefault();
    if (saving) return;
    setError("");
    if (!keeps) {
      const parsed = parsePromptPayId(kind, id);
      if (!parsed.ok) {
        // Checked here too, so a national ID number is not even sent to the server.
        setError(splitError(
          new ApiError(400, parsed.reason === "national_id" ? "national_id_not_accepted" : "promptpay_invalid"), "", locale,
        ).message);
        return;
      }
    }
    setSaving(true);
    try {
      const view = await savePromptPay({ kind, displayName, ...(keeps ? {} : { id }) });
      onSaved(view);
      close();
    } catch (err) {
      setError(splitError(err, t.saveFailed, locale).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <StackedDialog title={profile ? t.changeTitle : t.addTitle} onClose={onClose}>
      {(close) => (
        <form className="pulse-split-form" onSubmit={(event) => void save(event, close)} noValidate>
          <fieldset className="pulse-fieldset">
            <legend>{t.receiveWithLegend}</legend>
            {(["phone", "ewallet"] as const).map((option) => (
              <label key={option} className="pulse-check-label">
                <input type="radio" name="promptpayKind" checked={kind === option} onChange={() => setKind(option)} />
                <span>{option === "phone" ? t.phoneOption : t.ewalletOption}</span>
              </label>
            ))}
          </fieldset>
          <label className="pulse-field">
            <span>{kind === "phone" ? t.phoneLabel : t.ewalletLabel}</span>
            <input
              className="pulse-input"
              name="promptpayId"
              data-autofocus
              inputMode="numeric"
              autoComplete="off"
              maxLength={40}
              placeholder={kind === "phone" ? t.phonePlaceholder : t.ewalletPlaceholder}
              value={id}
              onChange={(event) => setId(event.target.value)}
            />
            <small className="pulse-field-hint">
              {keeps ? t.keepHint(profile.masked) : ""}{t.noNationalIdHint}
            </small>
          </label>
          <label className="pulse-field">
            <span>{t.displayNameLabel}</span>
            <input
              className="pulse-input"
              name="promptpayName"
              autoComplete="off"
              maxLength={PROMPTPAY_NAME_MAX}
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
            />
          </label>
          <p className="pulse-banner pulse-banner-notice" id="promptpay-warning">
            {t.privacyWarning}
          </p>
          {error && <p role="alert" className="pulse-banner pulse-banner-alert">{error}</p>}
          <div className="pulse-form-actions">
            <button type="button" className="pulse-btn pulse-btn-surface" onClick={close}>{common.actions.cancel}</button>
            <button type="submit" className="pulse-btn pulse-btn-accent" disabled={saving} aria-describedby="promptpay-warning">
              <ActionLabel idle={common.actions.save} busy={common.actions.saving} isBusy={saving} />
            </button>
          </div>
        </form>
      )}
    </StackedDialog>
  );
}

/** PromptPay in Account settings: see what is saved, change it or remove it. */
export function PromptPayCard() {
  const splitT = useCatalog(receiptsCatalog).split;
  const t = splitT.promptPay;
  const common = useMessages();
  const [view, setView] = useState<PromptPayView | null>(null);
  const [loadError, setLoadError] = useState("");
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setLoadError("");
    try {
      setView(await loadPromptPay());
    } catch (err) {
      // An API without this feature yet: leave the card out.
      if (!(err instanceof ApiError && err.status === 404)) setLoadError(t.loadError);
    }
  }, [t.loadError]);
  useEffect(() => {
    void load();
  }, [load]);

  async function remove() {
    setRemoving(true);
    setError("");
    try {
      await removePromptPay();
      setView((current) => current && { ...current, profile: null });
      setConfirming(false);
      setNotice(t.removedNotice);
    } catch {
      setError(t.removeFailed);
    } finally {
      setRemoving(false);
    }
  }

  if (!view && !loadError) return null;
  // Nothing saved and nothing can be saved: there is nothing to do here.
  if (view && !view.available && !view.profile) return null;
  const profile = view?.profile ?? null;
  return (
    <section className="pulse-card" aria-labelledby="promptpay-heading">
      <h2 id="promptpay-heading" className="pulse-section-title">{t.cardHeading}</h2>
      <p className="pulse-section-sub">{t.cardSub}</p>
      {loadError && <InlineRetryCard message={loadError} retrying={false} onRetry={() => void load()} />}
      {notice && <p role="status" className="pulse-banner pulse-banner-notice pulse-split-gap">{notice}</p>}
      {error && <p role="alert" className="pulse-banner pulse-banner-alert pulse-split-gap">{error}</p>}
      {view && (
        <div className="pulse-split-line pulse-split-gap">
          <div>
            <strong className="pulse-tabular">{profile ? profile.masked : t.noNumberSaved}</strong>
            {profile && <small>{profile.displayName}</small>}
          </div>
          <div className="pulse-split-actions">
            {view.available && (
              <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={() => { setNotice(""); setEditing(true); }}>
                {profile ? splitT.changeBtn : t.addTitle}
              </button>
            )}
            {profile && !confirming && (
              <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-danger-outline" onClick={() => { setNotice(""); setConfirming(true); }}>
                {common.actions.remove}
              </button>
            )}
          </div>
        </div>
      )}
      {profile && confirming && (
        <div className="pulse-confirm-panel pulse-split-gap">
          <p>{t.removeConfirmText}</p>
          <div className="pulse-split-actions">
            <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={() => setConfirming(false)}>{t.keepIt}</button>
            <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-danger-solid" disabled={removing} onClick={() => void remove()}>
              <ActionLabel idle={t.removeNumber} busy={t.removing} isBusy={removing} />
            </button>
          </div>
        </div>
      )}
      {editing && (
        <PromptPayDialog
          profile={profile}
          onClose={() => setEditing(false)}
          onSaved={(next) => {
            setView(next);
            setNotice(splitT.promptPaySaved);
          }}
        />
      )}
    </section>
  );
}
