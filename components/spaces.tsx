"use client";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  ArrowLeftIcon,
  CarProfileIcon,
  FolderSimpleIcon,
  HouseIcon,
  ListBulletsIcon,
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
  type Vehicle,
  type VehicleSummary,
} from "../lib/vehicles";
import { SPACE_NAME_MAX, billsInSpace, cleanSpaceName, type BillSpace, type Space } from "../lib/spaces";
import { spacesApi } from "../lib/spaces-api";
import { vehiclesApi } from "../lib/vehicles-api";
import { billDate, billMoney } from "./bill-dashboard";
import { SpaceNameEditor, spaceNameProblem, spaceSaveError } from "./bill-type-picker";
import { ActionLabel } from "./loading-ui";
import { OptionPicker } from "./option-picker";
import { forgetSpace, storeSpace } from "./use-spaces";
import { storeVehicle } from "./use-vehicles";

// Spaces group bills inside Bills (C-10, C-25). They never add a top-level tab.

export function spaceKey(space: Space) {
  if (space.kind === "vehicles") return space.vehicleId ? `vehicle:${space.vehicleId}` : "vehicles";
  return space.kind === "custom" ? space.spaceId : space.kind;
}

/** The filter over the bill list. One vehicle is reached through Vehicles, not listed here. */
export function SpacePicker({
  space,
  spaces,
  loadError,
  onRetry,
  bills,
  onChange,
  onManage,
}: {
  space: Space;
  spaces: readonly BillSpace[] | null;
  loadError: boolean;
  onRetry: () => void;
  bills: readonly Pick<Bill, "vehicleId" | "space">[];
  onChange: (space: Space) => void;
  onManage: (trigger: HTMLButtonElement | null) => void;
}) {
  const choices: { space: Space; label: string; icon: ReactNode }[] = [
    { space: { kind: "all" }, label: "All Bills", icon: <ListBulletsIcon size={16} aria-hidden="true" /> },
    { space: { kind: "vehicles" }, label: "Vehicles", icon: <CarProfileIcon size={16} aria-hidden="true" /> },
    { space: { kind: "home" }, label: "Home", icon: <HouseIcon size={16} aria-hidden="true" /> },
    ...(spaces ?? []).map((s) => ({
      space: { kind: "custom" as const, spaceId: s.id },
      label: s.name,
      icon: <FolderSimpleIcon size={16} aria-hidden="true" />,
    })),
  ];
  // While one vehicle is open the filter still reads Vehicles; the page names the vehicle.
  const selectedKey = space.kind === "vehicles" ? "vehicles" : spaceKey(space);
  const selected = choices.find((c) => spaceKey(c.space) === selectedKey);
  return (
    <OptionPicker
      name="Show bills"
      listName="Bill groups"
      searchLabel="Find a group"
      options={choices.map((c) => ({
        key: spaceKey(c.space),
        label: c.label,
        icon: c.icon,
        count: billsInSpace(bills, c.space).length,
      }))}
      selectedKey={selectedKey}
      selectedLabel={selected?.label ?? "Space"}
      selectedIcon={selected?.icon}
      onChoose={(key) => {
        const next = choices.find((c) => spaceKey(c.space) === key);
        if (next) onChange(next.space);
      }}
      action={{ label: "Manage spaces", icon: <PencilSimpleIcon size={14} aria-hidden="true" />, onAction: onManage }}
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
  );
}

