"use client";
import type { FeedItem, FeedItemType } from "../lib/feed-view";
import { billDate } from "./bill-dashboard";

export const TYPE_LABEL: Record<FeedItemType, string> = {
  bill_increase: "Your bill increased",
  official_price: "Announced price change",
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

const DATE_LABEL = {
  effective: "Takes effect",
  until: "Ends",
  published: "Published",
  charged: "Charged",
  due: "Next due",
} as const;

export function itemDate(item: Pick<FeedItem, "date" | "status">): string | null {
  if (!item.date) return null;
  const label = item.date.kind === "until" && item.status === "expired" ? "Ended" : DATE_LABEL[item.date.kind];
  return `${label} ${billDate(item.date.value)}`;
}

const checkedAt = new Intl.DateTimeFormat("en-GB", {
  day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
});
export const lastChecked = (iso: string) => checkedAt.format(new Date(iso));

const MATCH = {
  possible_overlap: { label: "Possible overlap", tone: "pulse-badge-warn" },
  eligible: { label: "Eligible", tone: "pulse-badge-paid" },
  check: { label: "Check", tone: "pulse-badge-soft" },
  ineligible: { label: "Not eligible", tone: "pulse-badge-soft" },
} as const;

/** What the card is, whether it fits, and anything the reader must not miss about it. */
export function FeedBadges({ item }: { item: FeedItem }) {
  const match = item.match && item.status !== "expired" ? MATCH[item.match] : null;
  return (
    <div className="pulse-feed-badges">
      <span className="pulse-feed-type">{TYPE_LABEL[item.type]}</span>
      {item.status === "expired" && <span className="pulse-badge pulse-badge-overdue">Expired</span>}
      {item.status === "upcoming" && <span className="pulse-badge pulse-badge-soft">Not started yet</span>}
      {match && <span className={`pulse-badge ${match.tone}`}>{match.label}</span>}
      {item.stale && item.status !== "expired" && <span className="pulse-badge pulse-badge-warn">Not checked recently</span>}
      {item.sample && <span className="pulse-badge pulse-badge-soft">Sample</span>}
    </div>
  );
}
