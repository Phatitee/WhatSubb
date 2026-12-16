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
import { AccountSettings } from "../../../components/account-settings";
import "../paper-desk.css";

export const metadata: Metadata = {
  title: "Account & reminders | WhatSubb",
  description: "Manage email reminders, timezone, and data deletion for your WhatSubb account.",
};

export default function AccountPage() {
  return <div className="paper-desk" lang="en"><AccountSettings /></div>;
}
