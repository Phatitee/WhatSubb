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

  const money = (minor: number) => billMoney(minor, bill.currency);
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
      return setError("Enter a display name for each friend, not a phone number or email.");
    const lead = Number(leadDays);
    if (!/^\d+$/.test(leadDays.trim()) || lead > maxDays) return setError(`Choose 0 to ${maxDays} days for this bill.`);
    if (custom) {
      if (parseMinorUnits(owner) === null || members.some((member) => !member.amount))
        return setError("Enter an amount for each friend. Your own amount can be 0.");
      if (left !== 0) return setError(`The amounts must add up to ${money(total ?? 0)}.`);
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
      onSaved(saved, "Split saved.");
      close();
    } catch (err) {
      const { message, stale } = splitError(err, "Couldn’t save the split. Try again.");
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
      onSaved(await stopSplit(bill.id, view.version), "Split stopped. Past periods are still here.");
      close();
    } catch (err) {
      const { message, stale } = splitError(err, "Couldn’t stop the split. Try again.");
      if (stale) onStale(message);
      else setError(message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <StackedDialog title={view.active ? "Edit split" : "Split this bill"} onClose={onClose}>
      {(close) => (
        <form className="pulse-split-form" onSubmit={(event) => void submit(event, close)} noValidate>
          <p className="pulse-detail-lead pulse-split-lead">
            {bill.name}{total !== null && <> · <strong>{money(total)}</strong></>}
          </p>
          <fieldset className="pulse-fieldset">
            <legend>Friends</legend>
            <ul ref={list} className="pulse-split-friends">
              {rows.map((row, index) => (
                <li key={row.key}>
                  <input
                    className="pulse-input"
                    aria-label={`Friend ${index + 1} name`}
                    placeholder="Display name"
                    autoComplete="off"
                    data-autofocus={index === 0 && !row.id ? "" : undefined}
                    maxLength={MEMBER_NAME_MAX}
                    value={row.name}
                    onChange={(event) => edit(row.key, { name: event.target.value })}
                  />
                  {mode === "custom" && (
                    <input
                      className="pulse-input pulse-split-amount"
                      aria-label={`Friend ${index + 1} amount in ${bill.currency}`}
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
                    aria-label={`Remove ${row.name.trim() || `friend ${index + 1}`}`}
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
                <span>You</span>
                <input
                  className="pulse-input pulse-split-amount"
                  aria-label={`Your amount in ${bill.currency}`}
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
                Add friend
              </button>
            </div>
            {suggestions.length > 0 && (
              <div role="group" aria-label="Friends from other bills in this space" className="pulse-split-suggest">
                <small className="pulse-field-hint">From other bills in this space</small>
                <div className="pulse-split-actions">
                  {suggestions.map((name) => (
                    <button key={name} type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" aria-label={`Add ${name}`} onClick={() => addRow(name)}>
                      <PlusIcon size={14} aria-hidden="true" />
                      {name}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <small className="pulse-field-hint">
              Names are only for you. Friends don’t need an account and don’t get access to your bills or spaces.
            </small>
          </fieldset>

          <fieldset className="pulse-fieldset">
            <legend>How to split</legend>
            <label className="pulse-check-label">
              <input type="radio" name="splitMode" checked={mode === "equal"} onChange={() => chooseMode("equal")} />
              <span>Equally, including you</span>
            </label>
            <label className="pulse-check-label">
              <input type="radio" name="splitMode" checked={mode === "custom"} onChange={() => chooseMode("custom")} />
              <span>Custom amounts</span>
            </label>
            <p role="status" className="pulse-split-preview" data-off={mode === "custom" && left !== 0 ? "" : undefined}>
              {total === null
                ? ""
                : mode === "equal"
                  ? equal
                    ? `Each friend pays ${money(equal.friends[0])}. You pay ${money(equal.owner)}.`
                    : "This bill is too small to split between this many people."
                  : left === 0
                    ? `Adds up to ${money(total)}.`
                    : left > 0
                      ? `${money(left)} left to assign.`
                      : `${money(-left)} over the bill.`}
            </p>
          </fieldset>

          <label className="pulse-field">
            <span>Start collecting</span>
            <span className="pulse-split-days">
              <input
                className="pulse-input"
                name="leadDays"
                type="number"
                inputMode="numeric"
                min={0}
                max={maxDays}
                aria-label="Days before the charge to start collecting"
                value={leadDays}
                onChange={(event) => setLeadDays(event.target.value)}
              />
              days before the charge
            </span>
          </label>
          {view.collections.length > 0 && view.active && (
            <p className="pulse-field-hint">
              Changes apply from the next period. You can update the current one from the bill.
            </p>
          )}
          {error && <p role="alert" className="pulse-banner pulse-banner-alert">{error}</p>}
          <div className="pulse-form-actions">
            <button type="button" className="pulse-btn pulse-btn-surface" onClick={close}>Cancel</button>
            <button type="submit" className="pulse-btn pulse-btn-accent" disabled={busy !== null}>
              <ActionLabel idle="Save split" busy="Saving…" isBusy={busy === "save"} />
            </button>
          </div>
          {view.active && (
            confirmStop ? (
              <div className="pulse-confirm-panel">
                <p>No new periods will be created. Past periods stay, and you can still collect unpaid shares.</p>
                <div className="pulse-split-actions">
                  <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={() => setConfirmStop(false)}>Keep splitting</button>
                  <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-danger-solid" disabled={busy !== null} onClick={() => void stop(close)}>
                    <ActionLabel idle="Stop splitting" busy="Stopping…" isBusy={busy === "stop"} />
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-ghost" onClick={() => setConfirmStop(true)}>
                Stop splitting this bill
              </button>
            )
          )}
        </form>
      )}
    </StackedDialog>
  );
}
