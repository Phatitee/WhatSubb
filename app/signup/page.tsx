import type { Metadata } from "next";
import { AuthFlow } from "../../components/auth-flow";
import { Brand } from "../../components/brand";

export const metadata: Metadata = {
  title: "สมัครสมาชิก | WhatSubb",
  description: "เข้าสู่ระบบหรือสร้างบัญชี WhatSubb เพื่อติดตามบิลสมาชิกของคุณ",
};

export default function SignupPage() {
  return (
    <>
      <header className="nav">
        <a className="skip-link" href="#main">
          ข้ามไปเนื้อหา
        </a>
        <div className="wrap navInner">
          <Brand />
          <a className="navTextLink" href="/">
            กลับหน้าแรก
          </a>
        </div>
      </header>
      <main id="main" className="wrap authMain" tabIndex={-1}>
        <AuthFlow initialMode="signup" />
      </main>
    </>
  );
}
