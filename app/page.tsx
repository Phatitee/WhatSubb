import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  PlusIcon,
  CheckCircleIcon,
  WalletIcon,
} from "@phosphor-icons/react/ssr";
import { Brand } from "../components/brand";
import { AnnualExample } from "../components/annual-example";
import Script from "next/script";
import { Receipt } from "../components/receipt";
import { PageMotion } from "../components/motion";
export default function Home() {
  return (
    <>
      <header className="nav homeNav">
        <a className="skip-link" href="#main">
          ข้ามไปเนื้อหา
        </a>
        <div className="wrap navInner">
          <Brand />
          <nav aria-label="เมนูหลัก">
            <a href="#how">วิธีใช้งาน</a>
            <a className="navAction" href="/tracker/">
              เปิดตัวติดตาม <ArrowUpRightIcon />
            </a>
          </nav>
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        <section className="hero" data-enter>
          <div className="wrap heroInner">
            <div className="heroCopy hero-text">
              <div className="eyebrow">
                <span className="greenLine" /> SUBSCRIPTION TRACKER
              </div>
              <h1>
                บิลสมาชิกของคุณ
                <br />
                <em>รวมไว้ที่เดียว</em>
              </h1>
              <p>
                เพิ่มบริการที่คุณจ่ายอยู่
                แล้วดูยอดเฉลี่ยต่อเดือนและวันบิลถัดไปในที่เดียว
              </p>
              <a className="primary" href="/tracker/">
                เปิดตัวติดตาม <ArrowRightIcon weight="bold" />
              </a>
            </div>
            <Receipt />
          </div>
        </section>
        <section className="how" id="how" data-moment="iris-opens">
          <div className="wrap">
            <div className="howIntro">
              <h2 className="howTitle">
                จากบิลแรกของคุณ
                <br />
                ถึงยอดสมาชิกต่อเดือน
              </h2>
              <AnnualExample />
            </div>
            <div className="guide">
              {[
                [
                  PlusIcon,
                  "เพิ่มบริการ",
                  "กรอกชื่อบริการ ยอด และรอบบิล เพิ่มวันเรียกเก็บครั้งถัดไปได้ถ้าทราบ",
                ],
                [
                  CheckCircleIcon,
                  "ดูวันบิลถัดไป",
                  "บิลที่มีวันเรียกเก็บจะแสดงตามลำดับวัน แก้วันที่ได้เมื่อถึงรอบใหม่",
                ],
                [
                  WalletIcon,
                  "ดูยอดที่ยังจ่าย",
                  "ค่าบริการรายปีเฉลี่ยเป็นรายเดือน และแสดงยอดแยกตามสกุลเงิน",
                ],
              ].map(([Icon, title, detail]) => {
                const Glyph = Icon as typeof PlusIcon;
                return (
                  <details key={String(title)} open={title === "เพิ่มบริการ"}>
                    <summary>
                      <Glyph size={24} />
                      {String(title)}
                      <span>+</span>
                    </summary>
                    <p>{String(detail)}</p>
                  </details>
                );
              })}
              <a className="primary guideAction" href="/tracker/">
                เปิดตัวติดตาม <ArrowRightIcon />
              </a>
            </div>
          </div>
        </section>
      </main>

      <PageMotion />
      <Script
        src="/moments/moments.js"
        type="module"
        strategy="afterInteractive"
      />
    </>
  );
}
