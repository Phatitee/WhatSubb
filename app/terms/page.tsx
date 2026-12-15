import type { Metadata } from "next";
import { Brand } from "../../components/brand";

export const metadata: Metadata = {
  title: "ข้อกำหนดการใช้งาน (ฉบับร่าง) | WhatSubb",
  description: "ข้อกำหนดการใช้งานฉบับร่างสำหรับเว็บแอป WhatSubb",
};

export default function TermsPage() {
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
        <h1>ข้อกำหนดการใช้งาน WhatSubb</h1>
        <p className="legalMeta">
          เอกสารนี้เป็นฉบับร่างสำหรับการใช้งานเบื้องต้น อาจมีการปรับปรุงก่อนเปิดให้บริการอย่างเป็นทางการ
        </p>

        <section className="legalSection">
          <h2>1. ขอบเขตบริการ</h2>
          <p>
            WhatSubb เป็นเว็บแอปพลิเคชันสำหรับบันทึกรายการสมัครสมาชิก คำนวณยอดเฉลี่ยต่อเดือน
            และดูวันเรียกเก็บครั้งถัดไปตามข้อมูลที่คุณกรอกด้วยตนเอง
            WhatSubb ไม่ใช่บริการทางการเงินและไม่เชื่อมต่อบัญชีธนาคารหรือบัตรเครดิตของคุณ
          </p>
        </section>

        <section className="legalSection">
          <h2>2. บัญชีและความปลอดภัย</h2>
          <p>
            คุณต้องยืนยันที่อยู่อีเมลก่อนเริ่มใช้งาน และรับผิดชอบในการเก็บรักษารหัสผ่านของบัญชี
            หากสงสัยว่ามีผู้อื่นเข้าถึงบัญชีโดยไม่ได้รับอนุญาต
            คุณสามารถตั้งรหัสผ่านใหม่เพื่อยุติเซสชันในอุปกรณ์อื่นทั้งหมดได้ทันที
          </p>
        </section>

        <section className="legalSection">
          <h2>3. ความถูกต้องของข้อมูล</h2>
          <p>
            ยอดสรุปและวันครบกำหนดที่แสดงคำนวณจากข้อมูลที่คุณบันทึกไว้
            กรุณาตรวจสอบยอดเรียกเก็บจริงกับผู้ให้บริการแต่ละรายก่อนชำระเงินหรือยกเลิกบริการ
          </p>
        </section>

        <section className="legalSection">
          <h2>4. การใช้งานที่เหมาะสม</h2>
          <p>
            กรุณาไม่ใช้งานระบบในลักษณะที่รบกวนการให้บริการ พยายามเข้าถึงข้อมูลของบัญชีอื่น
            หรือใช้เครื่องมืออัตโนมัติส่งคำขอเกินสมควร
          </p>
        </section>

        <div className="legalBack">
          <a className="secondary" href="/privacy/">
            อ่านนโยบายความเป็นส่วนตัว (ฉบับร่าง)
          </a>
          <a className="navTextLink" href="/">
            กลับหน้าแรก
          </a>
        </div>
      </main>
    </>
  );
}
