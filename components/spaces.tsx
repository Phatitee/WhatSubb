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
  vehicleSummary,
  type Vehicle,
  type VehicleSummary,
} from "../lib/vehicles";
import { SPACE_NAME_MAX, billsInSpace, cleanSpaceName, type BillSpace, type Space } from "../lib/spaces";
import { billsCatalog } from "../lib/i18n/messages/bills";
import { useCatalog, useLocale, useMessages } from "../lib/i18n/react";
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
  const common = useMessages();
  const t = useCatalog(billsCatalog).spaces;
  const choices: { space: Space; label: string; icon: ReactNode }[] = [
    { space: { kind: "all" }, label: t.allBills, icon: <ListBulletsIcon size={16} aria-hidden="true" /> },
    { space: { kind: "vehicles" }, label: t.vehicles, icon: <CarProfileIcon size={16} aria-hidden="true" /> },
    { space: { kind: "home" }, label: t.home, icon: <HouseIcon size={16} aria-hidden="true" /> },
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
      name={t.pickerName}
      listName={t.pickerListName}
      searchLabel={t.pickerSearchLabel}
      options={choices.map((c) => ({
        key: spaceKey(c.space),
        label: c.label,
        icon: c.icon,
        count: billsInSpace(bills, c.space).length,
      }))}
      selectedKey={selectedKey}
      selectedLabel={selected?.label ?? t.spaceFallback}
      selectedIcon={selected?.icon}
      onChoose={(key) => {
        const next = choices.find((c) => spaceKey(c.space) === key);
        if (next) onChange(next.space);
      }}
      action={{ label: t.manageSpaces, icon: <PencilSimpleIcon size={14} aria-hidden="true" />, onAction: onManage }}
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
  const { locale } = useLocale();
  const common = useMessages();
  const t = useCatalog(billsCatalog).spaces;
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
      setError(spaceSaveError(e, locale));
      // A space changed elsewhere: show what is true now, so the next try can work.
      if (e instanceof ApiError && (e.status === 412 || e.status === 404)) onRetry();
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  function rename(event: FormEvent, space: BillSpace) {
    event.preventDefault();
    const problem = spaceNameProblem(name, own.filter((s) => s.id !== space.id), locale);
    if (problem) {
      setError(problem);
      return;
    }
    void run(async () => {
      const saved = await spacesApi.rename(space, cleanSpaceName(name)!);
      storeSpace(saved);
      setAnnouncement(t.renamedTo(saved.name));
      back(saved.id);
    });
  }

  function archive(space: BillSpace, count: number) {
    void run(async () => {
      await spacesApi.archive(space);
      forgetSpace(space.id);
      setAnnouncement(t.archivedNotice(space.name));
      back();
      onArchived(space, count);
    });
  }

  return (
    <dialog className="pulse-dialog pulse-dialog-narrow" aria-labelledby="manage-spaces-title" {...closeProps}>
      <div className="pulse-dialog-sheet">
        <div className="pulse-dialog-bar">
          <h2 id="manage-spaces-title" className="pulse-dialog-title">
            {t.manageTitle}
          </h2>
          <button type="button" className="pulse-btn-icon" aria-label={common.actions.close} onClick={() => dialog.current?.close()}>
            <XIcon size={17} aria-hidden="true" />
          </button>
        </div>
        <p className="pulse-detail-lead">{t.manageLead}</p>
        {loading && <p role="status">{t.loadingSpaces}</p>}
        {loadError && (
          <p role="alert">
            {t.loadError}{" "}
            <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={onRetry}>
              {common.actions.retry}
            </button>
          </p>
        )}
        <ul className="pulse-manage-spaces" aria-label={t.spacesListAria}>
          {[t.vehicles, t.home].map((label) => (
            <li key={label}>
              <div className="pulse-manage-space-row">
                <span className="pulse-manage-space-name">{label}</span>
                <span className="pulse-field-hint">{t.builtIn}</span>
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
                          aria-label={t.renameAria(space.name)}
                          disabled={saving}
                          onClick={() => start({ kind: "rename", id: space.id }, space.name)}
                        >
                          {t.rename}
                        </button>
                        <button
                          type="button"
                          className="pulse-btn pulse-btn-sm pulse-btn-surface"
                          aria-label={t.archiveAria(space.name)}
                          disabled={saving}
                          onClick={() => start({ kind: "archive", id: space.id })}
                        >
                          {common.actions.archive}
                        </button>
                      </div>
                    )}
                  </div>
                )}
                {editing === "rename" && (
                  <form noValidate onSubmit={(event) => rename(event, space)}>
                    <label className="pulse-field">
                      <span>{t.spaceNameLabel}</span>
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
                        {common.actions.cancel}
                      </button>
                      <button type="submit" className="pulse-btn pulse-btn-sm pulse-btn-accent" disabled={saving}>
                        <ActionLabel idle={t.saveName} busy={common.actions.saving} isBusy={saving} />
                      </button>
                    </div>
                  </form>
                )}
                {editing === "archive" && (
                  <div role="group" aria-label={t.archiveGroupAria(space.name)}>
                    <p className="pulse-field-hint">
                      {count === 0 ? t.archiveNoBills : t.archiveBillsNotice(count)}
                      {t.archiveCannotUndo}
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
                        {t.keepSpace}
                      </button>
                      <button
                        type="button"
                        className="pulse-btn pulse-btn-sm pulse-btn-danger-outline"
                        disabled={saving}
                        onClick={() => archive(space, count)}
                      >
                        <ActionLabel idle={t.archiveSpace} busy={t.archiving} isBusy={saving} />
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
              setAnnouncement(existed ? t.alreadyExists(space.name) : t.createdNotice(space.name));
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
            {t.createSpace}
          </button>
        )}
        <span className="pulse-sr-only" role="status" aria-live="polite">
          {announcement}
        </span>
      </div>
    </dialog>
  );
}