/** Creates, renames and archives the user's own spaces. Home and Vehicles are fixed. */
export function ManageSpacesDialog({
  spaces,
  loading,
  loadError,
  onRetry,
  bills,
  trigger,
  onClose,
  onArchived,
}: {
  spaces: readonly BillSpace[] | null;
  loading: boolean;
  loadError: boolean;
  onRetry: () => void;
  bills: readonly Pick<Bill, "vehicleId" | "space">[];
  trigger: HTMLElement | null;
  onClose: () => void;
  onArchived: (space: BillSpace, billCount: number) => void;
}) {
  const { dialog, closeProps } = useModal(onClose, trigger);
  const [mode, setMode] = useState<{ kind: "create" } | { kind: "rename" | "archive"; id: string } | null>(null);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const inFlight = useRef(false);
  const own = spaces ?? [];

  function start(next: typeof mode, initialName = "") {
    setMode(next);
    setName(initialName);
    setError("");
    setAnnouncement("");
  }

  function back(focusId?: string) {
    setMode(null);
    setError("");
    requestAnimationFrame(() =>
      dialog.current?.querySelector<HTMLElement>(focusId ? `[data-space="${focusId}"] button` : "[data-create]")?.focus(),
    );
  }

  async function run(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(spaceSaveError(e));
      // A space changed elsewhere: show what is true now, so the next try can work.
      if (e instanceof ApiError && (e.status === 412 || e.status === 404)) onRetry();
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  function rename(event: FormEvent, space: BillSpace) {
    event.preventDefault();
    const problem = spaceNameProblem(name, own.filter((s) => s.id !== space.id));
    if (problem) {
      setError(problem);
      return;
    }
    void run(async () => {
      const saved = await spacesApi.rename(space, cleanSpaceName(name)!);
      storeSpace(saved);
      setAnnouncement(`Renamed to ${saved.name}.`);
      back(saved.id);
    });
  }

  function archive(space: BillSpace, count: number) {
    void run(async () => {
      await spacesApi.archive(space);
      forgetSpace(space.id);
      setAnnouncement(`${space.name} archived.`);
      back();
      onArchived(space, count);
    });
  }

  return (
    <dialog className="pulse-dialog pulse-dialog-narrow" aria-labelledby="manage-spaces-title" {...closeProps}>
      <div className="pulse-dialog-sheet">
        <div className="pulse-dialog-bar">
          <h2 id="manage-spaces-title" className="pulse-dialog-title">
            Manage spaces
          </h2>
          <button type="button" className="pulse-btn-icon" aria-label="Close" onClick={() => dialog.current?.close()}>
            <XIcon size={17} aria-hidden="true" />
          </button>
        </div>
        <p className="pulse-detail-lead">
          Group bills your way. A bill can be in one space, and every bill stays in All Bills.
        </p>
        {loading && <p role="status">Loading your spaces…</p>}
        {loadError && (
          <p role="alert">
            Couldn’t load your spaces.{" "}
            <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={onRetry}>
              Try again
            </button>
          </p>
        )}
        <ul className="pulse-manage-spaces" aria-label="Spaces">
          {["Vehicles", "Home"].map((label) => (
            <li key={label}>
              <div className="pulse-manage-space-row">
                <span className="pulse-manage-space-name">{label}</span>
                <span className="pulse-field-hint">Built in</span>
              </div>
            </li>
          ))}
          {own.map((space) => {
            const count = billsInSpace(bills, { kind: "custom", spaceId: space.id }).length;
            const editing = mode && mode.kind !== "create" && mode.id === space.id ? mode.kind : null;
            return (
              <li key={space.id} data-space={space.id}>
                {editing !== "rename" && (
                  <div className="pulse-manage-space-row">
                    <span className="pulse-manage-space-name">{space.name}</span>
                    {!editing && (
                      <div className="pulse-manage-space-actions">
                        <button
                          type="button"
                          className="pulse-btn pulse-btn-sm pulse-btn-surface"
                          aria-label={`Rename ${space.name}`}
                          disabled={saving}
                          onClick={() => start({ kind: "rename", id: space.id }, space.name)}
                        >
                          Rename
                        </button>
                        <button
                          type="button"
                          className="pulse-btn pulse-btn-sm pulse-btn-surface"
                          aria-label={`Archive ${space.name}`}
                          disabled={saving}
                          onClick={() => start({ kind: "archive", id: space.id })}
                        >
                          Archive
                        </button>
                      </div>
                    )}
                  </div>
                )}
                {editing === "rename" && (
                  <form noValidate onSubmit={(event) => rename(event, space)}>
                    <label className="pulse-field">
                      <span>Space name</span>
                      <input
                        className="pulse-input"
                        name="spaceName"
                        autoFocus
                        maxLength={SPACE_NAME_MAX}
                        autoComplete="off"
                        value={name}
                        aria-invalid={error ? true : undefined}
                        onChange={(event) => setName(event.target.value)}
                      />
                    </label>
                    {error && (
                      <p className="pulse-field-hint pulse-field-error" role="alert">
                        {error}
                      </p>
                    )}
                    <div className="pulse-form-actions">
                      <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={() => back(space.id)}>
                        Cancel
                      </button>
                      <button type="submit" className="pulse-btn pulse-btn-sm pulse-btn-accent" disabled={saving}>
                        <ActionLabel idle="Save name" busy="Saving…" isBusy={saving} />
                      </button>
                    </div>
                  </form>
                )}
                {editing === "archive" && (
                  <div role="group" aria-label={`Archive ${space.name}?`}>
                    <p className="pulse-field-hint">
                      {count === 0
                        ? "It has no bills. "
                        : `Its ${count === 1 ? "bill becomes a General bill" : `${count} bills become General bills`}. Due dates, reminders and payment history stay the same. `}
                      You can’t bring the space back, but you can create a new one with the same name.
                    </p>
                    {error && (
                      <p className="pulse-field-hint pulse-field-error" role="alert">
                        {error}
                      </p>
                    )}
                    <div className="pulse-form-actions">
                      <button
                        type="button"
                        autoFocus
                        className="pulse-btn pulse-btn-sm pulse-btn-surface"
                        onClick={() => back(space.id)}
                      >
                        Keep space
                      </button>
                      <button
                        type="button"
                        className="pulse-btn pulse-btn-sm pulse-btn-danger-outline"
                        disabled={saving}
                        onClick={() => archive(space, count)}
                      >
                        <ActionLabel idle="Archive space" busy="Archiving…" isBusy={saving} />
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {mode?.kind === "create" ? (
          <SpaceNameEditor
            spaces={own}
            onCancel={() => back()}
            onCreated={(space, existed) => {
              setAnnouncement(existed ? `${space.name} already exists.` : `${space.name} created.`);
              back();
            }}
          />
        ) : (
          <button
            type="button"
            data-create
            className="pulse-btn pulse-btn-surface"
            disabled={saving}
            onClick={() => start({ kind: "create" })}
          >
            <PlusIcon size={14} weight="bold" aria-hidden="true" />
            Create space
          </button>
        )}
        <span className="pulse-sr-only" role="status" aria-live="polite">
          {announcement}
        </span>
      </div>
    </dialog>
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
