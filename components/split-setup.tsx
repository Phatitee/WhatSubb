"use client";
import { useRef, useState } from "react";
import { PlusIcon, TrashIcon } from "@phosphor-icons/react";
import { parseMinorUnits, type Bill } from "../lib/bills";
import {
  MEMBER_NAME_MAX,
  SPLIT_LEAD_DEFAULT,
  SPLIT_MEMBERS_MAX,
  cleanMemberName,
  maxLeadDays,
  splitEqually,
  type SplitMode,
} from "../lib/splits";
import { saveSplit, splitError, stopSplit, type SplitView } from "../lib/splits-api";
import { useCatalog, useLocale, useMessages } from "../lib/i18n/react";
import { receiptsCatalog } from "../lib/i18n/messages/receipts";
import { billMoney } from "./bill-dashboard";
import { ActionLabel } from "./loading-ui";
import { StackedDialog } from "./promptpay";

type Row = { key: number; id?: string; name: string; amount: string };

const typed = (minor: number | null) => (minor === null ? "" : (minor / 100).toFixed(2));

/** Who shares the bill, how it is divided and when to start collecting. */
export function SplitSetupDialog({
  bill,
  view,
  onClose,
  onSaved,
  onStale,
}: {
  bill: Pick<Bill, "id" | "name" | "currency" | "cycle" | "cycleInterval">;
  view: SplitView;
  onClose: () => void;
  onSaved: (view: SplitView, notice: string) => void;
  onStale: (message: string) => void;
}) {
  const { locale } = useLocale();
  const splitT = useCatalog(receiptsCatalog).split;
  const t = splitT.setup;
  const common = useMessages();
  const settings = view.settings;
  const total = view.amountToSplit;
  const maxDays = maxLeadDays(bill);
  const nextKey = useRef(settings?.members.length ?? 1);
  const [rows, setRows] = useState<Row[]>(() =>
    settings?.members.length
      ? settings.members.map((member, key) => ({ key, id: member.id, name: member.name, amount: typed(member.amountInMinorUnits) }))
      : [{ key: 0, name: "", amount: "" }],
  );
  const [mode, setMode] = useState<SplitMode>(settings?.mode ?? "equal");
  const [owner, setOwner] = useState(typed(settings?.ownerAmountInMinorUnits ?? null));
  const [leadDays, setLeadDays] = useState(String(settings?.leadDays ?? SPLIT_LEAD_DEFAULT));
  const [busy, setBusy] = useState<"save" | "stop" | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);
  const [error, setError] = useState("");
  const list = useRef<HTMLUListElement>(null);

  const money = (minor: number) => billMoney(minor, bill.currency, locale);
  const equal = total === null ? null : splitEqually(total, rows.length);
  const sum = [owner, ...rows.map((row) => row.amount)].reduce((acc, value) => acc + (parseMinorUnits(value) ?? 0), 0);
  const left = (total ?? 0) - sum;
  const used = new Set(rows.map((row) => row.name.trim().toLocaleLowerCase()));
  const suggestions = view.suggestions.filter((name) => !used.has(name.toLocaleLowerCase()));

  function addRow(name = "") {
    setRows((current) => {
      const empty = name && current.findIndex((row) => !row.id && !row.name.trim());
      if (typeof empty === "number" && empty >= 0) return current.map((row, i) => (i === empty ? { ...row, name } : row));
      return current.length >= SPLIT_MEMBERS_MAX ? current : [...current, { key: nextKey.current++, name, amount: "" }];
    });
    if (!name) requestAnimationFrame(() => list.current?.querySelector<HTMLInputElement>("li:last-child input")?.focus());
  }
  const edit = (key: number, change: Partial<Row>) =>
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...change } : row)));

  function chooseMode(next: SplitMode) {
    setMode(next);
    // Start custom amounts from the equal split, so the total is right before any change.
    if (next === "custom" && equal && !owner && rows.every((row) => !row.amount)) {
      setOwner(typed(equal.owner));
      setRows((current) => current.map((row, i) => ({ ...row, amount: typed(equal.friends[i]) })));
    }
  }

  async function submit(event: React.FormEvent, close: () => void) {
    event.preventDefault();
    if (busy) return;
    setError("");
    const custom = mode === "custom";
    const members = rows.map((row) => ({ row, name: cleanMemberName(row.name), amount: parseMinorUnits(row.amount) }));
    if (members.some((member) => !member.name))
      return setError(t.enterDisplayName);
    const lead = Number(leadDays);
    if (!/^\d+$/.test(leadDays.trim()) || lead > maxDays) return setError(t.leadDaysRange(maxDays));
    if (custom) {
      if (parseMinorUnits(owner) === null || members.some((member) => !member.amount))
        return setError(t.enterAmounts);
      if (left !== 0) return setError(t.mustAddUp(money(total ?? 0)));
    }
    setBusy("save");
    try {
      const saved = await saveSplit(bill.id, {
        mode,
        leadDays: lead,
        ownerAmountInMinorUnits: custom ? parseMinorUnits(owner) : null,
        members: members.map(({ row, name, amount }) => ({
          ...(row.id ? { id: row.id } : {}), name: name!, amountInMinorUnits: custom ? amount : null,
        })),
      }, view.version);
      onSaved(saved, t.splitSaved);
      close();
    } catch (err) {
      const { message, stale } = splitError(err, t.saveFailed, locale);
      if (stale) onStale(message);
      else setError(message);
    } finally {
      setBusy(null);
    }
  }

  async function stop(close: () => void) {
    if (busy || view.version === null) return;
    setBusy("stop");
    setError("");
    try {
      onSaved(await stopSplit(bill.id, view.version), t.splitStopped);
      close();
    } catch (err) {
      const { message, stale } = splitError(err, t.stopFailed, locale);
      if (stale) onStale(message);
      else setError(message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <StackedDialog title={view.active ? splitT.editSplit : splitT.splitThisBill} onClose={onClose}>
      {(close) => (
        <form className="pulse-split-form" onSubmit={(event) => void submit(event, close)} noValidate>
          <p className="pulse-detail-lead pulse-split-lead">
            {bill.name}{total !== null && <> · <strong>{money(total)}</strong></>}
          </p>
          <fieldset className="pulse-fieldset">
            <legend>{t.friendsLegend}</legend>
            <ul ref={list} className="pulse-split-friends">
              {rows.map((row, index) => (
                <li key={row.key}>
                  <input
                    className="pulse-input"
                    aria-label={t.friendNameAria(index + 1)}
                    placeholder={t.displayNamePlaceholder}
                    autoComplete="off"
                    data-autofocus={index === 0 && !row.id ? "" : undefined}
                    maxLength={MEMBER_NAME_MAX}
                    value={row.name}
                    onChange={(event) => edit(row.key, { name: event.target.value })}
                  />
                  {mode === "custom" && (
                    <input
                      className="pulse-input pulse-split-amount"
                      aria-label={t.friendAmountAria(index + 1, bill.currency)}
                      placeholder="0.00"
                      inputMode="decimal"
                      autoComplete="off"
                      value={row.amount}
                      onChange={(event) => edit(row.key, { amount: event.target.value })}
                    />
                  )}
                  <button
                    type="button"
                    className="pulse-btn-icon"
                    aria-label={t.removeFriendAria(row.name.trim() || t.friendFallback(index + 1))}
                    disabled={rows.length === 1}
                    onClick={() => setRows((current) => current.filter((item) => item.key !== row.key))}
                  >
                    <TrashIcon size={16} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
            {mode === "custom" && (
              <label className="pulse-split-you">
                <span>{t.youLabel}</span>
                <input
                  className="pulse-input pulse-split-amount"
                  aria-label={t.yourAmountAria(bill.currency)}
                  placeholder="0.00"
                  inputMode="decimal"
                  autoComplete="off"
                  value={owner}
                  onChange={(event) => setOwner(event.target.value)}
                />
              </label>
            )}
            <div className="pulse-split-actions">
              <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" disabled={rows.length >= SPLIT_MEMBERS_MAX} onClick={() => addRow()}>
                <PlusIcon size={14} aria-hidden="true" />
                {t.addFriend}
              </button>
            </div>
            {suggestions.length > 0 && (
              <div role="group" aria-label={t.suggestionsAria} className="pulse-split-suggest">
                <small className="pulse-field-hint">{t.suggestionsHint}</small>
                <div className="pulse-split-actions">
                  {suggestions.map((name) => (
                    <button key={name} type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" aria-label={t.addNameAria(name)} onClick={() => addRow(name)}>
                      <PlusIcon size={14} aria-hidden="true" />
                      {name}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <small className="pulse-field-hint">
              {t.namesPrivacyHint}
            </small>
          </fieldset>

          <fieldset className="pulse-fieldset">
            <legend>{t.howToSplitLegend}</legend>
            <label className="pulse-check-label">
              <input type="radio" name="splitMode" checked={mode === "equal"} onChange={() => chooseMode("equal")} />
              <span>{t.equallyLabel}</span>
            </label>
            <label className="pulse-check-label">
              <input type="radio" name="splitMode" checked={mode === "custom"} onChange={() => chooseMode("custom")} />
              <span>{t.customLabel}</span>
            </label>
            <p role="status" className="pulse-split-preview" data-off={mode === "custom" && left !== 0 ? "" : undefined}>
              {total === null
                ? ""
                : mode === "equal"
                  ? equal
                    ? t.equalPreview(money(equal.friends[0]), money(equal.owner))
                    : t.tooSmall
                  : left === 0
                    ? t.addsUpTo(money(total))
                    : left > 0
                      ? t.leftToAssign(money(left))
                      : t.overTheBill(money(-left))}
            </p>
          </fieldset>

          <label className="pulse-field">
            <span>{t.startCollecting}</span>
            <span className="pulse-split-days">
              <input
                className="pulse-input"
                name="leadDays"
                type="number"
                inputMode="numeric"
                min={0}
                max={maxDays}
                aria-label={t.leadDaysAria}
                value={leadDays}
                onChange={(event) => setLeadDays(event.target.value)}
              />
              {t.daysBeforeCharge}
            </span>
          </label>
          {view.collections.length > 0 && view.active && (
            <p className="pulse-field-hint">
              {t.changesNextPeriodHint}
            </p>
          )}
          {error && <p role="alert" className="pulse-banner pulse-banner-alert">{error}</p>}
          <div className="pulse-form-actions">
            <button type="button" className="pulse-btn pulse-btn-surface" onClick={close}>{common.actions.cancel}</button>
            <button type="submit" className="pulse-btn pulse-btn-accent" disabled={busy !== null}>
              <ActionLabel idle={t.saveSplit} busy={common.actions.saving} isBusy={busy === "save"} />
            </button>
          </div>
          {view.active && (
            confirmStop ? (
              <div className="pulse-confirm-panel">
                <p>{t.stopConfirmText}</p>
                <div className="pulse-split-actions">
                  <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={() => setConfirmStop(false)}>{t.keepSplitting}</button>
                  <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-danger-solid" disabled={busy !== null} onClick={() => void stop(close)}>
                    <ActionLabel idle={t.stopSplitting} busy={t.stopping} isBusy={busy === "stop"} />
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-ghost" onClick={() => setConfirmStop(true)}>
                {t.stopSplittingBill}
              </button>
            )
          )}
        </form>
      )}
    </StackedDialog>
  );
}
