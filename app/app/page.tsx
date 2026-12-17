import type { Metadata } from "next";
import { AccountTracker } from "../../components/account-tracker";

export const metadata: Metadata = {
  title: "Schedule | WhatSubb",
  description: "See what is due, forecast upcoming bills, and manage your subscriptions.",
};

export default function AppPage() {
  return <AccountTracker />;
}
