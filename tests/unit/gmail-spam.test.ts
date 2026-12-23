import { describe, expect, it } from "vitest";
import { FixtureGmailClient, GoogleGmailClient } from "../../apps/api/src/discovery/gmail";

// Placeholders only. Nothing here talks to Google.
function google(labelIds: string[]) {
  const urls: string[] = [];
  const client = new GoogleGmailClient({
    clientId: "test-client",
    clientSecret: "test-secret",
    fetchImpl: (async (url: string | URL) => {
      urls.push(String(url));
      if (String(url).includes("oauth2")) return Response.json({ access_token: "test-access" });
      if (String(url).includes("/messages?")) return Response.json({ messages: [] });
      return Response.json({
        id: "m1",
        labelIds,
        internalDate: "1797667200000",
        payload: { mimeType: "text/plain", body: { data: Buffer.from("Total: THB 99.00").toString("base64url") } },
      });
    }) as typeof fetch,
  });
  return { client, urls };
}

describe("Gmail discovery leaves Spam and Trash alone", () => {
  it("says so on the first search", async () => {
    const { client, urls } = google([]);
    await client.listMessages("refresh", { query: "receipt", pageToken: null });
    expect(new URL(urls.at(-1)!).searchParams.get("includeSpamTrash")).toBe("false");
  });

  it.each(["SPAM", "TRASH"])("reports the %s label and never decodes that body", async (label) => {
    const message = await google([label]).client.getMessage("refresh", "m1");
    expect(message.labelIds).toEqual([label]);
    expect(message.text).toBe("");
  });

  it("reads mail in other folders", async () => {
    const message = await google(["INBOX", "CATEGORY_UPDATES"]).client.getMessage("refresh", "m1");
    expect(message).toMatchObject({ labelIds: ["INBOX", "CATEGORY_UPDATES"], text: "Total: THB 99.00" });
  });

  it("behaves like Gmail in the fixture: search hides them, history does not", async () => {
    const gmail = new FixtureGmailClient();
    const mail = { from: "", subject: "", receivedAt: "2026-12-01T00:00:00Z", text: "" };
    gmail.messages = [
      { ...mail, id: "inbox", historyId: 2 },
      { ...mail, id: "spam", historyId: 3, labelIds: ["SPAM"] },
      { ...mail, id: "trash", historyId: 4, labelIds: ["TRASH"] },
    ];
    expect((await gmail.listMessages("t", { query: "", pageToken: null })).ids).toEqual(["inbox"]);
    expect((await gmail.listHistory("t", { startHistoryId: "1", pageToken: null })).ids).toEqual(["inbox", "spam", "trash"]);
    expect((await gmail.getMessage("t", "spam")).labelIds).toEqual(["SPAM"]);
  });
});
