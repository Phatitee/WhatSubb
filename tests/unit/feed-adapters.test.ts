import { describe, expect, it, vi } from "vitest";
import { FeedModelError, OpenRouterFeedExtractor } from "../../apps/api/src/feed/adapters";

const input = { serviceName: "Streambox", market: "TH", sourceKind: "official" as const, url: "https://streambox.example/plans", content: "Standard 499 baht per month" };
const extractor = (fetchImpl: typeof fetch) => new OpenRouterFeedExtractor("synthetic-key", "synthetic-model", fetchImpl);
const failure = async (response: () => Response) => {
  const error = await extractor(async () => response()).extract(input).then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(FeedModelError);
  return error as FeedModelError;
};

describe("Feed model request", () => {
  // No zero-data-retention endpoint of the default model accepts temperature, so with
  // require_parameters the router has nowhere to send a request that carries it.
  it("asks only for what a private endpoint supports, and keeps the privacy routing", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ choices: [{ message: { content: '{"items":[]}' } }] }));
    await extractor(fetchImpl).extract(input);
    const body = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body));
    expect(body).not.toHaveProperty("temperature");
    expect(body.provider).toEqual({ data_collection: "deny", zdr: true, require_parameters: true });
    expect(body.response_format).toMatchObject({ type: "json_schema", json_schema: { strict: true } });
  });

  it("keeps the status, code and a known message of a refusal, and no other provider text", async () => {
    const error = await failure(() => Response.json(
      { error: { code: 404, message: "No endpoints found that can handle the requested parameters. synthetic-key", metadata: { error_type: "not_found", raw: input.content } } },
      { status: 404 },
    ));
    expect(error.safe).toEqual({ reason: "http_error", status: 404, code: 404, errorType: "not_found", detail: "No endpoints found" });
    expect(error.permanent).toBe(true);
    expect(JSON.stringify(error.safe) + error.message).not.toMatch(/synthetic|499/);
  });

  it.each([400, 401, 402, 403, 404])("treats HTTP %i as permanent", async (status) => {
    expect((await failure(() => new Response("not json", { status }))).permanent).toBe(true);
  });

  it.each([408, 429, 500, 502, 503])("treats HTTP %i as passing", async (status) => {
    expect((await failure(() => new Response("", { status }))).permanent).toBe(false);
  });

  it("reads a refusal that arrives with HTTP 200, and a routing refusal sent as 503", async () => {
    expect((await failure(() => Response.json({ error: { code: 402, message: "private words" } }))).safe)
      .toEqual({ reason: "completion_error", status: 200, code: 402 });
    expect((await failure(() => Response.json({ error: { code: 503, message: "No endpoints found that match your data policy" } }, { status: 503 }))).permanent).toBe(true);
  });
});
