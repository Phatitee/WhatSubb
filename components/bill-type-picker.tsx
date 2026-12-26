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
import { pickCatalog, type Locale } from "../lib/i18n";
import { billsCatalog } from "../lib/i18n/messages/bills";
import { useCatalog, useLocale, useMessages } from "../lib/i18n/react";
import { ActionLabel } from "./loading-ui";
import { OptionPicker, type PickerOption } from "./option-picker";
import { storeSpace } from "./use-spaces";

/** What is wrong with a space name, or null. The server checks the same rules again. */
export function spaceNameProblem(
  raw: string,
  others: readonly BillSpace[],
  locale: Locale = "en",
): string | null {
  const t = pickCatalog(billsCatalog, locale).spaces;
  const name = cleanSpaceName(raw);
  if (!name) return raw.trim() ? t.nameTooLong(SPACE_NAME_MAX) : t.enterSpaceName;
  if (isReservedSpaceName(name)) return t.reservedSpaceName(name);
  if (others.some((s) => sameSpaceName(s.name, name))) return t.duplicateSpaceName;
  return null;
}

export function spaceSaveError(e: unknown, locale: Locale = "en"): string {
  const b = pickCatalog(billsCatalog, locale);
  const t = b.spaces;
  if (e instanceof ApiError && e.code === "space_name_taken") return t.duplicateSpaceName;
  if (e instanceof ApiError && e.code === "space_name_reserved") return t.serverReservedSpaceName;
  if (e instanceof ApiError && (e.status === 412 || e.status === 404)) return t.spaceChangedElsewhere;
  if (e instanceof ApiError && e.status === 400) return t.checkSpaceName;
  return b.mutations.saveFailed;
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
  const common = useMessages();
  const t = useCatalog(billsCatalog).spaces;
  const [creating, setCreating] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const custom = spaces ?? [];

  const options: PickerOption[] = [
    { key: GENERAL_CHOICE, label: t.generalBill, icon: <ReceiptIcon size={16} aria-hidden="true" /> },
    { key: VEHICLE_CHOICE, label: t.vehicleChoice, icon: <CarProfileIcon size={16} aria-hidden="true" /> },
    { key: HOME_SPACE, label: t.home, icon: <HouseIcon size={16} aria-hidden="true" /> },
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
        name={t.billType}
        listName={t.billTypes}
        searchLabel={t.findBillType}
        inline
        options={options}
        selectedKey={choice}
        // A saved space whose name is still loading, or was archived on another device.
        selectedLabel={selected?.label ?? (spaces === null ? t.yourSpace : t.archivedSpace)}
        selectedIcon={selected?.icon}
        onChoose={(key) => {
          setCreating(false);
          onChoice(key);
        }}
        action={{
          label: t.createSpace,
          icon: <PlusIcon size={14} weight="bold" aria-hidden="true" />,
          onAction: () => setCreating(true),
        }}
        footer={
          loadError && (
            <p className="pulse-field-hint pulse-space-note" role="alert">
              {t.loadError}{" "}
              <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={onRetry}>
                {common.actions.retry}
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
            setAnnouncement(existed ? t.alreadyExistsSelected(space.name) : t.createdSelected(space.name));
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
  const { locale } = useLocale();
  const common = useMessages();
  const t = useCatalog(billsCatalog).spaces;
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
    const problem = spaceNameProblem(name, spaces, locale);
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
      else setError(spaceSaveError(e, locale));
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
      aria-label={t.newSpaceAria}
      onInput={(event) => event.stopPropagation()}
      onChange={(event) => event.stopPropagation()}
    >
      <label className="pulse-field" htmlFor={`${ids}-name`}>
        <span>{t.spaceNameLabel}</span>
        <input
          ref={inputRef}
          id={`${ids}-name`}
          className="pulse-input"
          name="newSpaceName"
          placeholder={t.spaceNamePlaceholder}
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
          {common.actions.cancel}
        </button>
        <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-accent" disabled={saving} onClick={() => void save()}>
          <ActionLabel idle={t.createSpace} busy={t.creating} isBusy={saving} />
        </button>
      </div>
    </div>
  );
}
