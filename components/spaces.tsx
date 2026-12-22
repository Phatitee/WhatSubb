"use client";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  ArrowLeftIcon,
  CarProfileIcon,
  CaretDownIcon,
  CheckIcon,
  PencilSimpleIcon,
  PlusIcon,
  XIcon,
} from "@phosphor-icons/react";
import type { Bill } from "../lib/bills";
import { ApiError } from "../lib/tracker-api";
import {
  VEHICLE_MAKE_MODEL_MAX,
  VEHICLE_NAME_MAX,
  VEHICLE_REGISTRATION_MAX,
  VEHICLE_RENEWAL_SHORT_LABELS,
  vehicleSummary,
  type Space,
  type Vehicle,
  type VehicleSummary,
} from "../lib/vehicles";
import { vehiclesApi } from "../lib/vehicles-api";
import { billDate, billMoney } from "./bill-dashboard";
import { ActionLabel } from "./loading-ui";
import { storeVehicle } from "./use-vehicles";

// Spaces group bills inside Bills (C-10, C-25). They never add a top-level tab.

const SEARCH_FROM = 8;

type SpaceOption = { key: string; label: string; count: number; group?: "Vehicles"; space: Space };

export function spaceKey(space: Space) {
  if (space.kind === "all") return "all";
  return space.vehicleId ? `vehicle:${space.vehicleId}` : "vehicles";
}

export function spaceLabel(space: Space, vehicles: readonly Vehicle[] | null) {
  if (space.kind === "all") return "All bills";
  if (!space.vehicleId) return "Vehicles";
  return vehicles?.find((v) => v.id === space.vehicleId)?.name ?? "Vehicle";
}

