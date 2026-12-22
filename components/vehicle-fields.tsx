"use client";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ApiError } from "../lib/tracker-api";
import {
  VEHICLE_MAKE_MODEL_MAX,
  VEHICLE_NAME_MAX,
  VEHICLE_REGISTRATION_MAX,
  VEHICLE_RENEWAL_LABELS,
  VEHICLE_RENEWAL_TYPES,
  type Vehicle,
  type VehicleRenewalType,
} from "../lib/vehicles";
import { vehiclesApi } from "../lib/vehicles-api";
import { storeVehicle } from "./use-vehicles";
import { ActionLabel } from "./loading-ui";

export type RelatedTo = "none" | "vehicle";

const NEW_VEHICLE = "__new";

/**
 * C-10: the optional "Related to" part of the bill form. Hidden detail stays hidden until
 * the user picks Vehicle, so an ordinary bill has no extra step.
 */
export function VehicleFields({
  vehicles,
  loading,
  loadError,
  onRetry,
  relatedTo,
  onRelatedTo,
  vehicleId,
  onVehicle,
  renewalType,
  onRenewalType,
  currentVehicleId,
}: {
  vehicles: readonly Vehicle[] | null;
  loading: boolean;
  loadError: boolean;
  onRetry: () => void;
  relatedTo: RelatedTo;
  onRelatedTo: (value: RelatedTo) => void;
  vehicleId: string;
  onVehicle: (vehicle: Vehicle | null) => void;
  renewalType: VehicleRenewalType | "";
  onRenewalType: (value: VehicleRenewalType | "") => void;
  /** The vehicle the bill already points at, kept selectable even if archived. */
  currentVehicleId?: string;
}) {
  const ids = useId();
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ name: "", registration: "", makeModel: "" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  const vehicleSelectRef = useRef<HTMLSelectElement>(null);

  const choices = (vehicles ?? []).filter((v) => v.archivedAt === null || v.id === currentVehicleId);
  const noVehicles = !loading && !loadError && choices.length === 0;

  useEffect(() => {
    if (adding) nameRef.current?.focus();
  }, [adding]);

  // With no vehicle yet, choosing Vehicle goes straight to adding one.
  useEffect(() => {
    if (relatedTo === "vehicle" && noVehicles) setAdding(true);
  }, [relatedTo, noVehicles]);

  function closeAdd() {
    setAdding(false);
    setError("");
    setDraft({ name: "", registration: "", makeModel: "" });
    requestAnimationFrame(() => vehicleSelectRef.current?.focus());
  }

  async function saveVehicle() {
    if (saving) return;
    const name = draft.name.trim();
    if (!name) {
      setError("Enter a name for this vehicle.");
      nameRef.current?.focus();
      return;
    }
    setSaving(true);
    setError("");
    try {
      const created = await vehiclesApi.create({
        name,
        registration: draft.registration.trim() || null,
        makeModel: draft.makeModel.trim() || null,
      });
      storeVehicle(created);
      onVehicle(created);
      setAnnouncement(`${created.name} added and selected.`);
      setAdding(false);
      setDraft({ name: "", registration: "", makeModel: "" });
      requestAnimationFrame(() => vehicleSelectRef.current?.focus());
    } catch (e) {
      if (e instanceof ApiError && e.code === "vehicle_name_taken") {
        // A repeat of a save that already went through: use the vehicle that exists.
        const list = await vehiclesApi.list().catch(() => null);
        const existing = list?.find(
          (v) => v.archivedAt === null && v.name.toLowerCase() === name.toLowerCase(),
        );
        if (existing) {
          storeVehicle(existing);
          onVehicle(existing);
          setAnnouncement(`${existing.name} is already in your vehicles and is now selected.`);
          setAdding(false);
          setDraft({ name: "", registration: "", makeModel: "" });
          return;
        }
        setError("You already have a vehicle with this name.");
      } else if (e instanceof ApiError && e.status === 400) {
        setError("Check the vehicle details and try again.");
      } else {
        setError("Couldn’t add the vehicle. Check your connection and try again. Your bill details are kept.");
      }
    } finally {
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

  return (
    <>
      <label className="pulse-field">
        <span id={`${ids}-related-label`}>Related to</span>
        <select
          className="pulse-select"
          name="relatedTo"
          aria-labelledby={`${ids}-related-label`}
          value={relatedTo}
          onChange={(event) => onRelatedTo(event.target.value as RelatedTo)}
        >
          <option value="none">None</option>
          <option value="vehicle">Vehicle</option>
        </select>
      </label>

      {relatedTo === "vehicle" && (
        <>
          <label className="pulse-field">
            <span id={`${ids}-vehicle-label`}>Vehicle</span>
            <select
              ref={vehicleSelectRef}
              className="pulse-select"
              name="vehicleId"
              aria-labelledby={`${ids}-vehicle-label`}
              required
              disabled={loading}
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
              {choices.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.archivedAt ? `${v.name} (archived)` : v.name}
                </option>
              ))}
              <option value={NEW_VEHICLE}>Add new vehicle…</option>
            </select>
          </label>

          <label className="pulse-field">
            <span id={`${ids}-type-label`}>Renewal type</span>
            <select
              className="pulse-select"
              name="vehicleRenewalType"
              aria-labelledby={`${ids}-type-label`}
              required
              value={renewalType}
              onChange={(event) => onRenewalType(event.target.value as VehicleRenewalType | "")}
            >
              <option value="">Choose a type</option>
              {VEHICLE_RENEWAL_TYPES.map((type) => (
                <option key={type} value={type}>
                  {VEHICLE_RENEWAL_LABELS[type]}
                </option>
              ))}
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
                {!noVehicles && (
                  <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={closeAdd}>
                    Cancel
                  </button>
                )}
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
          <span className="pulse-sr-only" role="status" aria-live="polite">
            {announcement}
          </span>
        </>
      )}
    </>
  );
}
