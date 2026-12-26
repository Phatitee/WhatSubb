import type { Page, Route } from "@playwright/test";

/** Synthetic signed-in owner for overlay, scan, quick action and install guide specs. */
export const OWNER = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "ploy@example.test",
  name: "Ploy",
  emailVerified: true,
  timezone: "Asia/Bangkok",
  remindersEnabled: true,
};

export const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

type Bill = Record<string, unknown> & { id: string; name: string; version: number };

export function bill(index: number, name: string, amount: number, due: string): Bill {
  return {
    id: `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    name,
    amountInMinorUnits: amount,
    currency: "THB",
    cycle: "monthly",
    category: "subscription",
    logo: null,
    remindersEnabled: true,
    reminderOffsets: [3],
    nextBillingDate: due,
    nextBillingDateSource: "user-confirmed",
    trialEndDate: null,
    cycleInterval: null,
    installmentsTotal: null,
    installmentsPaid: null,
    variableRecentAmounts: null,
    customDates: null,
    status: "active",
    billingAccount: null,
    version: 1,
  };
}

/** A synthetic schedule long enough to scroll. */
export function longSchedule(): Bill[] {
  return Array.from({ length: 14 }, (_, i) =>
    bill(i + 1, `Service ${String.fromCharCode(65 + i)}`, 9900 + i * 1000, `2027-01-${String((i % 27) + 1).padStart(2, "0")}`),
  );
}

export type ScanOutcome = "ready" | "failed";

export type MockAppOptions = {
  signedIn?: boolean;
  bills?: Bill[];
  consent?: boolean | "error";
  scanOutcome?: ScanOutcome;
  /** Polls that report "reading" before the result arrives. */
  readingPolls?: number;
  gmail?: { available: boolean; connected: boolean };
  vehicles?: Record<string, unknown>[];
  spaces?: Record<string, unknown>[];
  /** Leave out to act as an API released before payment methods: it answers 404. */
  paymentMethods?: Record<string, unknown>[];
  /** Hold the vehicle list back until this resolves, to check late answers. */
  vehiclesReady?: Promise<void>;
  /** Fail the next N bill saves with 503, to check that a retry keeps the form. */
  failBillSaves?: number;
};

export function space(index: number, name: string) {
  return { id: `60000000-0000-4000-8000-${String(index).padStart(12, "0")}`, name, version: 1 };
}

export function paymentMethod(index: number, label: string, extra: Record<string, unknown> = {}) {
  return {
    id: `70000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    kind: "card",
    label,
    issuer: null,
    last4: null,
    color: "forest",
    version: 1,
    ...extra,
  };
}