/** A compact selector for the current space. A popover on every width, never a row of tabs. */
export function SpacePicker({
  space,
  vehicles,
  bills,
  onChange,
  onManage,
}: {
  space: Space;
  vehicles: readonly Vehicle[] | null;
  bills: readonly Pick<Bill, "vehicleId">[];
  onChange: (space: Space) => void;
  onManage: () => void;
}) {
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const options = useMemo<SpaceOption[]>(() => {
    const counts = new Map<string, number>();
    let linked = 0;
    for (const bill of bills) {
      if (!bill.vehicleId) continue;
      linked++;
      counts.set(bill.vehicleId, (counts.get(bill.vehicleId) ?? 0) + 1);
    }
    const active = (vehicles ?? []).filter((v) => v.archivedAt === null);
    return [
      { key: "all", label: "All bills", count: bills.length, space: { kind: "all" } },
      { key: "vehicles", label: "All vehicles", count: linked, group: "Vehicles", space: { kind: "vehicles" } },
      ...active.map<SpaceOption>((v) => ({
        key: `vehicle:${v.id}`,
        label: v.name,
        count: counts.get(v.id) ?? 0,
        group: "Vehicles",
        space: { kind: "vehicles", vehicleId: v.id },
      })),
    ];
  }, [bills, vehicles]);

  const showSearch = options.length > SEARCH_FROM;
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
  }, [options, query]);
  const currentKey = spaceKey(space);

  useEffect(() => {
    if (!open) return;
    const selected = Math.max(0, visible.findIndex((o) => o.key === currentKey));
    setActiveIndex(selected);
    requestAnimationFrame(() => (showSearch ? searchRef.current : listRef.current)?.focus());
    // Only when the popover opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!popover.current?.contains(target) && !trigger.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  useEffect(() => {
    if (activeIndex >= visible.length) setActiveIndex(Math.max(0, visible.length - 1));
  }, [visible.length, activeIndex]);

  function close(returnFocus = true) {
    setOpen(false);
    setQuery("");
    if (returnFocus) trigger.current?.focus();
  }

  function choose(option: SpaceOption) {
    onChange(option.space);
    close();
  }

  function onKey(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((i) => Math.min(visible.length - 1, i + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((i) => Math.max(0, i - 1));
    } else if (event.key === "Home" && event.currentTarget === listRef.current) {
      event.preventDefault();
      setActiveIndex(0);
    } else if (event.key === "End" && event.currentTarget === listRef.current) {
      event.preventDefault();
      setActiveIndex(visible.length - 1);
    } else if (event.key === "Enter" || (event.key === " " && event.currentTarget === listRef.current)) {
      const option = visible[activeIndex];
      if (option) {
        event.preventDefault();
        choose(option);
      }
    } else if (event.key === "Tab") {
      close(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);

  return (
    <div className="pulse-space-picker">
      <button
        ref={trigger}
        type="button"
        className="pulse-space-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${ids}-list` : undefined}
        aria-label={`Space: ${spaceLabel(space, vehicles)}`}
        onClick={() => (open ? close() : setOpen(true))}
      >
        {space.kind === "vehicles" && <CarProfileIcon size={16} aria-hidden="true" />}
        <span className="pulse-space-trigger-label">{spaceLabel(space, vehicles)}</span>
        <CaretDownIcon size={14} weight="bold" aria-hidden="true" />
      </button>
      {open && (
        <div ref={popover} className="pulse-space-popover" role="dialog" aria-label="Choose a space">
          {showSearch && (
            <input
              ref={searchRef}
              type="search"
              className="pulse-input pulse-space-search"
              placeholder="Find a space"
              aria-label="Find a space"
              aria-controls={`${ids}-list`}
              aria-activedescendant={visible[activeIndex] ? `${ids}-opt-${activeIndex}` : undefined}
              value={query}
              onKeyDown={onKey}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveIndex(0);
              }}
            />
          )}
          <ul
            ref={listRef}
            id={`${ids}-list`}
            role="listbox"
            tabIndex={-1}
            aria-label="Spaces"
            aria-activedescendant={visible[activeIndex] ? `${ids}-opt-${activeIndex}` : undefined}
            className="pulse-space-list"
            onKeyDown={onKey}
          >
            {visible.length === 0 && <li className="pulse-space-empty">No space matches.</li>}
            {visible.map((option, index) => (
              <li
                key={option.key}
                id={`${ids}-opt-${index}`}
                data-index={index}
                role="option"
                aria-selected={option.key === currentKey}
                data-active={index === activeIndex || undefined}
                data-group={option.group && option.key !== "vehicles" ? "child" : undefined}
                className="pulse-space-option"
                onPointerMove={() => setActiveIndex(index)}
                onClick={() => choose(option)}
              >
                <span className="pulse-space-option-label">{option.label}</span>
                <span className="pulse-space-option-count pulse-tabular">{option.count}</span>
                {option.key === currentKey && <CheckIcon size={14} weight="bold" aria-hidden="true" />}
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="pulse-btn pulse-btn-sm pulse-btn-surface pulse-space-manage"
            onClick={() => {
              close(false);
              onManage();
            }}
          >
            Manage vehicles
          </button>
        </div>
      )}
    </div>
  );
}

function renewalLine(summary: VehicleSummary) {
  if (!summary.next) return summary.activeCount ? "No upcoming renewal date" : "No active bills";
  const type = summary.next.renewalType ? VEHICLE_RENEWAL_SHORT_LABELS[summary.next.renewalType] : "Next bill";
  return `${type} · ${billDate(summary.next.date)}`;
}

function AnnualLine({ summary }: { summary: VehicleSummary }) {
  if (!summary.annual.length) return null;
  return (
    <span className="pulse-tabular">
      {summary.annual
        .map((t) => `${billMoney(t.amountInMinorUnits, t.currency)}${t.estimated ? " est." : ""}`)
        .join(" + ")}{" "}
      a year
    </span>
  );
}

/** The Vehicles space with no vehicle chosen: one card per vehicle. */
export function VehiclesView({
  vehicles,
  loading,
  error,
  onRetry,
  bills,
  today,
  onOpen,
  onAdd,
  onRestore,
}: {
  vehicles: readonly Vehicle[] | null;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  bills: readonly Bill[];
  today: string;
  onOpen: (vehicle: Vehicle) => void;
  onAdd: (trigger: HTMLButtonElement) => void;
  onRestore: (vehicle: Vehicle) => void;
}) {
  const active = (vehicles ?? []).filter((v) => v.archivedAt === null);
  const archived = (vehicles ?? []).filter((v) => v.archivedAt !== null);

  if (error) {
    return (
      <div className="pulse-card pulse-vehicle-empty" role="alert">
        <p className="pulse-page-sub">Couldn’t load your vehicles.</p>
        <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={onRetry}>
          Try again
        </button>
      </div>
    );
  }
  if (loading) {
    return (
      <p role="status" className="pulse-loading-card">
        Loading vehicles…
      </p>
    );
  }

  return (
    <section className="pulse-vehicles" aria-label="Vehicles">
      <div className="pulse-vehicles-head">
        <h2>Vehicles</h2>
        <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-accent" onClick={(e) => onAdd(e.currentTarget)}>
          <PlusIcon size={14} weight="bold" aria-hidden="true" />
          Add vehicle
        </button>
      </div>
      {active.length === 0 ? (
        <div className="pulse-card pulse-vehicle-empty">
          <CarProfileIcon size={28} aria-hidden="true" />
          <p className="pulse-page-sub">
            Add a vehicle to keep its tax, insurance and inspection dates together.
          </p>
          <button type="button" className="pulse-btn pulse-btn-accent" onClick={(e) => onAdd(e.currentTarget)}>
            Add your first vehicle
          </button>
        </div>
      ) : (
        <ul className="pulse-vehicle-grid">
          {active.map((vehicle) => {
            const summary = vehicleSummary(bills, vehicle.id, today);
            return (
              <li key={vehicle.id}>
                <button type="button" className="pulse-vehicle-card" onClick={() => onOpen(vehicle)}>
                  <span className="pulse-vehicle-card-name">{vehicle.name}</span>
                  {(vehicle.registration || vehicle.makeModel) && (
                    <span className="pulse-vehicle-card-meta">
                      {[vehicle.registration, vehicle.makeModel].filter(Boolean).join(" · ")}
                    </span>
                  )}
                  <span className="pulse-vehicle-card-next">{renewalLine(summary)}</span>
                  <span className="pulse-vehicle-card-foot">
                    {summary.overdueCount > 0 && (
                      <span className="pulse-badge pulse-badge-overdue">{summary.overdueCount} overdue</span>
                    )}
                    <AnnualLine summary={summary} />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {archived.length > 0 && (
        <details className="pulse-vehicle-archived">
          <summary>Archived ({archived.length})</summary>
          <ul>
            {archived.map((vehicle) => (
              <li key={vehicle.id}>
                <span>{vehicle.name}</span>
                <span className="pulse-vehicle-archived-actions">
                  <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={() => onOpen(vehicle)}>
                    View bills
                  </button>
                  <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={() => onRestore(vehicle)}>
                    Restore
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/** The top of one vehicle's page: details, summary and its actions. */
export function VehicleHeader({
  vehicle,
  bills,
  today,
  busy,
  onBack,
  onEdit,
  onArchive,
  onDelete,
  onRestore,
  onAddBill,
}: {
  vehicle: Vehicle;
  bills: readonly Bill[];
  today: string;
  busy: boolean;
  onBack: () => void;
  onEdit: (trigger: HTMLButtonElement) => void;
  onArchive: (trigger: HTMLButtonElement) => void;
  onDelete: () => void;
  onRestore: () => void;
  onAddBill: (trigger: HTMLButtonElement) => void;
}) {
  const summary = vehicleSummary(bills, vehicle.id, today);
  const archived = vehicle.archivedAt !== null;
  return (
    <section className="pulse-card pulse-vehicle-header" aria-labelledby="vehicle-heading">
      <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={onBack}>
        <ArrowLeftIcon size={14} aria-hidden="true" />
        All vehicles
      </button>
      <div className="pulse-vehicle-header-main">
        <div>
          <h2 id="vehicle-heading" className="pulse-detail-heading">
            {vehicle.name}
            {archived && <span className="pulse-badge pulse-badge-soft">Archived</span>}
          </h2>
          {(vehicle.registration || vehicle.makeModel) && (
            <p className="pulse-detail-lead">
              {[vehicle.registration, vehicle.makeModel].filter(Boolean).join(" · ")}
            </p>
          )}
        </div>
        <div className="pulse-vehicle-header-actions">
          {!archived && (
            <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-accent" disabled={busy} onClick={(e) => onAddBill(e.currentTarget)}>
              <PlusIcon size={14} weight="bold" aria-hidden="true" />
              Add bill
            </button>
          )}
          <button
            type="button"
            className="pulse-btn pulse-btn-sm pulse-btn-surface"
            disabled={busy}
            onClick={(e) => onEdit(e.currentTarget)}
          >
            <PencilSimpleIcon size={14} aria-hidden="true" />
            Edit
          </button>
          {archived ? (
            <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" disabled={busy} onClick={onRestore}>
              Restore
            </button>
          ) : summary.billCount === 0 ? (
            <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-danger-outline" disabled={busy} onClick={onDelete}>
              Delete vehicle
            </button>
          ) : (
            <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" disabled={busy} onClick={(e) => onArchive(e.currentTarget)}>
              Archive
            </button>
          )}
        </div>
      </div>
      <dl className="pulse-vehicle-facts">
        <div>
          <dt>Next renewal</dt>
          <dd>{renewalLine(summary)}</dd>
        </div>
        <div>
          <dt>Overdue</dt>
          <dd className="pulse-tabular">{summary.overdueCount}</dd>
        </div>
        <div>
          <dt>Yearly estimate</dt>
          <dd>{summary.annual.length ? <AnnualLine summary={summary} /> : "None yet"}</dd>
        </div>
      </dl>
      <p className="pulse-field-hint">
        The yearly estimate counts active repeating bills only. Payments already made are in each bill’s history.
      </p>
    </section>
  );
}

function useModal(onClose: () => void, trigger: HTMLElement | null) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const modal = dialog.current;
    if (modal && !modal.open) modal.showModal();
  }, []);
  const closeProps = {
    ref: dialog,
    onClose: () => {
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
      onClose();
    },
    onClick: (event: { target: EventTarget; currentTarget: EventTarget }) => {
      if (event.target === event.currentTarget) dialog.current?.close();
    },
  };
  return { dialog, closeProps };
}

/** Adds or edits a vehicle. Only the name is required. */
export function VehicleEditorDialog({
  vehicle,
  trigger,
  onClose,
  onSaved,
}: {
  vehicle: Vehicle | null;
  trigger: HTMLElement | null;
  onClose: () => void;
  onSaved: (vehicle: Vehicle, created: boolean) => void;
}) {
  const { dialog, closeProps } = useModal(onClose, trigger);
  const [name, setName] = useState(vehicle?.name ?? "");
  const [registration, setRegistration] = useState(vehicle?.registration ?? "");
  const [makeModel, setMakeModel] = useState(vehicle?.makeModel ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    if (!name.trim()) {
      setError("Enter a name for this vehicle.");
      return;
    }
    setSaving(true);
    setError("");
    const input = { name: name.trim(), registration: registration.trim() || null, makeModel: makeModel.trim() || null };
    try {
      const saved = vehicle ? await vehiclesApi.update(vehicle, input) : await vehiclesApi.create(input);
      storeVehicle(saved);
      onSaved(saved, !vehicle);
      dialog.current?.close();
    } catch (e) {
      if (e instanceof ApiError && e.code === "vehicle_name_taken") setError("You already have a vehicle with this name.");
      else if (e instanceof ApiError && (e.status === 412 || e.status === 404))
        setError("This vehicle changed on another device. Close this and open it again to see the latest details.");
      else if (e instanceof ApiError && e.status === 400) setError("Check the vehicle details and try again.");
      else setError("Couldn’t save. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <dialog className="pulse-dialog pulse-dialog-narrow" aria-labelledby="vehicle-editor-title" {...closeProps}>
      <form className="pulse-dialog-sheet" onSubmit={submit}>
        <div className="pulse-dialog-bar">
          <h2 id="vehicle-editor-title" className="pulse-dialog-title">
            {vehicle ? "Edit vehicle" : "Add vehicle"}
          </h2>
          <button type="button" className="pulse-btn-icon" aria-label="Close" onClick={() => dialog.current?.close()}>
            <XIcon size={17} aria-hidden="true" />
          </button>
        </div>
        <label className="pulse-field">
          <span>Name</span>
          <input
            className="pulse-input"
            name="vehicleName"
            autoFocus
            required
            maxLength={VEHICLE_NAME_MAX}
            placeholder="e.g. Family car"
            autoComplete="off"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="pulse-field">
          <span>Registration (optional)</span>
          <input className="pulse-input" name="vehicleRegistration" maxLength={VEHICLE_REGISTRATION_MAX} autoComplete="off" value={registration} onChange={(e) => setRegistration(e.target.value)} />
        </label>
        <label className="pulse-field">
          <span>Make and model (optional)</span>
          <input className="pulse-input" name="vehicleMakeModel" maxLength={VEHICLE_MAKE_MODEL_MAX} autoComplete="off" value={makeModel} onChange={(e) => setMakeModel(e.target.value)} />
        </label>
        {error && (
          <p role="alert" className="pulse-banner pulse-banner-alert">
            {error}
          </p>
        )}
        <div className="pulse-form-actions">
          <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button type="submit" className="pulse-btn pulse-btn-accent" disabled={saving}>
            <ActionLabel idle={vehicle ? "Save changes" : "Add vehicle"} busy="Saving…" isBusy={saving} />
          </button>
        </div>
      </form>
    </dialog>
  );
}

/**
 * Archiving a vehicle never deletes a bill or a payment. The user must choose what happens to
 * its active bills before confirming.
 */
export function ArchiveVehicleDialog({
  vehicle,
  activeBills,
  trigger,
  onClose,
  onArchived,
  onBillsChanged,
}: {
  vehicle: Vehicle;
  activeBills: readonly Pick<Bill, "id" | "name">[];
  trigger: HTMLElement | null;
  onClose: () => void;
  onArchived: (vehicle: Vehicle, cancelled: boolean) => void;
  onBillsChanged: () => void;
}) {
  const { dialog, closeProps } = useModal(onClose, trigger);
  const [choice, setChoice] = useState<"keep" | "cancel" | "">(activeBills.length ? "" : "keep");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const count = activeBills.length;

  async function confirm() {
    if (!choice || saving) return;
    setSaving(true);
    setError("");
    try {
      const archived = await vehiclesApi.archive(vehicle, choice, activeBills.map((b) => b.id));
      storeVehicle(archived);
      onArchived(archived, choice === "cancel");
      dialog.current?.close();
    } catch (e) {
      if (e instanceof ApiError && e.code === "active_bills_changed") {
        setError("This vehicle’s bills changed. The list is updated; check it and confirm again.");
        onBillsChanged();
      } else if (e instanceof ApiError && (e.status === 412 || e.status === 404)) {
        setError("This vehicle changed on another device. Close this and try again.");
      } else {
        setError("Couldn’t archive. Check your connection and try again.");
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <dialog className="pulse-dialog pulse-dialog-narrow" aria-labelledby="archive-vehicle-title" aria-describedby="archive-vehicle-desc" {...closeProps}>
      <div className="pulse-dialog-sheet">
        <div className="pulse-dialog-bar">
          <h2 id="archive-vehicle-title" className="pulse-dialog-title">
            Archive {vehicle.name}?
          </h2>
          <button type="button" className="pulse-btn-icon" aria-label="Close" onClick={() => dialog.current?.close()}>
            <XIcon size={17} aria-hidden="true" />
          </button>
        </div>
        <p id="archive-vehicle-desc" className="pulse-detail-lead">
          The vehicle leaves your Vehicles list. No bill or payment history is deleted, and you can restore it later.
          {count > 0 && ` It has ${count} active ${count === 1 ? "bill" : "bills"}. Choose what happens to ${count === 1 ? "it" : "them"}:`}
        </p>
        {count > 0 && (
          <>
            <ul className="pulse-archive-bills">
              {activeBills.map((b) => (
                <li key={b.id}>{b.name}</li>
              ))}
            </ul>
            <fieldset className="pulse-fieldset">
              <legend>Active bills</legend>
              <label className="pulse-check-label">
                <input type="radio" name="activeBills" value="keep" checked={choice === "keep"} onChange={() => setChoice("keep")} />
                <span>Keep them active. They stay on your schedule and keep sending reminders.</span>
              </label>
              <label className="pulse-check-label">
                <input type="radio" name="activeBills" value="cancel" checked={choice === "cancel"} onChange={() => setChoice("cancel")} />
                <span>Stop tracking them. They are marked Cancelled, leave your schedule and stop reminders. Their payment history stays.</span>
              </label>
            </fieldset>
          </>
        )}
        {error && (
          <p role="alert" className="pulse-banner pulse-banner-alert">
            {error}
          </p>
        )}
        <div className="pulse-form-actions">
          <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button type="button" className="pulse-btn pulse-btn-accent" disabled={!choice || saving} onClick={() => void confirm()}>
            <ActionLabel idle="Archive vehicle" busy="Archiving…" isBusy={saving} />
          </button>
        </div>
      </div>
    </dialog>
  );
}
