"use client";
import { vehiclesApi, VEHICLES_CHANGED_EVENT } from "../lib/vehicles-api";
import type { Vehicle } from "../lib/vehicles";
import { createAccountList, useAccountList } from "./use-account-list";

const source = createAccountList<Vehicle>(VEHICLES_CHANGED_EVENT, vehiclesApi.list);

/** Replaces one vehicle in the shared copy and tells every view. */
export const storeVehicle = (vehicle: Vehicle) => source.store(vehicle);
export const forgetVehicle = (id: string) => source.forget(id);

/** Asks again after the server refused a vehicle, so an archived one leaves every list. */
export function reloadVehicles() {
  void source.load(true).then(
    () => window.dispatchEvent(new Event(VEHICLES_CHANGED_EVENT)),
    () => {},
  );
}

export function useVehicles(enabled = true) {
  const { items, ...state } = useAccountList(source, VEHICLES_CHANGED_EVENT, enabled);
  return { vehicles: items, ...state };
}
