import { readFile } from "node:fs/promises";
import type { Page, Route } from "@playwright/test";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import { maskPromptPayId, promptPayPayload, type PromptPayKind } from "../../lib/promptpay";
import { planShares, splitLike, type PlannedShare, type ShareStatus } from "../../lib/splits";
import type { PromptPayView, SplitCollection, SplitSettingsInput, SplitView } from "../../lib/splits-api";

/** Reads the QR in a PNG with a decoder that shares no code with the app. */
export function scanPng(bytes: Buffer): string | undefined {
  const png = PNG.sync.read(bytes);
  return jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data;
}

export const scanFile = async (path: string) => scanPng(await readFile(path));

type SplitBill = { id: string; name: string; amountInMinorUnits: number; currency: "THB" | "USD"; nextBillingDate?: unknown };

export type SplitMockOptions = {
  promptPay?: PromptPayView & { id?: string };
  collections?: SplitCollection[];
  settings?: SplitView["settings"];
  suggestions?: string[];
  canUpdateCurrent?: boolean;
  amountsNeedReview?: boolean;
  /** Error to return for the next write, once. */
  failNext?: { status: number; error: string };
};

export function collection(dueDate: string, friends: [name: string | null, status: ShareStatus][], extra: Partial<SplitCollection> = {}): SplitCollection {
  return {
    id: `70000000-0000-4000-8000-${dueDate.replace(/-/g, "").padStart(12, "0")}`,
    dueDate,
    currency: "THB",
    amountInMinorUnits: 41900,
    ownerAmountInMinorUnits: 10475,
    thbAmountInMinorUnits: null,
    thbOwnerAmountInMinorUnits: null,
    shares: friends.map(([name, status], i) => ({
      id: `80000000-0000-4000-8${i}00-${dueDate.replace(/-/g, "").padStart(12, "0")}`,
      memberId: `m${i}`, name, amountInMinorUnits: 10475, thbAmountInMinorUnits: null, status,
    })),
    ...extra,
  };
}

/** A stateful split API for one bill, with the same rules as the server. Call after mockApp. */
export async function mockSplit(page: Page, bill: SplitBill, options: SplitMockOptions = {}) {
  const state = {
    view: {
      version: options.settings ? 1 : null,
      active: Boolean(options.settings),
      settings: options.settings ?? null,
      collections: options.collections ?? [],
      next: null,
      amountToSplit: bill.amountInMinorUnits,
      canUpdateCurrent: options.canUpdateCurrent ?? false,
      amountsNeedReview: options.amountsNeedReview ?? false,
      suggestions: options.suggestions ?? [],
      promptPay: { available: options.promptPay?.available ?? true, profile: options.promptPay?.profile ?? null },
    } as SplitView,
    number: options.promptPay?.id ?? "",
    puts: [] as SplitSettingsInput[],
    promptPayBodies: [] as { kind: PromptPayKind; id?: string; displayName: string }[],
    failNext: options.failNext,
  };
  const json = (route: Route, body: unknown, status = 200) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  const findShare = (id: string) =>
    state.view.collections.flatMap((c) => c.shares.map((share) => ({ c, share }))).find(({ share }) => share.id === id);

  await page.route("**/api/v1/promptpay", async (route) => {
    const method = route.request().method();
    if (method === "DELETE") {
      state.view.promptPay = { ...state.view.promptPay, profile: null };
      return route.fulfill({ status: 204 });
    }
    if (method === "PUT") {
      const body = route.request().postDataJSON() as (typeof state.promptPayBodies)[number];
      state.promptPayBodies.push(body);
      if (body.id) state.number = body.id.replace(/\D/g, "");
      state.view.promptPay = {
        available: true,
        profile: { kind: body.kind, masked: maskPromptPayId(body.kind, state.number.slice(-4)), displayName: body.displayName },
      };
    }
    return json(route, state.view.promptPay);
  });

  await page.route(`**/api/v1/subscriptions/${bill.id}/split**`, async (route) => {
    const request = route.request();
    const [, action = ""] = new URL(request.url()).pathname.split("/split");
    if (request.method() !== "GET" && state.failNext) {
      const { status, error } = state.failNext;
      state.failNext = undefined;
      return json(route, { error }, status);
    }
    const qr = action.match(/^\/shares\/([^/]+)\/qr$/);
    if (qr) {
      const found = findShare(qr[1])!;
      const satang = found.share.thbAmountInMinorUnits ?? found.share.amountInMinorUnits;
      const { profile } = state.view.promptPay;
      if (!profile) return json(route, { error: "promptpay_missing" }, 409);
      return json(route, {
        payload: promptPayPayload({ kind: profile.kind, id: state.number }, satang),
        amountInMinorUnits: satang, service: bill.name, cycle: "monthly", dueDate: found.c.dueDate, displayName: profile.displayName,
        everyoneSame: new Set(found.c.shares.map((s) => s.amountInMinorUnits)).size === 1,
      });
    }
    const status = action.match(/^\/shares\/([^/]+)\/status$/);
    if (status) findShare(status[1])!.share.status = (request.postDataJSON() as { status: ShareStatus }).status;
    if (action.endsWith("/thb")) {
      const total = (request.postDataJSON() as { amountInMinorUnits: number }).amountInMinorUnits;
      const [current] = state.view.collections;
      const baht = splitLike(total, current.ownerAmountInMinorUnits, current.shares.map((s) => s.amountInMinorUnits))!;
      Object.assign(current, { thbAmountInMinorUnits: total, thbOwnerAmountInMinorUnits: baht.owner });
      current.shares.forEach((share, i) => (share.thbAmountInMinorUnits = baht.friends[i]));
    }
    if (action.endsWith("/update")) state.view.canUpdateCurrent = false;
    if (action === "/stop") Object.assign(state.view, { active: false, version: state.view.version! + 1 });
    if (action === "" && request.method() === "PUT") {
      const input = request.postDataJSON() as SplitSettingsInput;
      state.puts.push(input);
      const members = input.members.map((member, i) => ({ ...member, id: member.id ?? `m${i}` }));
      const plan = planShares({ total: bill.amountInMinorUnits, mode: input.mode, ownerAmount: input.ownerAmountInMinorUnits, members, existing: [] });
      if (!plan.ok) return json(route, { error: "split_amounts_mismatch" }, 409);
      Object.assign(state.view, { version: (state.view.version ?? 0) + 1, active: true, settings: { ...input, members }, amountsNeedReview: false });
      if (!state.view.collections.length) {
        state.view.collections = [collection("2027-01-15", members.map((m) => [m.name, "unpaid"]), {
          currency: bill.currency, amountInMinorUnits: bill.amountInMinorUnits, ownerAmountInMinorUnits: plan.owner,
        })];
        plan.shares.forEach((share: PlannedShare, i) => (state.view.collections[0].shares[i].amountInMinorUnits = share.amountInMinorUnits));
      }
    }
    return json(route, state.view);
  });
  return state;
}
