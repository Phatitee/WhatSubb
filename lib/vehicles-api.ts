// Client calls for /api/v1/vehicles. Vehicle names and plates stay out of URLs and logs.
import { api } from "./tracker-api";
import type { Vehicle } from "./vehicles";

export const VEHICLES_CHANGED_EVENT = "whatsubb:vehicles-changed";

export function announceVehiclesChanged() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(VEHICLES_CHANGED_EVENT));
}

function isVehicle(value: unknown): value is Vehicle {
  const v = value as Partial<Vehicle> | null;
  return (
    !!v &&
    typeof v.id === "string" &&
    typeof v.name === "string" &&
    (v.registration === null || typeof v.registration === "string") &&
    (v.makeModel === null || typeof v.makeModel === "string") &&
    (v.archivedAt === null || typeof v.archivedAt === "string") &&
    typeof v.version === "number"
  );
}

async function one(response: Response): Promise<Vehicle> {
  const data = (await response.json()) as unknown;
  if (!isVehicle(data)) throw new Error("Invalid vehicle");
  return data;
}

export type VehicleInput = { name: string; registration?: string | null; makeModel?: string | null };

export const vehiclesApi = {
  async list(): Promise<Vehicle[]> {
    const data = (await (await api("/vehicles?include=archived")).json()) as unknown;
    if (!Array.isArray(data) || !data.every(isVehicle)) throw new Error("Invalid vehicles");
    return data;
  },
  async create(input: VehicleInput): Promise<Vehicle> {
    return one(await api("/vehicles", "POST", input));
  },
  async update(vehicle: Vehicle, input: VehicleInput): Promise<Vehicle> {
    return one(await api(`/vehicles/${vehicle.id}`, "PATCH", input, vehicle.version));
  },
  async archive(vehicle: Vehicle, activeBills: "keep" | "cancel", billIds: string[]): Promise<Vehicle> {
    return one(await api(`/vehicles/${vehicle.id}/archive`, "POST", { activeBills, billIds }, vehicle.version));
  },
  async restore(vehicle: Vehicle): Promise<Vehicle> {
    return one(await api(`/vehicles/${vehicle.id}/restore`, "POST", {}, vehicle.version));
  },
  async remove(vehicle: Vehicle): Promise<void> {
    await api(`/vehicles/${vehicle.id}`, "DELETE", undefined, vehicle.version);
  },
};
