import type { Pool } from "pg";
import { FEED_SERVICES, FIXTURE_SERVICES } from "../../../../lib/feed-catalog";
import type { ExtractedItem, SourceKind } from "../../../../lib/feed-extract";
import { transaction } from "../shared";
import { publishItem } from "./discovery";

// The queue of claims that validation held back. A person decides from the command line; the app
// has no administrator role.

export type QueuedClaim = {
  id: string;
  service: string;
  sourceKind: SourceKind;
  sourceUrl: string;
  headline: string;
  problems: string[];
  item: ExtractedItem;
  createdAt: Date;
};

export async function listQueue(pool: Pool, limit = 50): Promise<QueuedClaim[]> {
  const { rows } = await pool.query<QueuedClaim>(
    `SELECT c.id, s.service_key AS service, s.kind AS "sourceKind", v.final_url AS "sourceUrl", c.item->>'headline' AS headline,
            c.problems, c.item, c.created_at AS "createdAt"
     FROM feed_claims c JOIN feed_source_versions v ON v.id = c.source_version_id JOIN feed_sources s ON s.id = v.source_id
     WHERE c.status = 'needs_review' ORDER BY c.created_at DESC, c.id LIMIT $1`,
    [limit],
  );
  return rows;
}

/** Publishes or rejects one queued claim. Returns false when it was already decided. */
export async function decideClaim(
  pool: Pool,
  id: string,
  decision: "approve" | "reject",
  options: { now?: Date; retainExample?: boolean } = {},
): Promise<boolean> {
  const now = options.now ?? new Date();
  return transaction(pool, async (db) => {
    const { rows: [claim] } = await db.query<{
      versionId: string; eventKey: string; item: ExtractedItem; finalUrl: string; modelId: string | null;
      sourceId: string; kind: SourceKind; url: string; publisher: string; market: string; serviceKey: string; isFixture: boolean;
    }>(
      `SELECT c.source_version_id AS "versionId", c.event_key AS "eventKey", c.item, c.model_id AS "modelId", v.final_url AS "finalUrl",
              s.id AS "sourceId", s.kind, s.url, s.publisher, s.market, s.service_key AS "serviceKey", s.is_fixture AS "isFixture"
       FROM feed_claims c JOIN feed_source_versions v ON v.id = c.source_version_id JOIN feed_sources s ON s.id = v.source_id
       WHERE c.id = $1 AND c.status = 'needs_review' FOR UPDATE OF c`,
      [id],
    );
    if (!claim) return false;
    await db.query("UPDATE feed_claims SET status = $2, reviewed_at = $3 WHERE id = $1", [id, decision === "approve" ? "published" : "rejected", now]);
    if (options.retainExample) await db.query("UPDATE feed_source_versions SET retain_example = true WHERE id = $1", [claim.versionId]);
    if (decision === "approve") {
      const service = [...FEED_SERVICES, ...FIXTURE_SERVICES].find((s) => s.key === claim.serviceKey) ?? { key: claim.serviceKey, name: claim.serviceKey };
      await publishItem(db, {
        service, source: { id: claim.sourceId, kind: claim.kind, url: claim.url, publisher: claim.publisher }, versionId: claim.versionId,
        finalUrl: claim.finalUrl, item: claim.item, problems: [], market: claim.market, modelId: claim.modelId, isFixture: claim.isFixture, now,
      }, claim.eventKey);
    }
    return true;
  });
}
