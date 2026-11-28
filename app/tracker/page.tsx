import { Brand } from "../../components/brand";
import { Tracker } from "../../components/tracker";
export default function TrackerPage() {
  return (
    <>
      <header className="nav">
        <div className="wrap navInner">
          <Brand />
          <a href="/">กลับหน้าแรก</a>
        </div>
      </header>
      <main id="main" className="wrap tracker">
        <h1>ตัวติดตามบิลสมาชิก</h1>
        <p className="sub">รายการของคุณเก็บในเบราว์เซอร์นี้</p>
        <Tracker />
      </main>
    </>
  );
}
