import type { Metadata } from "next";
import { AccountSettings } from "../../../components/account-settings";

export const metadata: Metadata = {
  title: "Account & reminders | WhatSubb",
  description: "Manage email reminders, timezone, and data deletion for your WhatSubb account.",
};

export default function AccountPage() {
  return <AccountSettings />;
}
