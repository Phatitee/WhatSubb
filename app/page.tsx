import {
  ArrowRightIcon,
  CheckIcon,
  LockSimpleIcon,
  ShieldCheckIcon,
} from "@phosphor-icons/react/ssr";
import Script from "next/script";
import { AnnualExample } from "../components/annual-example";
import { Brand } from "../components/brand";
import { GuestRedirect } from "../components/guest-redirect";
import { PageMotion } from "../components/motion";
import { Receipt } from "../components/receipt";

const steps = [
  {
    number: "01",
    title: "สมัครและยืนยันอีเมล",
    detail:
      "สร้างบัญชีด้วยอีเมลและรหัสผ่าน หรือเข้าสู่ระบบด้วย Google ยืนยันรหัส 6 หลักครั้งเดียวก็พร้อมใช้งาน",
  },
  {
    number: "02",
    title: "เพิ่มบริการและรอบบิล",
    detail:
      "กรอกชื่อบริการ ยอดต่อรอบ สกุลเงิน THB หรือ USD เลือกรอบรายเดือนหรือรายปี และระบุวันตัดรอบถัดไปได้",
  },
  {
    number: "03",
    title: "เห็นยอดเฉลี่ยและวันบิลถัดไป",
    detail:
      "ระบบเฉลี่ยบิลรายปีเป็นรายเดือนแยกตามสกุลเงิน พร้อมเรียงบิลที่ใกล้ถึงกำหนดจ่ายในบัญชีเดียวข้ามอุปกรณ์",
  },
];

const features: {
  title: string;
  detail: string;
  comingSoon?: boolean;
}[] = [
  {
    title: "รวมยอดเฉลี่ยต่อเดือน แยก THB และ USD",
    detail:
      "คำนวณบิลรายเดือนและรายปีด้วยหน่วยเงินย่อยอย่างแม่นยำ ไม่นำสกุลเงินต่างกันมาปนกัน",
  },
  {
    title: "เรียงลำดับบิลที่ใกล้ถึงกำหนดจ่าย",
    detail:
      "เห็นรายการที่กำลังจะตัดรอบก่อนใคร และรู้ทันรายการที่เลยวันกำหนดแล้ว",
  },
  {
    title: "บัญชีเดียวเปิดได้ทุกอุปกรณ์",
    detail:
      "ซิงก์รายการบนคลาวด์ด้วยระบบป้องกันการแก้ไขชนกัน ใช้งานได้ทั้งมือถือและเดสก์ท็อป",
  },
  {
    title: "เพิ่ม แก้ไข และลบบิลได้ทันที",
    detail:
      "รองรับทั้งบิลรายเดือนและรายปี ปรับยอดหรือวันเรียกเก็บได้ตลอดเวลา",
  },
  {
    title: "ติดตามค่าใช้จ่ายรถยนต์ ภาษี พ.ร.บ. และตรวจสภาพ (ตรอ.)",
    detail:
      "รวมค่าใช้จ่ายประจำปีของรถแต่ละคันไว้เคียงข้างบิลสมัครสมาชิก",
    comingSoon: true,
  },
  {
    title: "แจ้งเตือนทางอีเมลก่อนถึงวันครบกำหนด",
    detail:
      "ตั้งเตือนล่วงหน้าตามโซนเวลาของคุณเพื่อไม่พลาดการยกเลิกหรือเตรียมยอดตัดบัตร",
    comingSoon: true,
  },
  {
    title: "ภาพรวม Dashboard 12 เดือน และปฏิทินรายจ่าย",
    detail:
      "เห็นเดือนที่มียอดจ่ายกระจุกตัว แยกตามหมวดหมู่และวิธีชำระเงิน",
    comingSoon: true,
  },
  {
    title: "ส่งต่อใบเสร็จและอ่านด้วย AI ก่อนบันทึก",
    detail:
      "ส่งอีเมลใบเสร็จเข้ามาเพื่อให้ระบบช่วยแกะชื่อบริการและยอดเงิน โดยคุณตรวจสอบก่อนบันทึกเสมอ",
    comingSoon: true,
  },
];

