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
  closeLabel = "Close",
  onClose,
  children,
}: {
  title: string;
  closeLabel?: string;
  onClose: () => void;
  children: (close: () => void) => React.ReactNode;
}) {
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
          <button type="button" className="pulse-btn-icon" aria-label={closeLabel} onClick={close}>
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
          new ApiError(400, parsed.reason === "national_id" ? "national_id_not_accepted" : "promptpay_invalid"), "",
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
      setError(splitError(err, "Couldn’t save your PromptPay number. Try again.").message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <StackedDialog title={profile ? "Change PromptPay" : "Add PromptPay"} onClose={onClose}>
      {(close) => (
        <form className="pulse-split-form" onSubmit={(event) => void save(event, close)} noValidate>
          <fieldset className="pulse-fieldset">
            <legend>Receive money with</legend>
            {(["phone", "ewallet"] as const).map((option) => (
              <label key={option} className="pulse-check-label">
                <input type="radio" name="promptpayKind" checked={kind === option} onChange={() => setKind(option)} />
                <span>{option === "phone" ? "Phone number" : "E-wallet ID"}</span>
              </label>
            ))}
          </fieldset>
          <label className="pulse-field">
            <span>{kind === "phone" ? "PromptPay phone number" : "15-digit e-wallet ID"}</span>
            <input
              className="pulse-input"
              name="promptpayId"
              data-autofocus
              inputMode="numeric"
              autoComplete="off"
              maxLength={40}
              placeholder={kind === "phone" ? "e.g. 08x xxx xxxx" : "15 digits"}
              value={id}
              onChange={(event) => setId(event.target.value)}
            />
            <small className="pulse-field-hint">
              {keeps ? `Leave empty to keep ${profile.masked}. ` : ""}Don’t enter a national ID number.
            </small>
          </label>
          <label className="pulse-field">
            <span>Name shown beside the QR</span>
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
            Anyone who receives your QR can read this number inside it. WhatSubb stores it encrypted and shows
            only the last 4 digits.
          </p>
          {error && <p role="alert" className="pulse-banner pulse-banner-alert">{error}</p>}
          <div className="pulse-form-actions">
            <button type="button" className="pulse-btn pulse-btn-surface" onClick={close}>Cancel</button>
            <button type="submit" className="pulse-btn pulse-btn-accent" disabled={saving} aria-describedby="promptpay-warning">
              <ActionLabel idle="Save" busy="Saving…" isBusy={saving} />
            </button>
          </div>
        </form>
      )}
    </StackedDialog>
  );
}

/** PromptPay in Account settings: see what is saved, change it or remove it. */
export function PromptPayCard() {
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
      if (!(err instanceof ApiError && err.status === 404)) setLoadError("Couldn’t load your PromptPay details.");
    }
  }, []);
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
      setNotice("PromptPay number removed. No new QR codes can be made.");
    } catch {
      setError("Couldn’t remove your PromptPay number. Try again.");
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
      <h2 id="promptpay-heading" className="pulse-section-title">PromptPay for shared bills</h2>
      <p className="pulse-section-sub">Used only for the QR codes you send when you split a bill.</p>
      {loadError && <InlineRetryCard message={loadError} retrying={false} onRetry={() => void load()} />}
      {notice && <p role="status" className="pulse-banner pulse-banner-notice pulse-split-gap">{notice}</p>}
      {error && <p role="alert" className="pulse-banner pulse-banner-alert pulse-split-gap">{error}</p>}
      {view && (
        <div className="pulse-split-line pulse-split-gap">
          <div>
            <strong className="pulse-tabular">{profile ? profile.masked : "No number saved"}</strong>
            {profile && <small>{profile.displayName}</small>}
          </div>
          <div className="pulse-split-actions">
            {view.available && (
              <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={() => { setNotice(""); setEditing(true); }}>
                {profile ? "Change" : "Add PromptPay"}
              </button>
            )}
            {profile && !confirming && (
              <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-danger-outline" onClick={() => { setNotice(""); setConfirming(true); }}>
                Remove
              </button>
            )}
          </div>
        </div>
      )}
      {profile && confirming && (
        <div className="pulse-confirm-panel pulse-split-gap">
          <p>Remove this number? You can’t make new QR codes until you add one. QR images you already sent still work.</p>
          <div className="pulse-split-actions">
            <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={() => setConfirming(false)}>Keep it</button>
            <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-danger-solid" disabled={removing} onClick={() => void remove()}>
              <ActionLabel idle="Remove number" busy="Removing…" isBusy={removing} />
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
            setNotice("PromptPay saved.");
          }}
        />
      )}
    </section>
  );
}
