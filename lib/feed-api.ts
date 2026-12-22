// Client calls for /api/v1/feed. No bill, price or answer ever goes into a URL.
import { api } from "./tracker-api";
import type { FeedFilter, FeedTab } from "./feed";
import type {
  FeedItemDetail,
  FeedPage,
  FeedPreferenceOptions,
  FeedPreferences,
  ScenarioRequest,
  ScenarioResponse,
} from "./feed-view";

export type FeedSettingsResponse = { preferences: FeedPreferences; options: FeedPreferenceOptions };
export type FeedPreferencePatch = Partial<Omit<FeedPreferences, "answered" | "priorServices">> & {
  /** null clears one answer. */
  priorServices?: Record<string, boolean | null>;
};

const item = (id: string) => `/feed/items/${encodeURIComponent(id)}`;
const json = async <T>(response: Response) => (await response.json()) as T;

export const feedApi = {
  async page(query: { tab: FeedTab; filter: FeedFilter; cursor?: string | null; limit?: number }): Promise<FeedPage> {
    const params = new URLSearchParams({ tab: query.tab, filter: query.filter });
    if (query.cursor) params.set("cursor", query.cursor);
    if (query.limit) params.set("limit", String(query.limit));
    const page = await json<FeedPage>(await api(`/feed?${params}`));
    if (!page || !Array.isArray(page.items)) throw new Error("Invalid feed");
    return page;
  },
  detail: async (id: string) => json<FeedItemDetail>(await api(item(id))),
  setSaved: async (id: string, on: boolean) => { await api(`${item(id)}/saved`, on ? "PUT" : "DELETE"); },
  setHidden: async (id: string, on: boolean) => { await api(`${item(id)}/hidden`, on ? "PUT" : "DELETE"); },
  showHidden: async () => { await api("/feed/hidden", "DELETE"); },
  settings: async () => json<FeedSettingsResponse>(await api("/feed/preferences")),
  saveSettings: async (patch: FeedPreferencePatch) => json<FeedSettingsResponse>(await api("/feed/preferences", "PATCH", patch)),
  confirmPlan: async (subscriptionId: string, planName: string | null) => {
    await api(`/feed/plans/${subscriptionId}`, "PUT", { planName });
  },
  preview: async (request: ScenarioRequest) => json<ScenarioResponse>(await api("/feed/scenarios/preview", "POST", request)),
};