export default function Home() {
  return (
    <>
      <GuestRedirect />
      <header className="nav homeNav">
        <a className="skip-link" href="#main">
          ข้ามไปเนื้อหา
        </a>
        <div className="wrap navInner">
          <Brand />
          <nav aria-label="เมนูหลัก" className="landingNav">
            <a className="navTextLink" href="#how">
              วิธีใช้งาน
            </a>
            <a className="navTextLink" href="#features">
              ฟีเจอร์
            </a>
            <a className="navAction" href="/login/">
              เข้าสู่ระบบ
            </a>
            <a className="navPrimary" href="/login/?mode=signup">
              เริ่มใช้งาน
            </a>
          </nav>
        </div>
      </header>

      <main id="main" tabIndex={-1}>
        <section className="hero" data-enter>
          <div className="wrap heroInner">
            <div className="heroCopy hero-text">
              <div className="eyebrow">
                <span className="greenLine" /> WHATSUBB WEB TRACKER
              </div>
              <h1>
                บิลสมาชิกของคุณ
                <br />
                <em>รวมไว้ที่เดียว</em>
              </h1>
              <p>
                เห็นยอดเฉลี่ยต่อเดือนแยกสกุลเงิน รู้วันตัดรอบบิลถัดไป
                และจัดการทุกรายการได้จากบัญชีเดียวโดยไม่ต้องเชื่อมบัญชีธนาคาร
              </p>
              <div className="heroActions">
                <a className="primary" href="/login/?mode=signup">
                  เริ่มใช้งานฟรี <ArrowRightIcon weight="bold" aria-hidden="true" />
                </a>
                <a className="secondary" href="/login/">
                  เข้าสู่ระบบ
                </a>
              </div>
            </div>
            <Receipt />
          </div>
        </section>

        <section className="how" id="how">
          <div className="wrap howGrid">
            <div className="howIntro">
              <h2 className="howTitle">
                เริ่มง่ายใน 3 ขั้นตอน
                <br />
                จากบิลแรกถึงภาพรวมรายเดือน
              </h2>
              <p className="sectionLead">
                ไม่ต้องเชื่อมต่อธนาคารหรือนำเข้าสเตตเมนต์ที่ซับซ้อน
                กรอกเฉพาะรายการที่คุณต้องการติดตามแล้วเห็นตัวเลขทันที
              </p>
              <AnnualExample />
            </div>
            <ol className="stepList">
              {steps.map((step) => (
                <li key={step.number} className="stepRow">
                  <span className="stepNumber" aria-hidden="true">
                    {step.number}
                  </span>
                  <div className="stepBody">
                    <h3>{step.title}</h3>
                    <p>{step.detail}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="featuresBand" id="features">
          <div className="wrap">
            <div className="sectionHead">
              <h2 className="sectionTitle">
                ออกแบบมาเพื่อบิลจริงในชีวิตประจำวัน
              </h2>
              <p className="sectionLead">
                เริ่มจากตัวติดตามที่ชัดเจนและแม่นยำ พร้อมแผนฟีเจอร์ที่กำลังทยอยพัฒนาต่อ
              </p>
            </div>
            <ul className="featureLedger">
              {features.map((item) => (
                <li
                  key={item.title}
                  className={
                    item.comingSoon
                      ? "featureRow featureUpcoming"
                      : "featureRow"
                  }
                >
                  <div className="featureMain">
                    <div className="featureTitleRow">
                      <h3>{item.title}</h3>
                      {item.comingSoon ? (
                        <span className="soonBadge">เร็ว ๆ นี้</span>
                      ) : (
                        <span className="readyBadge">
                          <CheckIcon weight="bold" size={14} aria-hidden="true" />
                          พร้อมใช้แล้ว
                        </span>
                      )}
                    </div>
                    <p>{item.detail}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="privacyBand" id="privacy">
          <div className="wrap privacyGrid">
            <div className="privacyIntro">
              <div className="privacyMark" aria-hidden="true">
                <ShieldCheckIcon size={28} weight="bold" />
              </div>
              <h2>ความเป็นส่วนตัวมาก่อนเสมอ</h2>
              <p>
                WhatSubb เก็บเฉพาะข้อมูลที่จำเป็นต่อการแสดงรายการบิลของคุณ
                ไม่ขอรหัสผ่านธนาคาร ไม่ดึงข้อมูลบัตรเครดิต และไม่ขายข้อมูลให้บุคคลอื่น
              </p>
              <div className="privacyLinks">
                <a href="/privacy/">อ่านนโยบายความเป็นส่วนตัว</a>
                <a href="/terms/">ข้อกำหนดการใช้งาน</a>
              </div>
            </div>
            <ul className="privacyList">
              <li>
                <LockSimpleIcon size={20} weight="bold" aria-hidden="true" />
                <div>
                  <strong>แยกข้อมูลตามบัญชีอย่างชัดเจน</strong>
                  <p>
                    ทุกรายการผูกกับบัญชีที่ยืนยันอีเมลแล้วเท่านั้น
                    และเข้าถึงผ่านเซสชันที่ปลอดภัย
                  </p>
                </div>
              </li>
              <li>
                <LockSimpleIcon size={20} weight="bold" aria-hidden="true" />
                <div>
                  <strong>รหัสผ่านถูกเข้ารหัส ไม่มีใครเห็นได้แม้แต่ทีมเรา</strong>
                  <p>
                    ไม่เก็บรหัสผ่านในรูปข้อความธรรมดา
                    พร้อมระบบจำกัดการลองรหัสผิดเพื่อป้องกันการเดารหัสผ่าน
                  </p>
                </div>
              </li>
              <li>
                <LockSimpleIcon size={20} weight="bold" aria-hidden="true" />
                <div>
                  <strong>คุณเป็นผู้ควบคุมข้อมูลทั้งหมด</strong>
                  <p>
                    เพิ่ม แก้ไข หรือลบบิลได้ทุกเมื่อ
                    และออกจากระบบจากอุปกรณ์ที่ไม่ใช้งานได้ทันที
                  </p>
                </div>
              </li>
            </ul>
          </div>
        </section>

        <section className="closingCta">
          <div className="wrap closingInner">
            <div>
              <h2>รู้ทันทุกบิลก่อนถึงวันตัดรอบ</h2>
              <p>
                สร้างบัญชีในไม่กี่วินาที แล้วเริ่มรวบรวมบริการที่คุณจ่ายอยู่ทั้งหมดไว้ในที่เดียว
              </p>
            </div>
            <div className="closingActions">
              <a className="primary" href="/login/?mode=signup">
                สร้างบัญชีฟรี <ArrowRightIcon weight="bold" aria-hidden="true" />
              </a>
              <a className="secondary" href="/login/">
                เข้าสู่ระบบ
              </a>
            </div>
          </div>
        </section>
      </main>

      <footer className="footer">
        <div className="wrap footerInner">
          <Brand />
          <nav aria-label="ลิงก์ท้ายหน้า" className="footerLinks">
            <a href="/terms/">ข้อกำหนดการใช้งาน</a>
            <a href="/privacy/">นโยบายความเป็นส่วนตัว</a>
            <a href="/login/">เข้าสู่ระบบ</a>
          </nav>
        </div>
      </footer>

      <PageMotion />
      <Script
        src="/moments/moments.js"
        type="module"
        strategy="afterInteractive"
      />
    </>
  );
}
