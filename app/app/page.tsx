import type { Metadata } from "next";
import "@fontsource-variable/fraunces/full.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "@fontsource/ibm-plex-mono/700.css";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-sans/700.css";
import { AccountTracker } from "../../components/account-tracker";
import "./paper-desk.css";

export const metadata: Metadata = {
  title: "Bill calendar | WhatSubb",
  description: "See what is due, forecast upcoming bills, and manage your subscriptions.",
};

export default function AppPage() {
  return <div className="paper-desk" lang="en"><AccountTracker /></div>;
}
