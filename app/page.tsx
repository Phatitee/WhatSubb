import type { Metadata } from "next";
import "@fontsource/plus-jakarta-sans/400.css";
import "@fontsource/plus-jakarta-sans/500.css";
import "@fontsource/plus-jakarta-sans/600.css";
import "@fontsource/plus-jakarta-sans/700.css";
import "@fontsource/plus-jakarta-sans/800.css";
import "./pulse-schedule.css";
import { LandingPage } from "../components/landing-page";

export const metadata: Metadata = {
  title: "WhatSubb | Track every recurring bill",
  description:
    "See monthly averages separated by currency, know your next billing date, and manage subscriptions from one account.",
  openGraph: {
    title: "WhatSubb | Track every recurring bill",
    description:
      "See monthly averages by currency and know every recurring bill before it hits.",
  },
};

export default function Home() {
  return <LandingPage />;
}
