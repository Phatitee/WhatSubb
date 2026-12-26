"use client";
import type { FeedItem, FeedItemType } from "../lib/feed-view";
import { formatDateTime, pickCatalog, type Locale } from "../lib/i18n";
import { useCatalog } from "../lib/i18n/react";
import { feedCatalog } from "../lib/i18n/messages/feed";
import { billDate } from "./bill-dashboard";

export const TYPE_LABEL: Record<FeedItemType, string> = {
  bill_increase: "Price change",
  official_price: "Price announcement",
  plan_change: "Plan change",
  news: "Subscription news",
  included_benefit: "Hidden benefit",
  offer: "Offer",
  tip: "Tip",
  what_if: "What if",
};

export const ACTION_LABEL: Record<FeedItemType, string> = {
  bill_increase: "View history",
  official_price: "Read update",
  plan_change: "Compare benefits",
  news: "Read update",
  included_benefit: "Check eligibility",
  offer: "Compare plans",
  tip: "Compare plans",
  what_if: "Simulate savings",
};

export function itemDate(item: Pick<FeedItem, "date" | "status">, locale: Locale = "en"): string | null {
  if (!item.date) return null;
  const labels = pickCatalog(feedCatalog, locale).dateKinds;
  const label = item.date.kind === "until" && item.status === "expired" ? labels.ended : labels[item.date.kind];
  return `${label} ${billDate(item.date.value, locale)}`;
}

export const lastChecked = (iso: string, locale: Locale = "en") => formatDateTime(iso, locale);

const MATCH_TONE = {
  possible_overlap: "pulse-badge-warn",
  eligible: "pulse-badge-paid",
  check: "pulse-badge-soft",
  ineligible: "pulse-badge-soft",
} as const;

/** What the card is, whether it fits, and anything the reader must not miss about it. */
export function FeedBadges({ item }: { item: FeedItem }) {
  const t = useCatalog(feedCatalog);
  const matchKey = item.match && item.status !== "expired" ? item.match : null;
  return (
    <div className="pulse-feed-badges">
      <span className="pulse-feed-type">{t.types[item.type]}</span>
      {item.status === "expired" && <span className="pulse-badge pulse-badge-overdue">{t.badges.expired}</span>}
      {item.status === "upcoming" && <span className="pulse-badge pulse-badge-soft">{t.badges.upcoming}</span>}
      {matchKey && <span className={`pulse-badge ${MATCH_TONE[matchKey]}`}>{t.badges[matchKey]}</span>}
      {item.stale && item.status !== "expired" && <span className="pulse-badge pulse-badge-warn">{t.badges.stale}</span>}
      {item.sample && <span className="pulse-badge pulse-badge-soft">{t.badges.sample}</span>}
    </div>
  );
}
