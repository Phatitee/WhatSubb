import type { Metadata } from "next";
import { Suspense } from "react";
import { FeedPageView } from "../../../components/feed-page";

export const metadata: Metadata = {
  title: "Feed | WhatSubb",
  description: "Price changes, plan news and offers for the subscriptions you track.",
};

export default function FeedPage() {
  return (
    <Suspense fallback={<main id="main" className="pulse-main" tabIndex={-1} aria-busy="true" />}>
      <FeedPageView />
    </Suspense>
  );
}