export function vehicle(index: number, name: string, extra: Record<string, unknown> = {}) {
  return {
    id: `30000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    name,
    registration: null,
    makeModel: null,
    archivedAt: null,
    version: 1,
    ...extra,
  };
}

/**
 * Fulfils every /api/v1 call the signed-in app makes with synthetic data. Records each write so a
 * spec can check that opening the overlay creates nothing.
 */
export async function mockApp(page: Page, options: MockAppOptions = {}) {
  const state = {
    signedIn: options.signedIn ?? true,
    bills: options.bills ?? [],
    consent: options.consent ?? true,
    docs: [] as Record<string, unknown>[],
    candidate: null as Record<string, unknown> | null,
    readingPolls: options.readingPolls ?? 1,
    writes: [] as string[],
    syncs: [] as unknown[],
    connects: 0,
    vehicles: (options.vehicles ?? []) as Record<string, unknown>[],
    spaces: (options.spaces ?? []) as Record<string, unknown>[],
    failBillSaves: options.failBillSaves ?? 0,
    paymentMethods: options.paymentMethods,
  };
  page.on("request", (request) => {
    if (request.method() !== "GET" && request.url().includes("/api/v1/")) {
      state.writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });

  const json = (route: Route, body: unknown, status = 200) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/v1/, "");
    const method = request.method();

    if (path === "/me") return state.signedIn ? json(route, OWNER) : json(route, { error: "unauthorized" }, 401);
    if (path === "/auth/login" && method === "POST") {
      state.signedIn = true;
      return json(route, {});
    }
    if (!state.signedIn) return json(route, { error: "unauthorized" }, 401);
    if (path === "/subscriptions" && method === "GET") return json(route, state.bills);
    if (/^\/subscriptions\/[^/]+$/.test(path) && method === "PATCH") {
      if (state.failBillSaves > 0) {
        state.failBillSaves -= 1;
        return json(route, { error: "unavailable" }, 503);
      }
      const target = state.bills.find((b) => b.id === path.split("/")[2]);
      if (!target) return json(route, {}, 404);
      Object.assign(target, request.postDataJSON(), { version: target.version + 1 });
      return json(route, target);
    }
    if (path === "/payment-methods" && state.paymentMethods) {
      if (method === "GET") return json(route, state.paymentMethods);
      const created = paymentMethod(state.paymentMethods.length + 101, "", { ...request.postDataJSON() });
      state.paymentMethods.push(created);
      return json(route, created, 201);
    }
    if (/^\/payment-methods\/[^/]+$/.test(path) && state.paymentMethods) {
      const target = state.paymentMethods.find((m) => m.id === path.split("/")[2]);
      if (!target) return json(route, {}, 404);
      if (method === "PATCH") {
        Object.assign(target, request.postDataJSON(), { version: Number(target.version) + 1 });
        return json(route, target);
      }
      state.paymentMethods = state.paymentMethods.filter((m) => m !== target);
      const released = state.bills.filter((b) => b.paymentMethodId === target.id);
      for (const b of released) Object.assign(b, { paymentMethodId: null, version: b.version + 1 });
      return json(route, { id: target.id, releasedBills: released.length });
    }
    if (path === "/spaces" && method === "GET") return json(route, state.spaces);
    if (path === "/spaces" && method === "POST") {
      const created = space(state.spaces.length + 101, String((request.postDataJSON() as { name: string }).name));
      state.spaces.push(created);
      return json(route, created, 201);
    }
    if (/^\/spaces\/[^/]+$/.test(path) && method === "PATCH") {
      const target = state.spaces.find((s) => s.id === path.split("/")[2]);
      if (!target) return json(route, {}, 404);
      Object.assign(target, request.postDataJSON(), { version: Number(target.version) + 1 });
      return json(route, target);
    }
    if (/^\/spaces\/[^/]+\/archive$/.test(path)) {
      const id = path.split("/")[2];
      state.spaces = state.spaces.filter((s) => s.id !== id);
      const released = state.bills.filter((b) => b.space === id);
      for (const b of released) Object.assign(b, { space: null, version: b.version + 1 });
      return json(route, { id, releasedBills: released.length });
    }
    if (path === "/vehicles" && method === "GET") {
      await options.vehiclesReady;
      return json(route, state.vehicles);
    }
    if (path === "/vehicles" && method === "POST") {
      const body = request.postDataJSON() as Record<string, unknown>;
      const created = vehicle(state.vehicles.length + 1, String(body.name), {
        registration: body.registration ?? null,
        makeModel: body.makeModel ?? null,
      });
      state.vehicles.push(created);
      return json(route, created, 201);
    }
    if (/^\/vehicles\/[^/]+\/archive$/.test(path)) {
      const id = path.split("/")[2];
      const target = state.vehicles.find((v) => v.id === id);
      if (!target) return json(route, {}, 404);
      const body = request.postDataJSON() as { activeBills: string; billIds: string[] };
      if (body.activeBills === "cancel") {
        for (const b of state.bills) if (b.vehicleId === id) Object.assign(b, { status: "cancelled", version: b.version + 1 });
      }
      Object.assign(target, { archivedAt: "2027-01-10T03:00:00.000Z", version: Number(target.version) + 1 });
      return json(route, target);
    }
    if (path === "/subscriptions" && method === "POST") {
      if (state.failBillSaves > 0) {
        state.failBillSaves -= 1;
        return json(route, { error: "unavailable" }, 503);
      }
      const body = request.postDataJSON() as Record<string, unknown>;
      const created = { ...bill(state.bills.length + 100, String(body.name), Number(body.amountInMinorUnits), String(body.nextBillingDate ?? "")), ...body, version: 1 };
      state.bills.push(created as Bill);
      return json(route, created, 201);
    }
    if (path === "/review/summary") {
      const pending = state.candidate && state.candidate.state === "pending" ? 1 : 0;
      return json(route, {
        pendingCount: pending,
        unreadNotifications: 0,
        unconfirmedMonthlyEstimates: [],
        processing: { ocrRunning: 0, ocrFailed: 0, emailSyncRunning: 0, emailSyncFailed: 0 },
      });
    }
    if (path === "/review/candidates" && url.searchParams.get("state") === "pending") {
      return json(route, state.candidate && state.candidate.state === "pending" ? [state.candidate] : []);
    }
    if (/^\/review\/candidates\/[^/]+$/.test(path)) return json(route, state.candidate ?? {}, state.candidate ? 200 : 404);
    if (/^\/review\/candidates\/[^/]+\/confirm$/.test(path) && state.candidate) {
      state.candidate.state = "approved";
      const created = bill(200, String(state.candidate.serviceName), 15900, "2027-01-05");
      state.bills.push(created);
      return json(route, { candidate: state.candidate, alreadyResolved: false, subscriptionId: created.id });
    }
    if (path === "/notifications") return json(route, []);
    if (path === "/receipt-ocr/consent") {
      if (method === "POST") {
        state.consent = Boolean((request.postDataJSON() as { accepted: boolean }).accepted);
        return json(route, { ocrConsentAccepted: state.consent }, 201);
      }
      if (state.consent === "error") return json(route, {}, 503);
      return json(route, { ocrConsentAccepted: state.consent });
    }
    if (path === "/documents" && method === "GET") return json(route, state.docs);
    if (path === "/documents" && method === "POST") {
      const body = request.postDataJSON() as { filename: string };
      const doc = {
        id: "20000000-0000-4000-8000-000000000001",
        subscriptionId: null,
        subscriptionName: null,
        inboundDeliveryId: null,
        source: "upload",
        originalFilename: body.filename,
        mimeType: "image/png",
        sizeBytes: PNG_BYTES.length,
        sha256: "d".repeat(64),
        ocrStatus: "reading",
        ocrErrorCode: null,
        ocrErrorMessage: null,
        candidateId: null,
        candidateState: null,
        createdAt: "2026-12-19T06:00:00.000Z",
      };
      state.docs.unshift(doc);
      return json(route, doc, 201);
    }
    if (/^\/documents\/[^/]+$/.test(path) && method === "GET") {
      const doc = state.docs[0];
      if (!doc) return json(route, {}, 404);
      if (state.readingPolls > 0) {
        state.readingPolls -= 1;
        return json(route, doc);
      }
      if (options.scanOutcome === "failed") {
        Object.assign(doc, { ocrStatus: "failed", ocrErrorCode: "unreadable", ocrErrorMessage: "Could not read bill details." });
      } else if (doc.ocrStatus !== "ready") {
        state.candidate = {
          id: "40000000-0000-4000-8000-000000000001",
          kind: "new",
          state: "pending",
          serviceName: "MelodyPlus",
          initials: "ME",
          billingAccount: null,
          sources: { ocr: 1, gmail: 0 },
          evidenceCount: 1,
          periodCount: 1,
          amountInMinorUnits: 15900,
          previousAmountInMinorUnits: null,
          currency: "THB",
          cycle: "monthly",
          cycleInterval: null,
          cycleSource: "extracted",
          latestPaidOn: "2026-12-05",
          renewalDate: "2027-01-05",
          renewalDateSource: "extracted",
          trialEndDate: null,
          missingFields: [],
          bulkBlockers: [],
          match: null,
          decision: null,
          dismissReason: null,
          targetSubscriptionId: null,
          decidedAt: null,
          version: 1,
          createdAt: "2026-12-19T06:00:05.000Z",
          updatedAt: "2026-12-19T06:00:05.000Z",
          evidence: [],
        };
        Object.assign(doc, { ocrStatus: "ready", candidateId: state.candidate.id, candidateState: "pending" });
      }
      return json(route, doc);
    }
    if (path === "/email-accounts") {
      const gmail = options.gmail ?? { available: true, connected: false };
      return json(route, {
        gmailAvailable: gmail.available,
        accounts: gmail.connected
          ? [
              {
                id: "50000000-0000-4000-8000-000000000001",
                provider: "gmail",
                address: "ploy.bills@example.test",
                status: "connected",
                statusReason: null,
                syncedRangeDays: 90,
                lastSyncedAt: "2026-12-18T06:00:00.000Z",
                connectedAt: "2026-12-01T06:00:00.000Z",
                latestJob: state.syncs.length
                  ? {
                      id: "job-1",
                      mode: "extend",
                      rangeDays: 365,
                      state: "succeeded",
                      messagesScanned: 120,
                      candidatesCreated: 2,
                      paymentsMatched: 3,
                      errorCode: null,
                      errorMessage: null,
                      createdAt: "2026-12-19T06:00:00.000Z",
                      finishedAt: "2026-12-19T06:00:10.000Z",
                    }
                  : null,
              },
            ]
          : [],
      });
    }
    if (/^\/email-accounts\/[^/]+\/sync$/.test(path)) {
      state.syncs.push(request.postDataJSON());
      return json(route, { id: "job-1", state: "queued" }, 202);
    }
    if (path === "/email-accounts/gmail/connect") {
      state.connects += 1;
      return json(route, { authorizationUrl: "/app/account/?gmail=cancelled" });
    }
    if (path === "/ignore-rules") return json(route, []);
    if (path === "/receipt-address") return json(route, {}, 503);
    if (path === "/receipts/metrics") return json(route, { confirmedCount: 0, fixRate: null });
    return json(route, {}, 404);
  });
  return state;
}
