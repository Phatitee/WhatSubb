import type { Metadata } from "next";
import { Brand } from "../../components/brand";

export const metadata: Metadata = {
  title: "นโยบายความเป็นส่วนตัว (ฉบับร่าง) | WhatSubb",
  description: "นโยบายความเป็นส่วนตัวฉบับร่างสำหรับเว็บแอป WhatSubb ตามหลักการคุ้มครองข้อมูลส่วนบุคคล",
};

export default function PrivacyPage() {
  return (
    <>
      <header className="nav">
        <a className="skip-link" href="#main">
          ข้ามไปเนื้อหา
        </a>
        <div className="wrap navInner">
          <Brand />
          <a className="navTextLink" href="/login/">
            เข้าสู่ระบบ
          </a>
        </div>
      </header>
      <main id="main" className="wrap legalPage" tabIndex={-1}>
        <span className="draftBadge">ฉบับร่าง</span>
        <h1>นโยบายความเป็นส่วนตัว WhatSubb</h1>
        <p className="legalMeta">
          เอกสารนี้เป็นฉบับร่างตามหลักการคุ้มครองข้อมูลส่วนบุคคล (PDPA)
          อาจมีการปรับปรุงรายละเอียดก่อนเปิดให้บริการอย่างเป็นทางการ
        </p>

        <section className="legalSection">
          <h2>1. ข้อมูลที่เราเก็บรวบรวม</h2>
          <p>
            เราเก็บเฉพาะข้อมูลที่คุณให้ไว้เพื่อใช้งานระบบ ได้แก่ ชื่อที่แสดง ที่อยู่อีเมล
            รหัสผ่านในรูปแบบที่เข้ารหัสด้วย scrypt ตัวระบุบัญชี Google (เมื่อคุณเลือกเข้าสู่ระบบด้วย Google)
            โซนเวลา และรายการบิลสมาชิกที่คุณบันทึก
          </p>
        </section>

        <section className="legalSection">
          <h2>2. วัตถุประสงค์การใช้ข้อมูล</h2>
          <p>
            ข้อมูลของคุณใช้เพื่อยืนยันตัวตน รักษาความปลอดภัยของเซสชัน
            ส่งรหัสยืนยัน 6 หลักหรือรหัสรีเซ็ตรหัสผ่านทางอีเมล
            และแสดงรายการบิลสมาชิกของคุณข้ามอุปกรณ์เท่านั้น
            เราไม่ขายหรือแบ่งปันข้อมูลส่วนบุคคลเพื่อการโฆษณา
          </p>
        </section>

        <section className="legalSection">
          <h2>3. การรักษาความปลอดภัย</h2>
          <p>
            เซสชันการใช้งานจัดเก็บผ่านคุกกี้แบบ HttpOnly และ Secure อายุ 30 วัน
            รหัสผ่านถูกแฮชด้วย scrypt พร้อมเกลือสุ่มเฉพาะบัญชี
            และข้อมูลรายการบิลถูกแยกสิทธิ์ตามบัญชีผู้ใช้ในฐานข้อมูล
          </p>
        </section>

        <section className="legalSection">
          <h2>4. สิทธิของเจ้าของข้อมูล</h2>
          <p>
            คุณสามารถแก้ไขหรือลบบิลที่บันทึกไว้ได้ตลอดเวลาผ่านหน้าแอป
            และสามารถออกจากระบบเพื่อยกเลิกเซสชันปัจจุบันได้ทันที
            ระบบขอลบบัญชีด้วยตนเองอยู่ในแผนการพัฒนาระยะถัดไป
          </p>
        </section>

        <div className="legalBack">
          <a className="secondary" href="/terms/">
            อ่านข้อกำหนดการใช้งาน (ฉบับร่าง)
          </a>
          <a className="navTextLink" href="/">
            กลับหน้าแรก
          </a>
        </div>
      </main>
    </>
  );
}