function useVehicleSummaryFormat() {
  const { locale } = useLocale();
  const v = useCatalog(billsCatalog).vehicles;
  const renewalLine = (summary: VehicleSummary) => {
    if (!summary.next) return summary.activeCount ? v.noUpcomingRenewal : v.noActiveBills;
    const type = summary.next.renewalType ? v.renewalShortLabels[summary.next.renewalType] : v.nextBill;
    return `${type} · ${billDate(summary.next.date, locale)}`;
  };
  return { locale, v, renewalLine };
}

function AnnualLine({ summary }: { summary: VehicleSummary }) {
  const { locale } = useLocale();
  const v = useCatalog(billsCatalog).vehicles;
  if (!summary.annual.length) return null;
  return (
    <span className="pulse-tabular">
      {summary.annual
        .map((t) => `${billMoney(t.amountInMinorUnits, t.currency, locale)}${t.estimated ? v.estShort : ""}`)
        .join(" + ")}{" "}
      {v.perYear}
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
  const common = useMessages();
  const { v, renewalLine } = useVehicleSummaryFormat();
  const active = (vehicles ?? []).filter((item) => item.archivedAt === null);
  const archived = (vehicles ?? []).filter((item) => item.archivedAt !== null);

  if (error) {
    return (
      <div className="pulse-card pulse-vehicle-empty" role="alert">
        <p className="pulse-page-sub">{v.loadError}</p>
        <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={onRetry}>
          {common.actions.retry}
        </button>
      </div>
    );
  }
  if (loading) {
    return (
      <p role="status" className="pulse-loading-card">
        {v.loading}
      </p>
    );
  }

  return (
    <section className="pulse-vehicles" aria-label={v.title}>
      <div className="pulse-vehicles-head">
        <h2>{v.title}</h2>
        <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-accent" onClick={(e) => onAdd(e.currentTarget)}>
          <PlusIcon size={14} weight="bold" aria-hidden="true" />
          {v.addVehicle}
        </button>
      </div>
      {active.length === 0 ? (
        <div className="pulse-card pulse-vehicle-empty">
          <CarProfileIcon size={28} aria-hidden="true" />
          <p className="pulse-page-sub">{v.emptyBody}</p>
          <button type="button" className="pulse-btn pulse-btn-accent" onClick={(e) => onAdd(e.currentTarget)}>
            {v.addFirstVehicle}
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
                      <span className="pulse-badge pulse-badge-overdue">{v.overdueBadge(summary.overdueCount)}</span>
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
          <summary>{v.archivedSummary(archived.length)}</summary>
          <ul>
            {archived.map((vehicle) => (
              <li key={vehicle.id}>
                <span>{vehicle.name}</span>
                <span className="pulse-vehicle-archived-actions">
                  <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={() => onOpen(vehicle)}>
                    {v.viewBills}
                  </button>
                  <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={() => onRestore(vehicle)}>
                    {common.actions.restore}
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
  const common = useMessages();
  const { v, renewalLine } = useVehicleSummaryFormat();
  const summary = vehicleSummary(bills, vehicle.id, today);
  const archived = vehicle.archivedAt !== null;
  return (
    <section className="pulse-card pulse-vehicle-header" aria-labelledby="vehicle-heading">
      <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={onBack}>
        <ArrowLeftIcon size={14} aria-hidden="true" />
        {v.allVehicles}
      </button>
      <div className="pulse-vehicle-header-main">
        <div>
          <h2 id="vehicle-heading" className="pulse-detail-heading">
            {vehicle.name}
            {archived && <span className="pulse-badge pulse-badge-soft">{v.archivedBadge}</span>}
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
              {common.nav.addBill}
            </button>
          )}
          <button
            type="button"
            className="pulse-btn pulse-btn-sm pulse-btn-surface"
            disabled={busy}
            onClick={(e) => onEdit(e.currentTarget)}
          >
            <PencilSimpleIcon size={14} aria-hidden="true" />
            {common.actions.edit}
          </button>
          {archived ? (
            <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" disabled={busy} onClick={onRestore}>
              {common.actions.restore}
            </button>
          ) : summary.billCount === 0 ? (
            <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-danger-outline" disabled={busy} onClick={onDelete}>
              {v.deleteVehicle}
            </button>
          ) : (
            <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" disabled={busy} onClick={(e) => onArchive(e.currentTarget)}>
              {common.actions.archive}
            </button>
          )}
        </div>
      </div>
      <dl className="pulse-vehicle-facts">
        <div>
          <dt>{v.nextRenewal}</dt>
          <dd>{renewalLine(summary)}</dd>
        </div>
        <div>
          <dt>{v.overdue}</dt>
          <dd className="pulse-tabular">{summary.overdueCount}</dd>
        </div>
        <div>
          <dt>{v.yearlyEstimate}</dt>
          <dd>{summary.annual.length ? <AnnualLine summary={summary} /> : v.noneYet}</dd>
        </div>
      </dl>
      <p className="pulse-field-hint">{v.yearlyHint}</p>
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
  const common = useMessages();
  const billsT = useCatalog(billsCatalog);
  const v = billsT.vehicles;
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
      setError(v.enterVehicleName);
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
      if (e instanceof ApiError && e.code === "vehicle_name_taken") setError(v.duplicateVehicleName);
      else if (e instanceof ApiError && (e.status === 412 || e.status === 404))
        setError(v.vehicleChangedElsewhere);
      else if (e instanceof ApiError && e.status === 400) setError(v.checkVehicleDetails);
      else setError(billsT.mutations.saveFailed);
    } finally {
      setSaving(false);
    }
  }

  return (
    <dialog className="pulse-dialog pulse-dialog-narrow" aria-labelledby="vehicle-editor-title" {...closeProps}>
      <form className="pulse-dialog-sheet" onSubmit={submit}>
        <div className="pulse-dialog-bar">
          <h2 id="vehicle-editor-title" className="pulse-dialog-title">
            {vehicle ? v.editVehicle : v.addVehicle}
          </h2>
          <button type="button" className="pulse-btn-icon" aria-label={common.actions.close} onClick={() => dialog.current?.close()}>
            <XIcon size={17} aria-hidden="true" />
          </button>
        </div>
        <label className="pulse-field">
          <span>{v.nameLabel}</span>
          <input
            className="pulse-input"
            name="vehicleName"
            autoFocus
            required
            maxLength={VEHICLE_NAME_MAX}
            placeholder={v.namePlaceholder}
            autoComplete="off"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="pulse-field">
          <span>{v.registrationLabel}</span>
          <input className="pulse-input" name="vehicleRegistration" maxLength={VEHICLE_REGISTRATION_MAX} autoComplete="off" value={registration} onChange={(e) => setRegistration(e.target.value)} />
        </label>
        <label className="pulse-field">
          <span>{v.makeModelLabel}</span>
          <input className="pulse-input" name="vehicleMakeModel" maxLength={VEHICLE_MAKE_MODEL_MAX} autoComplete="off" value={makeModel} onChange={(e) => setMakeModel(e.target.value)} />
        </label>
        {error && (
          <p role="alert" className="pulse-banner pulse-banner-alert">
            {error}
          </p>
        )}
        <div className="pulse-form-actions">
          <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => dialog.current?.close()}>
            {common.actions.cancel}
          </button>
          <button type="submit" className="pulse-btn pulse-btn-accent" disabled={saving}>
            <ActionLabel idle={vehicle ? v.saveChanges : v.addVehicle} busy={common.actions.saving} isBusy={saving} />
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
  const common = useMessages();
  const billsT = useCatalog(billsCatalog);
  const v = billsT.vehicles;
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
        setError(v.activeBillsChanged);
        onBillsChanged();
      } else if (e instanceof ApiError && (e.status === 412 || e.status === 404)) {
        setError(v.archiveChangedElsewhere);
      } else {
        setError(v.archiveFailed);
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
            {v.archiveTitle(vehicle.name)}
          </h2>
          <button type="button" className="pulse-btn-icon" aria-label={common.actions.close} onClick={() => dialog.current?.close()}>
            <XIcon size={17} aria-hidden="true" />
          </button>
        </div>
        <p id="archive-vehicle-desc" className="pulse-detail-lead">
          {v.archiveDescBase}
          {count > 0 && v.archiveDescActive(count)}
        </p>
        {count > 0 && (
          <>
            <ul className="pulse-archive-bills">
              {activeBills.map((b) => (
                <li key={b.id}>{b.name}</li>
              ))}
            </ul>
            <fieldset className="pulse-fieldset">
              <legend>{v.activeBillsLegend}</legend>
              <label className="pulse-check-label">
                <input type="radio" name="activeBills" value="keep" checked={choice === "keep"} onChange={() => setChoice("keep")} />
                <span>{v.keepActiveChoice}</span>
              </label>
              <label className="pulse-check-label">
                <input type="radio" name="activeBills" value="cancel" checked={choice === "cancel"} onChange={() => setChoice("cancel")} />
                <span>{v.cancelActiveChoice}</span>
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
            {common.actions.cancel}
          </button>
          <button type="button" className="pulse-btn pulse-btn-accent" disabled={!choice || saving} onClick={() => void confirm()}>
            <ActionLabel idle={v.archiveVehicle} busy={billsT.spaces.archiving} isBusy={saving} />
          </button>
        </div>
      </div>
    </dialog>
  );
}
