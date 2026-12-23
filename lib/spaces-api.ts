// Client calls for /api/v1/spaces. Space names stay out of URLs and logs.
import { api, ApiError } from "./tracker-api";
import type { BillSpace } from "./spaces";

function isSpace(value: unknown): value is BillSpace {
  const s = value as Partial<BillSpace> | null;
  return !!s && typeof s.id === "string" && typeof s.name === "string" && typeof s.version === "number";
}

async function one(response: Response): Promise<BillSpace> {
  const data = (await response.json()) as unknown;
  if (!isSpace(data)) throw new Error("Invalid space");
  return data;
}

export const spacesApi = {
  async list(): Promise<BillSpace[]> {
    let response: Response;
    try {
      response = await api("/spaces");
    } catch (e) {
      // The API is released on its own. Until it knows spaces, there are none to show.
      if (e instanceof ApiError && e.status === 404) return [];
      throw e;
    }
    const data = (await response.json()) as unknown;
    if (!Array.isArray(data) || !data.every(isSpace)) throw new Error("Invalid spaces");
    return data;
  },
  async create(name: string): Promise<BillSpace> {
    return one(await api("/spaces", "POST", { name }));
  },
  async rename(space: BillSpace, name: string): Promise<BillSpace> {
    return one(await api(`/spaces/${space.id}`, "PATCH", { name }, space.version));
  },
  async archive(space: BillSpace): Promise<void> {
    await api(`/spaces/${space.id}/archive`, "POST", {}, space.version);
  },
};
