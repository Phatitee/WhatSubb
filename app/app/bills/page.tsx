import type { Metadata } from "next";
import { BillsPageView } from "../../../components/bills-page";

export const metadata: Metadata = {
  title: "Bills | WhatSubb",
  description: "Search, filter, mark paid, and manage all your recurring bills.",
};

export default function BillsPage() {
  return <BillsPageView />;
}
