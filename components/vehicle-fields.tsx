"use client";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ApiError } from "../lib/tracker-api";
import {
  VEHICLE_MAKE_MODEL_MAX,
  VEHICLE_NAME_MAX,
  VEHICLE_REGISTRATION_MAX,
  VEHICLE_RENEWAL_LABELS,
  NEW_BILL_RENEWAL_TYPES,
  type Vehicle,
  type VehicleRenewalType,
} from "../lib/vehicles";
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
      setError("Enter a name for this vehicle.");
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
      select(created, `${created.name} added and selected.`);
    } catch (e) {
      if (e instanceof ApiError && e.code === "vehicle_name_taken") {
        // A repeat of a save that already went through: use the vehicle that exists.
        const list = await vehiclesApi.list().catch(() => null);
        const existing = list?.find(
          (v) => v.archivedAt === null && v.name.toLowerCase() === name.toLowerCase(),
        );
        if (existing) {
          select(existing, `${existing.name} is already in your vehicles and is now selected.`);
          return;
        }
        setError("You already have a vehicle with this name.");
      } else if (e instanceof ApiError && e.status === 400) {
        setError("Check the vehicle details and try again.");
      } else {
        setError("Couldn’t add the vehicle. Check your connection and try again. Your bill details are kept.");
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
        <span id={`${ids}-vehicle-label`}>Vehicle</span>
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
          <option value="">{loading ? "Loading vehicles…" : "Choose a vehicle"}</option>
          {missingChoice && <option value={vehicleId}>{loading ? "Loading vehicle…" : "Selected vehicle"}</option>}
          {choices.map((v) => (
            <option key={v.id} value={v.id}>
              {v.archivedAt ? `${v.name} (archived)` : v.name}
            </option>
          ))}
          <option value={NEW_VEHICLE}>Add new vehicle…</option>
        </select>
      </label>

      {loadError && (
        <p className="pulse-field-hint pulse-form-span-2" id={`${ids}-load`} role="alert">
          Couldn’t load your vehicles.{" "}
          <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={onRetry}>
            Try again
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
            New vehicle
          </p>
          <label className="pulse-field">
            <span>Name</span>
            <input
              ref={nameRef}
              className="pulse-input"
              name="newVehicleName"
              placeholder="e.g. Family car"
              maxLength={VEHICLE_NAME_MAX}
              autoComplete="off"
              value={draft.name}
              aria-invalid={error && !draft.name.trim() ? true : undefined}
              onKeyDown={onDraftKey}
              onChange={(event) => setDraft((d) => ({ ...d, name: event.target.value }))}
            />
          </label>
          <label className="pulse-field">
            <span>Registration (optional)</span>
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
            <span>Make and model (optional)</span>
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
              Cancel
            </button>
            <button
              type="button"
              className="pulse-btn pulse-btn-sm pulse-btn-accent"
              disabled={saving}
              onClick={() => void saveVehicle()}
            >
              <ActionLabel idle="Save vehicle" busy="Saving vehicle…" isBusy={saving} />
            </button>
          </div>
        </div>
      )}
      <fieldset className="pulse-renewal-types pulse-form-span-2">
        <legend>Renewal type</legend>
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
            <span>{VEHICLE_RENEWAL_LABELS[type]}</span>
          </label>
        ))}
      </fieldset>

      <span className="pulse-sr-only" role="status" aria-live="polite">
        {announcement}
      </span>
    </>
  );
}
