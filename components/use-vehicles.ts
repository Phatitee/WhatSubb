"use client";
import { useCallback, useEffect, useState } from "react";
import { ApiError } from "../lib/tracker-api";
import { vehiclesApi, VEHICLES_CHANGED_EVENT, announceVehiclesChanged } from "../lib/vehicles-api";
import type { Vehicle } from "../lib/vehicles";
import { getVerifiedAccount } from "../lib/session-cache";

// One shared copy of the account's vehicles, so the bill form, the Bills page and the
// Schedule labels agree without each loading on its own.
let cache: Vehicle[] | null = null;
let cacheAccount: string | null = null;
let inflight: Promise<Vehicle[]> | null = null;

function currentAccount() {
  return getVerifiedAccount()?.id ?? null;
}

function load(force = false): Promise<Vehicle[]> {
  // Never show one account's vehicles to another account in the same tab.
  if (cacheAccount !== currentAccount()) {
    cache = null;
    cacheAccount = currentAccount();
  }
  if (!force && cache) return Promise.resolve(cache);
  if (!inflight) {
    inflight = vehiclesApi
      .list()
      .then((list) => {
        cache = list;
        return list;
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

/** Replaces one vehicle in the shared copy and tells every view. */
export function storeVehicle(vehicle: Vehicle) {
  const list = cache ?? [];
  cache = list.some((v) => v.id === vehicle.id)
    ? list.map((v) => (v.id === vehicle.id ? vehicle : v))
    : [...list, vehicle];
  announceVehiclesChanged();
}

export function forgetVehicle(id: string) {
  cache = (cache ?? []).filter((v) => v.id !== id);
  announceVehiclesChanged();
}

/** Drops the shared copy, as signing out does. */
export function clearVehicleCache() {
  cache = null;
}

export function useVehicles(enabled = true) {
  const [vehicles, setVehicles] = useState<Vehicle[] | null>(() =>
    cacheAccount === currentAccount() ? cache : null,
  );
  const [error, setError] = useState(false);

  const refresh = useCallback(async (force = true) => {
    try {
      setError(false);
      setVehicles(await load(force));
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return;
      setError(true);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void refresh(false);
    const onChange = () => setVehicles(cache ? [...cache] : null);
    window.addEventListener(VEHICLES_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(VEHICLES_CHANGED_EVENT, onChange);
  }, [enabled, refresh]);

  return { vehicles, loading: vehicles === null && !error, error, refresh };
}
