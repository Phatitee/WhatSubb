import { Brand } from "../../components/brand";
import { AccountTracker } from "../../components/account-tracker";
export default function TrackerPage() {
  return (
    <>
      <header className="nav">
        <a className="skip-link" href="#main">
          ข้ามไปเนื้อหา
        </a>
        <div className="wrap navInner">
          <Brand />
          <a href="/">กลับหน้าแรก</a>
        </div>
      </header>
      <main id="main" className="wrap tracker" tabIndex={-1}>
        <h1>ตัวติดตามบิลสมาชิก</h1>
        <AccountTracker />
      </main>
    </>
  );
}
