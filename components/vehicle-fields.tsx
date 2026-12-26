"use client";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ApiError } from "../lib/tracker-api";
import {
  VEHICLE_MAKE_MODEL_MAX,
  VEHICLE_NAME_MAX,
  VEHICLE_REGISTRATION_MAX,
  NEW_BILL_RENEWAL_TYPES,
  type Vehicle,
  type VehicleRenewalType,
} from "../lib/vehicles";
import { billsCatalog } from "../lib/i18n/messages/bills";
import { useCatalog, useMessages } from "../lib/i18n/react";
import { vehiclesApi } from "../lib/vehicles-api";
import { storeVehicle } from "./use-vehicles";
import { ActionLabel } from "./loading-ui";

const NEW_VEHICLE = "__new";

/**
 * C-10: the vehicle and renewal type of a vehicle bill. It stays mounted while another bill
 * type is chosen, so a half-entered new vehicle is still there when the user comes back, but
 * it shows nothing and reports nothing then.
 */
export function VehicleFields({
  vehicles,
  loading,
  loadError,
  onRetry,
  active,
  vehicleId,
  onVehicle,
  onVehicleGone,
  renewalType,
  onRenewalType,
  currentVehicleId,
  currentRenewalType,
  onAddingChange,
}: {
  vehicles: readonly Vehicle[] | null;
  loading: boolean;
  loadError: boolean;
  onRetry: () => void;
  /** The bill type is Vehicle. */
  active: boolean;
  vehicleId: string;
  onVehicle: (vehicle: Vehicle | null) => void;
  /** The chosen vehicle left the list. Kept apart from onVehicle so the reason stays on screen. */
  onVehicleGone: () => void;
  renewalType: VehicleRenewalType | "";
  onRenewalType: (value: VehicleRenewalType) => void;
  /** The vehicle the bill already points at, kept selectable even if archived. */
  currentVehicleId?: string;
  /** The saved type, offered even when new bills no longer do. */
  currentRenewalType?: VehicleRenewalType;
  /** A new vehicle is being entered, so the bill has no saved vehicle to point at yet. */
  onAddingChange: (adding: boolean) => void;
}) {
  const common = useMessages();
  const billsT = useCatalog(billsCatalog);
  const t = billsT.vehicles;
  const pageT = billsT.page;
  const ids = useId();
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ name: "", registration: "", makeModel: "" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  const vehicleSelectRef = useRef<HTMLSelectElement>(null);
  const savingRef = useRef(false);
  const activeRef = useRef(active);
  activeRef.current = active;

  const choices = (vehicles ?? []).filter((v) => v.archivedAt === null || v.id === currentVehicleId);
  const noVehicles = !loading && !loadError && choices.length === 0;
  // The chosen vehicle stays selected while the list loads or when it cannot be loaded.
  const missingChoice = Boolean(vehicleId) && !choices.some((v) => v.id === vehicleId);
  const types =
    currentRenewalType && !NEW_BILL_RENEWAL_TYPES.includes(currentRenewalType)
      ? [...NEW_BILL_RENEWAL_TYPES, currentRenewalType]
      : NEW_BILL_RENEWAL_TYPES;

  // A vehicle that leaves the list (archived elsewhere) cannot be saved, so it is unchosen.
  const listedChoice = useRef("");
  useEffect(() => {
    if (!missingChoice) listedChoice.current = vehicleId;
    else if (listedChoice.current === vehicleId) onVehicleGone();
  }, [missingChoice, vehicleId, onVehicleGone]);

  useEffect(() => {
    if (adding && active) nameRef.current?.focus();
    // Focus moves when the user asks for a new vehicle, or arrives with none to choose.
  }, [adding, active]);

  useEffect(() => onAddingChange(adding), [adding, onAddingChange]);

  // With no vehicle yet, choosing Vehicle goes straight to adding one.
  useEffect(() => {
    if (active && noVehicles) setAdding(true);
  }, [active, noVehicles]);

  function closeAdd() {
    setAdding(false);
    setError("");
    setDraft({ name: "", registration: "", makeModel: "" });
    requestAnimationFrame(() => vehicleSelectRef.current?.focus());
  }

  async function saveVehicle() {
    if (savingRef.current) return;
    const name = draft.name.trim();
    if (!name) {
      setError(t.enterVehicleName);
      nameRef.current?.focus();
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError("");
    // A late answer must not choose a vehicle for a bill that is no longer a vehicle bill.
    const select = (vehicle: Vehicle, message: string) => {
      storeVehicle(vehicle);
      setAdding(false);
      setDraft({ name: "", registration: "", makeModel: "" });
      if (!activeRef.current) return;
      onVehicle(vehicle);
      setAnnouncement(message);
      requestAnimationFrame(() => vehicleSelectRef.current?.focus());
    };
    try {
      const created = await vehiclesApi.create({
        name,
        registration: draft.registration.trim() || null,
        makeModel: draft.makeModel.trim() || null,
      });
      select(created, t.vehicleAddedSelected(created.name));
    } catch (e) {
      if (e instanceof ApiError && e.code === "vehicle_name_taken") {
        // A repeat of a save that already went through: use the vehicle that exists.
        const list = await vehiclesApi.list().catch(() => null);
        const existing = list?.find(
          (v) => v.archivedAt === null && v.name.toLowerCase() === name.toLowerCase(),
        );
        if (existing) {
          select(existing, t.vehicleExistsSelected(existing.name));
          return;
        }
        setError(t.duplicateVehicleName);
      } else if (e instanceof ApiError && e.status === 400) {
        setError(t.checkVehicleDetails);
      } else {
        setError(t.addVehicleFailed);
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  function onDraftKey(event: KeyboardEvent<HTMLInputElement>) {
    // Enter saves the vehicle, not the whole bill.
    if (event.key === "Enter") {
      event.preventDefault();
      void saveVehicle();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeAdd();
    }
  }

  if (!active) return null;

  return (
    <>
      <label className="pulse-field pulse-form-span-2">
        <span id={`${ids}-vehicle-label`}>{t.vehicleLabel}</span>
        <select
          ref={vehicleSelectRef}
          className="pulse-select"
          name="vehicleId"
          data-initial-focus
          aria-labelledby={`${ids}-vehicle-label`}
          required
          disabled={loading && !missingChoice}
          value={adding ? NEW_VEHICLE : vehicleId}
          aria-describedby={loadError ? `${ids}-load` : undefined}
          onChange={(event) => {
            const value = event.target.value;
            if (value === NEW_VEHICLE) {
              setAdding(true);
              return;
            }
            setAdding(false);
            onVehicle(choices.find((v) => v.id === value) ?? null);
          }}
        >
          <option value="">{loading ? t.loading : t.chooseVehicle}</option>
          {missingChoice && <option value={vehicleId}>{loading ? t.loadingVehicle : t.selectedVehicle}</option>}
          {choices.map((v) => (
            <option key={v.id} value={v.id}>
              {v.archivedAt ? pageT.archivedSuffix(v.name) : v.name}
            </option>
          ))}
          <option value={NEW_VEHICLE}>{t.addNewVehicleOption}</option>
        </select>
      </label>

      {loadError && (
        <p className="pulse-field-hint pulse-form-span-2" id={`${ids}-load`} role="alert">
          {t.loadError}{" "}
          <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={onRetry}>
            {common.actions.retry}
          </button>
        </p>
      )}

      {adding && (
        <div
          className="pulse-fieldset pulse-form-span-2 pulse-inline-vehicle"
          role="group"
          aria-labelledby={`${ids}-legend`}
        >
          <p className="pulse-inline-vehicle-title" id={`${ids}-legend`}>
            {t.newVehicleTitle}
          </p>
          <label className="pulse-field">
            <span>{t.nameLabel}</span>
            <input
              ref={nameRef}
              className="pulse-input"
              name="newVehicleName"
              placeholder={t.namePlaceholder}
              maxLength={VEHICLE_NAME_MAX}
              autoComplete="off"
              value={draft.name}
              aria-invalid={error && !draft.name.trim() ? true : undefined}
              onKeyDown={onDraftKey}
              onChange={(event) => setDraft((d) => ({ ...d, name: event.target.value }))}
            />
          </label>
          <label className="pulse-field">
            <span>{t.registrationLabel}</span>
            <input
              className="pulse-input"
              name="newVehicleRegistration"
              maxLength={VEHICLE_REGISTRATION_MAX}
              autoComplete="off"
              value={draft.registration}
              onKeyDown={onDraftKey}
              onChange={(event) => setDraft((d) => ({ ...d, registration: event.target.value }))}
            />
          </label>
          <label className="pulse-field">
            <span>{t.makeModelLabel}</span>
            <input
              className="pulse-input"
              name="newVehicleMakeModel"
              maxLength={VEHICLE_MAKE_MODEL_MAX}
              autoComplete="off"
              value={draft.makeModel}
              onKeyDown={onDraftKey}
              onChange={(event) => setDraft((d) => ({ ...d, makeModel: event.target.value }))}
            />
          </label>
          {error && (
            <p className="pulse-field-hint pulse-field-error" role="alert">
              {error}
            </p>
          )}
          <div className="pulse-inline-vehicle-actions">
            <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={closeAdd}>
              {common.actions.cancel}
            </button>
            <button
              type="button"
              className="pulse-btn pulse-btn-sm pulse-btn-accent"
              disabled={saving}
              onClick={() => void saveVehicle()}
            >
              <ActionLabel idle={t.saveVehicle} busy={t.savingVehicle} isBusy={saving} />
            </button>
          </div>
        </div>
      )}
      <fieldset className="pulse-renewal-types pulse-form-span-2">
        <legend>{t.renewalTypeLegend}</legend>
        {types.map((type) => (
          <label key={type} className="pulse-renewal-chip">
            <input
              type="radio"
              name="vehicleRenewalType"
              value={type}
              required
              checked={renewalType === type}
              onChange={() => onRenewalType(type)}
            />
            <span>{t.renewalLabels[type]}</span>
          </label>
        ))}
      </fieldset>

      <span className="pulse-sr-only" role="status" aria-live="polite">
        {announcement}
      </span>
    </>
  );
}
