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
import { CalendarPageView } from "../../../components/calendar-page";
import "../paper-desk.css";

export const metadata: Metadata = {
  title: "Bill calendar | WhatSubb",
  description: "Browse every month's bills, inspect bill slips, and record payments.",
};

export default function CalendarPage() {
  return <div className="paper-desk" lang="en"><CalendarPageView /></div>;
}
