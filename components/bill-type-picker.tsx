"use client";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { CarProfileIcon, FolderSimpleIcon, HouseIcon, PlusIcon, ReceiptIcon } from "@phosphor-icons/react";
import { GENERAL_CHOICE, VEHICLE_CHOICE, type BillChoice } from "../lib/bill-draft";
import {
  HOME_SPACE,
  SPACE_NAME_MAX,
  cleanSpaceName,
  isReservedSpaceName,
  sameSpaceName,
  type BillSpace,
} from "../lib/spaces";
import { spacesApi } from "../lib/spaces-api";
import { ApiError } from "../lib/tracker-api";
import { ActionLabel } from "./loading-ui";
import { OptionPicker, type PickerOption } from "./option-picker";
import { storeSpace } from "./use-spaces";

/** What is wrong with a space name, or null. The server checks the same rules again. */
export function spaceNameProblem(raw: string, others: readonly BillSpace[]): string | null {
  const name = cleanSpaceName(raw);
  if (!name) return raw.trim() ? `Use up to ${SPACE_NAME_MAX} characters.` : "Enter a name for this space.";
  if (isReservedSpaceName(name)) return `${name} is already one of the app’s own choices. Pick another name.`;
  if (others.some((s) => sameSpaceName(s.name, name))) return "You already have a space with this name.";
  return null;
}

export function spaceSaveError(e: unknown): string {
  if (e instanceof ApiError && e.code === "space_name_taken") return "You already have a space with this name.";
  if (e instanceof ApiError && e.code === "space_name_reserved") return "That name is one of the app’s own choices. Pick another name.";
  if (e instanceof ApiError && (e.status === 412 || e.status === 404)) return "This space changed on another device. Check the list and try again.";
  if (e instanceof ApiError && e.status === 400) return "Check the name and try again.";
  return "Couldn’t save. Check your connection and try again.";
}

/**
 * The one control that says what a bill is: an ordinary bill, a vehicle bill, a home bill or a
 * bill in one of the user's own spaces. Create space is an action and is never the choice.
 */
export function BillTypePicker({
  choice,
  onChoice,
  spaces,
  loadError,
  onRetry,
}: {
  choice: BillChoice;
  onChoice: (choice: BillChoice) => void;
  spaces: readonly BillSpace[] | null;
  loadError: boolean;
  onRetry: () => void;
}) {
  const [creating, setCreating] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const custom = spaces ?? [];

  const options: PickerOption[] = [
    { key: GENERAL_CHOICE, label: "General bill", icon: <ReceiptIcon size={16} aria-hidden="true" /> },
    { key: VEHICLE_CHOICE, label: "Vehicle", icon: <CarProfileIcon size={16} aria-hidden="true" /> },
    { key: HOME_SPACE, label: "Home", icon: <HouseIcon size={16} aria-hidden="true" /> },
    ...custom.map((s) => ({ key: s.id, label: s.name, icon: <FolderSimpleIcon size={16} aria-hidden="true" /> })),
  ];
  const selected = options.find((o) => o.key === choice);

  function focusTrigger() {
    requestAnimationFrame(() =>
      rootRef.current?.querySelector<HTMLElement>(".pulse-space-trigger")?.focus({ preventScroll: true }),
    );
  }

  return (
    <div ref={rootRef} className="pulse-bill-type">
      <OptionPicker
        name="Bill type"
        listName="Bill types"
        searchLabel="Find a bill type"
        inline
        options={options}
        selectedKey={choice}
        // A saved space whose name is still loading, or was archived on another device.
        selectedLabel={selected?.label ?? (spaces === null ? "Your space" : "Archived space")}
        selectedIcon={selected?.icon}
        onChoose={(key) => {
          setCreating(false);
          onChoice(key);
        }}
        action={{
          label: "Create space",
          icon: <PlusIcon size={14} weight="bold" aria-hidden="true" />,
          onAction: () => setCreating(true),
        }}
        footer={
          loadError && (
            <p className="pulse-field-hint pulse-space-note" role="alert">
              Couldn’t load your spaces.{" "}
              <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={onRetry}>
                Try again
              </button>
            </p>
          )
        }
      />
      {creating && (
        <SpaceNameEditor
          spaces={custom}
          onCancel={() => {
            setCreating(false);
            focusTrigger();
          }}
          onCreated={(space, existed) => {
            setCreating(false);
            setAnnouncement(existed ? `${space.name} already exists and is now selected.` : `${space.name} created and selected.`);
            onChoice(space.id);
            focusTrigger();
          }}
        />
      )}
      <span className="pulse-sr-only" role="status" aria-live="polite">
        {announcement}
      </span>
    </div>
  );
}

/** A small name field that creates a space. Closing it while a save runs drops the late answer. */
export function SpaceNameEditor({
  spaces,
  onCancel,
  onCreated,
}: {
  spaces: readonly BillSpace[];
  onCancel: () => void;
  onCreated: (space: BillSpace, existed: boolean) => void;
}) {
  const ids = useId();
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const inFlight = useRef(false);

  useEffect(() => {
    mounted.current = true;
    inputRef.current?.focus();
    return () => {
      mounted.current = false;
    };
  }, []);

  async function save() {
    if (inFlight.current) return;
    const problem = spaceNameProblem(name, spaces);
    if (problem) {
      setError(problem);
      inputRef.current?.focus();
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setError("");
    const wanted = cleanSpaceName(name)!;
    try {
      const created = await spacesApi.create(wanted);
      storeSpace(created);
      if (mounted.current) onCreated(created, false);
    } catch (e) {
      // A repeat of a create that already went through: use the space that exists.
      const existing =
        e instanceof ApiError && e.code === "space_name_taken"
          ? (await spacesApi.list().catch(() => [])).find((s) => sameSpaceName(s.name, wanted))
          : undefined;
      if (existing) storeSpace(existing);
      if (!mounted.current) return;
      if (existing) onCreated(existing, true);
      else setError(spaceSaveError(e));
    } finally {
      inFlight.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  function onKey(event: KeyboardEvent<HTMLInputElement>) {
    // Enter creates the space and Escape closes this field, not the form around it.
    if (event.key === "Enter") {
      event.preventDefault();
      void save();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    }
  }

  return (
    <div
      className="pulse-fieldset pulse-space-editor"
      role="group"
      aria-label="New space"
      onInput={(event) => event.stopPropagation()}
      onChange={(event) => event.stopPropagation()}
    >
      <label className="pulse-field" htmlFor={`${ids}-name`}>
        <span>Space name</span>
        <input
          ref={inputRef}
          id={`${ids}-name`}
          className="pulse-input"
          name="newSpaceName"
          placeholder="e.g. Work"
          maxLength={SPACE_NAME_MAX}
          autoComplete="off"
          value={name}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${ids}-error` : undefined}
          onKeyDown={onKey}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      {error && (
        <p className="pulse-field-hint pulse-field-error" id={`${ids}-error`} role="alert">
          {error}
        </p>
      )}
      <div className="pulse-inline-vehicle-actions">
        <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-accent" disabled={saving} onClick={() => void save()}>
          <ActionLabel idle="Create space" busy="Creating…" isBusy={saving} />
        </button>
      </div>
    </div>
  );
}
