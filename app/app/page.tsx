import type { Metadata } from "next";
import { AccountTracker } from "../../components/account-tracker";

export const metadata: Metadata = {
  title: "ตัวติดตามบิลสมาชิก | WhatSubb",
  description: "จัดการรายการสมัครสมาชิกและดูยอดเฉลี่ยต่อเดือนในบัญชี WhatSubb ของคุณ",
};

export default function AppPage() {
  return <AccountTracker />;
}
