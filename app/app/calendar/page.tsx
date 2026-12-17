import type { Metadata } from "next";
import { CalendarPageView } from "../../../components/calendar-page";

export const metadata: Metadata = {
  title: "Bill calendar | WhatSubb",
  description: "Browse every month's bills, inspect due details, and record payments.",
};

export default function CalendarPage() {
  return <CalendarPageView />;
}
