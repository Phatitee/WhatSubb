"use client";
import { useVehicles } from "./use-vehicles";

/**
 * A short vehicle label beside a bill, so the same renewal on two cars can be told apart.
 * Rendered only for bills linked to a vehicle, so ordinary bills load nothing extra.
 */
export function VehicleLabel({ vehicleId, prefix = " · " }: { vehicleId: string; prefix?: string }) {
  const { vehicles } = useVehicles();
  const vehicle = vehicles?.find((v) => v.id === vehicleId);
  if (!vehicle) return null;
  return (
    <span className="pulse-bill-vehicle">
      {prefix}
      {vehicle.archivedAt ? `${vehicle.name} (archived)` : vehicle.name}
    </span>
  );
}

/** The vehicle name for a screen-reader label, or "" while unknown. */
export function useVehicleName(vehicleId: string | undefined) {
  const { vehicles } = useVehicles(Boolean(vehicleId));
  if (!vehicleId) return "";
  return vehicles?.find((v) => v.id === vehicleId)?.name ?? "";
}
