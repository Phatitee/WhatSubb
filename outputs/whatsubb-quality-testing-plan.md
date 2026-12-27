# WhatSubb · แผนทดสอบและบันทึกผลส่งมอบ

**เป้าหมาย** ตรวจความถูกต้องของยอดเงิน วันบิล และข้อมูลแต่ละบัญชี ให้ทีมตรวจผลก่อนปล่อยงานและกลับมาทำต่อจากไฟล์นี้ได้

**แนวทาง** ใช้รหัสข้อกำหนดผูกตัวอย่าง BDD เข้ากับเทสต์ที่ชั้นเหมาะกับความเสี่ยง ใช้ Cucumber กับกติกาที่ต้องการให้ Product และ QA อ่านร่วมกัน ใช้ Vitest ตรวจสูตร และใช้ Playwright ตรวจเส้นทางผ่านเว็บ ใช้ PostgreSQL จริงกับข้อกำหนดด้านข้อมูลและใช้ sandbox กับงานส่งอีเมล

**ลำดับส่งมอบ** ใช้ [WhatSubb Roadmap](./whatsubb-roadmap.md) รายการ QA ตาม Phase ด้านล่างเก็บไว้เป็นหลักฐานและเกณฑ์อ้างอิง เมื่อจะหยิบกรณีทดสอบเดิมมาใช้ ให้ตรวจขอบเขตและสถานะฟีเจอร์ใน Roadmap ก่อน ดูเอกสารเดิมจาก [สารบัญ WhatSubb](./whatsubb-phase-documents.md)

## จุดเริ่มเมื่อกลับมาทำต่อ

- เปิด repository บน branch `develop` แล้วรัน `git status --short --branch` เพื่อเห็นไฟล์ที่กำลังทำและการเปลี่ยนแปลงเดิม
- เลือกงานจาก Roadmap แล้วตรวจผลล่าสุดท้ายเอกสารและชุดทดสอบที่มีใน repository
- ก่อนพักอัปเดตกล่องเฉพาะงานที่มีหลักฐานแล้ว จดคำสั่ง ผล สิ่งที่ยังค้าง และไฟล์ที่จะทำต่อในท้ายเอกสาร

## Phase 1 · ชุดทดสอบบน Manual Tracker

- [x] **QA1-01 · สูตรและวันบิล** ให้ Tracker ใช้กติกาจาก `lib/bills.ts` และทดสอบใน `tests/unit/bills.test.ts` ด้วย `vitest.config.mts` ตรวจการหารยอดรายปี การรวมต่อสกุลโดยคงทศนิยมก่อนแสดง และบิลที่นับเป็น upcoming โดยกำหนดวันอ้างอิงในเทสต์ ผู้อ่านเทียบกรณีกับ BR-03 และ BR-04 ได้
- [x] **QA1-02 · Cucumber** เก็บตัวอย่างระดับกติกาใน `tests/bdd/tracker.feature` และ `tests/bdd/tracker.steps.ts` ใช้ `cucumber.cjs` รัน spec ให้ step เรียกกติกาชุดเดียวกับ Tracker ตั้งชื่อฉากหรือ tag ให้ย้อนถึง BR ได้ เมื่อเพิ่มกติกาใหม่ให้ Product และ QA ยืนยันตัวอย่างก่อนเขียน step [Gherkin Reference](https://cucumber.io/docs/gherkin/reference/)
- [x] **QA1-03 · เบราว์เซอร์** ใช้ `tests/e2e/tracker.spec.ts` และ `playwright.config.ts` ตรวจ `/tracker/` บน static build ผ่านทั้ง Chromium desktop และ mobile emulation ครอบคลุมเพิ่ม แก้ ลบ รีโหลด ย้ายข้อมูลเดิม และกรอกค้างไว้เมื่อลองบันทึกซ้ำหลัง `localStorage` ปฏิเสธ ตาม BR-01, BR-02 และ BR-05 [Playwright Test Best Practices](https://playwright.dev/docs/best-practices)
- [x] **QA1-04 · Workflow** เพิ่ม `.github/workflows/quality.yml` กับ job `Phase 1 quality` ซึ่งติดตั้งจาก lockfile ตรวจทั้งสามชั้นและบิลด์เว็บ เก็บ trace ที่ล้มเหลวจากข้อมูลจำลอง ตรวจ YAML และขั้นตอนในเครื่องแล้ว การรันบน GitHub อยู่ใน QA1-06 [Playwright CI](https://playwright.dev/docs/ci)
- [ ] **QA1-05 · ตรวจ release** ชุด Playwright ตรวจการใช้งานด้วยแป้นพิมพ์ ลิงก์จากหน้าแนะนำ และจอ 320 px แล้ว แก้การส่งโฟกัสจากลิงก์ข้ามไปเนื้อหา การคืนโฟกัสเมื่อปิดฟอร์ม และข้อความยืนยันที่ล้นหน้าจอ ผลตรวจ layout รอบล่าสุดอยู่ท้ายเอกสาร Product ยังต้องยืนยันเกณฑ์ Pilot และเก็บหลักฐานจากผู้ใช้จริง [Architecture Phase 1](./archive/whatsubb-phase-1-architecture.md)
- [ ] **QA1-06 · GitHub** ทั้ง Phase 1 quality และ PostgreSQL integration ผ่านใน push run ของ `develop` แล้ว ยังต้องยืนยัน required checks ใน PR และตรวจว่ากรณี check ล้มเหลวถูกบล็อกตามกติกาของ branch [ผลรัน GitHub Actions](https://github.com/Phatitee/WhatSubb/actions/runs/46166013901)

**พร้อมสำหรับ pilot Phase 1** ให้ผู้เข้าทดลองแต่ละคนเปิด Tracker ในเบราว์เซอร์เดิม จับเวลาตั้งแต่เริ่มจนบันทึกบริการแรก แล้วให้ตอบว่าจ่ายเฉลี่ยต่อเดือนเท่าไรในแต่ละสกุลและบิลถัดไปคืออะไร บันทึกรหัสผู้เข้าร่วม ผลสำเร็จ เวลา และจุดที่ติดขัด โดยไม่เก็บชื่อบริการหรือยอดจ่ายส่วนตัว นำจำนวนผู้ทำสำเร็จเทียบกับข้อเสนอ 10 จาก 15 คน ผลจาก Playwright ใช้ตรวจ release ส่วนผลการใช้งานเก็บจากกลุ่ม pilot

รันจากราก repo ด้วย Node.js 22 ตาม workflow หากรันผ่านแอป Codex บน macOS แล้วพบข้อผิดพลาด native binding ให้ใช้ Node.js 22 ที่ติดตั้งสำหรับงานพัฒนาโดยตรง

```bash
npm ci
npm run test:unit
npm run test:bdd
npx playwright install chromium
npm run build
npm run test:types
npm run test:e2e
```

ผลที่คาดคือ TypeScript ตรวจผ่าน Vitest และ Cucumber รายงานผลของกรณีที่รัน Next.js สร้าง static build และ Playwright ผ่านบน Chromium จาก build ที่เพิ่งสร้าง หาก Chromium ของเครื่องขาด OS dependency ให้ใช้ `npx playwright install --with-deps chromium` บน CI Linux

## Cucumber และเกณฑ์ตรวจรับตาม Phase

| Phase | สถานะ | กติกาที่ผูกกับเทสต์ |
|---|---|---|
| 1 | รันได้ 1 scenario | BR-03 และ BR-04 ตรวจยอดเฉลี่ยแยกสกุลและรายการที่ไม่ทราบวันบิล [Scenario](../tests/bdd/tracker.feature) · [Step definitions](../tests/bdd/tracker.steps.ts) |
| 2 | รันได้ | C-04, C-08, C-20 และ C-21 ตรวจการบันทึกจ่ายและอีเมลเตือน [Scenario](../tests/bdd/payments-reminders.feature) · [Step definitions](../tests/bdd/payments-reminders.steps.ts) ส่วนการค้นหา subscription จากอีเมลและใบเสร็จ รวมถึงยอดคงเดิมจนกว่าผู้ใช้ยืนยัน (P2-04) ดู [Scenario](../tests/bdd/subscription-discovery.feature) · [Step definitions](../tests/bdd/subscription-discovery.steps.ts) |
| 3 | เกณฑ์ตรวจรับใน BRD | BR3-01 และ BR3-05 ใช้ยอดจ่ายจริงคนละชุดกับผลจำลอง และการจำลองคงสถานะ Tracker กับ Reminder ตรวจ API ร่วมกับเว็บและแอปเมื่อ Dashboard พร้อม |
| 4 | เกณฑ์ตรวจรับในร่าง | P4-02 และ P4-04 ตรวจหลักฐานก่อนบันทึกยอด และคำนวณข้อเสนอจากราคาที่ตรวจได้ แยกชุดประเมินความแม่นยำของโมเดลไว้ใน QA4-02 |

## Phase 2 · บัญชี ฐานข้อมูล Forward และอีเมลเตือน

เริ่มจากบัญชีและซิงก์ → ย้ายรายการ Phase 1 → รับใบเสร็จ → แจ้งเตือน อ้างอิง [Architecture Phase 2](./archive/whatsubb-phase-2-architecture.md)

| งาน | ชุดทดสอบและหลักฐานผ่าน |
|---|---|
| ☑ **QA2-01 · Postgres และ migration ในเครื่อง** | `apps/api/test/integration/migrations.test.ts` ใช้ PostgreSQL 16 ใน container แยก ตรวจฐานใหม่ การอัปเกรด constraints, rollback, การชนกันของ import key และ backup/restore รุ่น PostgreSQL ใน staging ให้ยืนยันก่อน deploy [Testcontainers PostgreSQL](https://node.testcontainers.org/modules/postgresql/) |
| ☐ **QA2-02 · แยกบัญชี (P2-01)** | บัญชีเดียวเปิดข้อมูลจากสอง context ได้ บัญชี A อ่านหรือแก้ ID ของ B ไม่ได้ ส่วนย้ายข้อมูล (P2-02, C-18) ยกเลิก: ต้องเข้าสู่ระบบก่อนใช้งานทุกครั้ง จึงไม่มีข้อมูลในเบราว์เซอร์ให้ย้าย |
| ☐ **QA2-03 · รับและตรวจใบเสร็จ (P2-03 ถึง P2-05)** | provider fake ส่ง payload จำลอง จากนั้นทดสอบ webhook ที่ลายเซ็นใช้ได้และไม่ผ่าน ส่ง delivery ID เดิมซ้ำและจำลอง worker restart ให้ได้ Candidate หนึ่งรายการ ใบเสร็จที่มีแค่วันที่จ่ายต้องเว้นวันต่ออายุ จนกดยืนยันยอด Tracker คงเดิม และเมื่อยืนยันการเปลี่ยนข้อมูลต้องเกิดใน transaction เดียว |
| ☐ **QA2-04 · รอบเตือนและ retry (P2-06, P2-07)** | ใช้นาฬิกาคงที่ ตรวจวันส่งก่อนครบกำหนดสามวันตามเขตเวลาบัญชี งานเก่าหยุดเมื่อแก้วัน ปิดเตือน หรือลบบริการ ตรวจ worker สองตัวจับ job เดียวกันและกรณี provider timeout หลังรับคำขอ เมื่อผลส่งยังไม่ชัดเจนให้แสดงสถานะและตรวจผลกับ provider ก่อนสร้างความพยายามส่งใหม่ |
| ☐ **QA2-05 · ลบข้อมูลและอายุจัดเก็บ (P2-08)** | ตรวจ raw mail และไฟล์หมดอายุทั้งกรณี parse สำเร็จ งานเสีย และ worker ค้าง ตรวจการลบ Candidate หรือบัญชี หยุดงานที่ยังไม่ถูก provider รับ ตรวจแล้วว่า payload, token และตัวเนื้อหาใบเสร็จไม่ปรากฏใน logs หรือ artifacts |
| ☐ **QA2-06 · Sandbox และการกู้คืน** | ทดสอบ backup/restore บน container ด้วยข้อมูลจำลองแล้ว สำหรับ staging ให้ส่งใบเสร็จและ reminder ผ่าน sandbox จริง เก็บผล accepted, bounce และ unknown แยกกัน ปิด worker ก่อน restore และตรวจสถานะที่ผู้ให้บริการก่อนเปิดส่งซ้ำ |

**คำสั่งสำหรับ backend** `npm run test:integration` รัน PostgreSQL suite ใน container แยกและใช้ job `PostgreSQL integration` ใน workflow `Quality` สำหรับฐานข้อมูล local ของทีมที่สร้างไว้แล้ว ตั้ง `DATABASE_URL` แล้วใช้ `npm run db:migrate` เมื่อเริ่มมี API/worker ให้เพิ่ม `npm run test:e2e:phase2` เพื่อตรวจเส้นทางผ่านเว็บด้วยอีเมลจำลอง ส่วน sandbox ใช้ staging ที่เก็บ secrets แยกจาก PR

ฉากแรกของ Phase 2 ที่เสนอให้เพิ่มใน `tests/bdd/receipt-review.feature` ทดสอบผ่านสัญญาของ backend สำหรับการอ่านใบเสร็จและยืนยันผล

```gherkin
Scenario: P2-04 ใบเสร็จที่ยังรอตรวจคงยอดเดิมใน Tracker
  Given เจ้าของบัญชีมี Spotify หนึ่งรายการ ยอด 139 บาทต่อเดือน
  When ระบบอ่านใบเสร็จยอด 169 บาทและสร้างรายการรอตรวจ
  Then Tracker ยังแสดงยอด 139 บาทต่อเดือน
  When เจ้าของบัญชียืนยันให้อัปเดตบริการเดิมจากใบเสร็จ
  Then Tracker แสดงยอด 169 บาทต่อเดือนและมี Spotify หนึ่งรายการ
```

**ก่อนเปิด pilot** Tech Lead และ QA ตรวจหลักฐาน P2-01 ถึง P2-08 รวมการแยกบัญชีและป้องกันการส่งซ้ำ ผู้ดูแลมีขั้นตอนปิดส่งเตือนและกู้ฐานข้อมูล Product ยืนยันผู้ให้บริการอีเมล เวลาส่ง และอายุจัดเก็บ

## Phase 3 · Dashboard และการจำลอง

- [ ] **QA3-01 · ฐานเวลาและเงิน** ขยาย Vitest ให้ครอบคลุมวันนี้ วันที่ 29 และวันที่ 30 หลังวันนี้ตามนิยามที่ Product ยืนยัน ตรวจเงินสองสกุล รายปี และวันบิลว่าง ใช้ข้อมูลคงที่เพื่อให้รันซ้ำได้
- [ ] **QA3-02 · ที่มาของยอด** เพิ่ม integration fixture ที่มีใบเสร็จตรวจแล้ว ใบเสร็จรอตรวจ และรายการกรอกเอง ตรวจให้จ่ายจริงอ้างอิงใบเสร็จชำระแล้วเท่านั้น และยอดคาดการณ์อ้างรอบตาม Tracker คำนวณส่วนต่างราคาเมื่อเป็นบริการ รอบ และสกุลเดียวกัน หากรอบหรือสกุลต่างกันให้แสดงเหตุผลที่ยังคำนวณส่วนต่างไม่ได้
- [ ] **QA3-03 · ผลจำลองและสิทธิ์** ตัวอย่างแพ็กเกจ 1,200 บาทต่อปีแสดงเฉลี่ย 100 บาทต่อเดือนและยอดรอบ 1,200 บาทแยกกัน เมื่อไม่มีวันบิลจะแจ้งว่าประเมินยอดรอบไม่ได้ จบการจำลองแล้ว Tracker และ reminder ยังอ้างอิงรายการเดิม
- [ ] **QA3-04 · เดินเส้นทางและรับ pilot** ใช้ Playwright ตรวจทบทวนและกลับมาเห็นสถานะจากอีก context ให้คนทดลองอธิบายว่ายอดมาจากใบเสร็จหรือการคาดการณ์และบันทึกผลตามเกณฑ์ใน BRD

**ก่อนส่งต่อ Phase 4** สัญญาข้อมูลแยกใบเสร็จชำระแล้ว ประกาศราคา และผลจำลองชัดเจน ผลเทสต์ BR3-01 ถึง BR3-05 เชื่อมกับข้อกำหนดโดยตรง [Architecture Phase 3](./archive/whatsubb-phase-3-architecture.md)

## Phase 4 · ประเมิน AI, Gmail และข้อมูลราคา

- [ ] **QA4-01 · สร้างชุดอีเมลอ้างอิง** เก็บ fixture จำลองไทยและอังกฤษพร้อมชนิดเอกสารและคำตอบรายฟิลด์ เช่น ยอด สกุล รอบ วันที่จ่าย วันที่ต่อ และวันที่ราคาใหม่มีผล ใส่เอกสารไม่เกี่ยวข้อง ข้อมูลขาด และข้อความที่พยายามชี้นำโมเดล แยกชุดพัฒนาและชุดประเมินก่อนปรับ prompt
- [ ] **QA4-02 · ทดสอบเครื่องอ่านและโมเดล** CI ใช้ผลจำลองของโมเดลเพื่อตรวจ schema, กติกาการยืนยัน, การลดข้อมูล และ fallback สร้างคำสั่ง `npm run eval:receipts` สำหรับรัน model evaluation แยกเมื่อเปลี่ยน prompt หรือโมเดล รายงานความถูกต้องรายฟิลด์ ค่าว่าง ค่าผิด false proposal อัตรายืนยันโดยไม่แก้ ต้นทุนและเวลา เทียบ baseline และให้ Product กำหนดเกณฑ์ผ่านก่อนเปิด pilot
- [ ] **QA4-03 · Gmail sandbox** จำลองการยินยอม การยกเลิก สิทธิ์หมด ยกเลิกการเชื่อมระหว่าง job นำเข้า และลบหลักฐานจาก Gmail ตรวจด้วยบัญชีทดสอบที่อนุญาตและยืนยันว่า Gmail ที่ถูกตัดการเชื่อมไม่เริ่มดึงงานใหม่ ก่อนเปิดสาธารณะตรวจสิทธิ์ Google ตาม scope ที่ใช้จริงและเอกสาร PDPA [Architecture Phase 4](./archive/whatsubb-phase-4-architecture.md)
- [ ] **QA4-04 · ข้อเสนอราคา** ใช้ snapshot ของข้อเสนอพร้อม expected result ตรวจต้นทุน 12 เดือน ยอดจ่ายล่วงหน้า โปรหมดอายุ ภาษีหรือค่าจัดส่งที่ยังไม่ทราบ แหล่งและเวลาที่ตรวจ สกุลเงินต่างกัน รวมถึงรุ่นและเงื่อนไขสมาชิกที่เทียบกันไม่ได้ ทดสอบว่า offer ที่ข้อมูลไม่พอไม่ถูกจัดเป็นตัวเลือกที่ยืนยันว่าประหยัด
- [ ] **QA4-05 · ทดสอบแยกเส้นทาง** QA เปิดเดโม AI ผ่าน Forward และเทียบราคาได้โดยใช้ข้อมูลจำลอง ให้ Gmail สาธารณะมีเกณฑ์อนุมัติของตัวเอง และบันทึกไฟล์ผลประเมินกับเวอร์ชัน parser, prompt, model และราคา โดยให้ artifacts ใช้ข้อมูลที่อนุญาต

## การปฏิบัติการและหลักฐานส่งมอบ

- [ ] **ผู้รับผิดชอบ alert** ก่อนเปิด Phase 2 ให้ Tech Lead ระบุผู้รับผิดชอบและระยะตอบสนองสำหรับอายุ job ที่ค้าง เกินเวลาเตือน ผลส่ง unknown และ parse ล้มเหลว เก็บค่าฐานจาก staging และกำหนด threshold จากเกณฑ์ pilot แล้วจำลองเหตุให้ alert ถึงคนที่รับผิดชอบ
- [ ] **ซ้อม restore และหยุดงาน** บันทึกผู้มีสิทธิ์หยุด/เปิด worker สำรองข้อมูล กู้ลง staging ตรวจจำนวนรายการ การแยกบัญชี และงานที่ยังต้องตัดสินใจส่ง วัดเวลาที่ใช้จริงและช่วงข้อมูลที่กู้คืนได้เทียบเป้าหมายที่ทีมยืนยัน
- [ ] **ข้อมูลและหลักฐานใน CI** ใช้ข้อมูลจำลองใน PR และ trace จำกัดผู้เข้าถึงและกำหนดอายุ artifacts แยก secrets ระหว่าง CI, staging และ production ทดสอบการลบข้อมูลและอายุการเก็บตาม Phase 2 และ Phase 4 ก่อนเปิดใช้จริง
- [ ] **ตรวจ PR ตามความเสี่ยง** อ้างรหัส BR/P ใน PR ระบุชั้นเทสต์และชื่อกรณี รายงานคำสั่งที่รันจริงและผล พร้อม migration, feature flag, rollback หรือผลประเมิน AI เมื่อการเปลี่ยนแปลงเกี่ยวข้อง

## บันทึกส่งต่องาน

| รายการ | สถานะ |
|---|---|
| Branch | `develop` |
| Phase 1 | แก้ปัญหาแป้นพิมพ์และข้อความยืนยันที่ล้น 320 px แล้ว `npm test` ผ่าน Vitest 13 กรณีและ Cucumber 1 ฉาก 5 ขั้น `npm run test:e2e` ผ่าน 14 กรณีบน Chromium desktop และ mobile emulation `npm run build` และ TypeScript ผ่าน |
| Phase 2 | `npm run test:integration` ผ่าน 7 กรณีบน PostgreSQL 16 ด้วย Testcontainers ครอบคลุม migration ใหม่และอัปเกรด, constraints, rollback, concurrent import key และ backup/restore ยืนยัน `npm run db:migrate` จาก CLI บนฐานทดสอบและรันซ้ำได้ |
| GitHub Actions | ทั้ง `Phase 1 quality` และ `PostgreSQL integration` ผ่านใน commit `0b2a669` บน `develop` การตรวจ required checks ใน PR อยู่ใน QA1-06 |
| Dependency | `npm ci` และ `npm audit` ผ่านในเครื่อง ใช้ override เฉพาะ `glob` ที่มาจากเครื่องมือ migration และ Testcontainers จากนั้นรันชุด PostgreSQL ซ้ำบน lockfile ที่ติดตั้งสะอาด |
| จุดตรวจครั้งต่อไป | QA1-05 เก็บผล pilot และทบทวนข้อสังเกตด้าน layout QA1-06 ตรวจ required checks ใน PR T2-04 ผ่านการตรวจด้วย `npm run test:account` บน Chromium สอง session กับ PostgreSQL 16 ครอบคลุม CRUD ข้ามเครื่อง การแก้ชนกัน สถานะโหลด ลองใหม่ และ session หมดอายุ C-16 ([Issue #4](https://github.com/Phatitee/WhatSubb/issues/4)) ตรวจตามแผนทดสอบ 20 แถวด้วย `npm run test:integration` กับ PostgreSQL จริง `npm run test:bdd` ที่ `tests/bdd/auth.feature` `npm run test:e2e` ที่ `tests/e2e/auth.spec.ts` และ `npm run test:account` บน Chromium กับ PostgreSQL คิวงานปัจจุบันอ้างอิง Level 1 ใน Roadmap |

**ผลทบทวน layout** Quick audit ของหน้าแรกที่ 1440 และ 390 px พบ 5 FAIL จากเดิม 8 จุด โดยข้อสะดุดจากแผ่นหลังใบเสร็จและตำแหน่งลิงก์ข้ามเมนูถูกปิดในรอบตรวจ สิ่งที่ยังเปิดคือวิธีตรวจ CTA ในส่วนคู่มือ ขนาดกล่องตัวอย่าง การจัดระดับบนของสองคอลัมน์ และโครงชั้น animation ในส่วนคู่มือสองข้อ Playwright ยืนยันว่าลิงก์ในคู่มือเปิด Tracker และลิงก์ข้ามเมนูส่งโฟกัสถึงเนื้อหาได้จริง QA1-05 ยังเปิดเพื่อเก็บผลจากคนทดลองใช้

Tracker บน `/app/` ใช้บัญชีและ API แล้ว การตรวจรับรอบถัดไปตาม Level 1 ครอบคลุมแดชบอร์ด หมวดและตัวกรอง การยืนยันจ่าย ลบบัญชีเอง อีเมลเตือน ภาษาอังกฤษ และโลโก้ Tier 1 ตามขอบเขตใน Roadmap

**15 ธันวาคม 2026 · T2-02 / T2-03** ทดสอบผ่าน HTTP กับ PostgreSQL 16 ด้วย `npm run test:integration` ครอบคลุมการยืนยันอีเมลพร้อมกัน อายุรหัสและ session, CSRF, logout, rate limit, CRUD สองบัญชี และ If-Match ขณะมีผู้แก้พร้อมกัน ใช้ตัวรับรหัสจำลองแทน SMTP ในชุดทดสอบ

**17 ธันวาคม 2026 · Pulse Schedule และ C-20** ตรวจบน branch ฟีเจอร์ก่อนรวม `develop` โดย `test:unit` ผ่าน 75 กรณี, `test:bdd` ผ่าน 4 ฉาก, `test:integration` ผ่าน 55 กรณี, `test:e2e` ผ่าน 32 กรณี และ `test:account` ผ่าน 4 กรณี รวมถึง `build` และ `test:types` กรณี C-20 ยืนยันว่าบิลกำหนดวันเอง 1 มี.ค. / 1 มิ.ย. / 1 ก.ย. จัดคิววันถัดไปได้แม้ไม่ได้บันทึกการจ่ายหรือพลาดรอบส่ง ขั้นต่อไปตรวจ release บน GitHub และเก็บผล pilot

**17 ธันวาคม 2026 · Receipt OCR (C-28–C-32)** หลังรวม Pulse Schedule แล้ว `npm run test:unit` ผ่าน 94 กรณี, `npm run test:bdd` ผ่าน 8 ฉาก, `npm run test:integration` ผ่าน 59 กรณี, `npm run test:e2e` ผ่าน 38 กรณี และ `npm run test:account` ผ่าน 4 กรณี PostgreSQL ยืนยันว่าการสร้างหรืออัปเดตบิลจากใบเสร็จบันทึกวันยึดรอบจ่ายตามที่ผู้ใช้ยืนยัน

`npm run eval:receipts -- --provider=fake` ตรวจเอกสารสังเคราะห์ 12 ฉบับ ความแม่นยำรายช่องและความถูกต้องของช่องว่างได้ 100% อัตราช่องที่ต้องแก้เทียบกับคำตอบอ้างอิงได้ 0% ตรวจการสร้าง JPEG, PNG และ PDF สำหรับชุดประเมินจริงโดยไม่ส่งข้อมูลออก ขั้นถัดไปคือทดสอบบริการรับอีเมลและวัดผล Gemini ด้วยบัญชีทดสอบก่อนเปิดใช้งาน [Architecture Phase 4](archive/whatsubb-phase-4-architecture.md)

**17 ธันวาคม 2026 · ตั้งค่า Receipt OCR บน Render (C-28–C-31)** ทดสอบคำขอ OpenRouter ด้วย fetch จำลอง และการเขียน อ่าน และลบ object ด้วย S3 server บนเครื่อง ทดสอบว่าหน้าเว็บยังแสดงฟีเจอร์และส่งข้อความเมื่อบริการยังตั้งค่าไม่ครบ `test:unit` ผ่าน 103 กรณี, `test:bdd` ผ่าน 8 ฉาก, `test:integration` ผ่าน 59 กรณี, `test:e2e` ผ่าน 40 กรณี และ `test:account` ผ่าน 4 กรณี รวมถึง `build`, `test:types` และ eval แบบ `fake` สำหรับเอกสารสังเคราะห์ 12 ฉบับ ขั้นต่อไปตั้งค่า OpenRouter, R2 และ Email Worker ในสภาพแวดล้อมทดสอบตาม [รายการตั้งค่า](../README.md#receipt-deployment-checklist)

**17 ธันวาคม 2026 · แก้การเลือก endpoint ของ OpenRouter (C-30)** ตัด `temperature` เพื่อให้ Gemini 3.5 Flash Lite ใช้ endpoint แบบ Zero Data Retention ได้ และเพิ่มรหัสวินิจฉัยใน log พร้อมข้อความ OpenRouter ที่ผ่านการคัดกรอง หลังรวมกับ `origin/develop` ทดสอบผ่าน `test:unit` 110 กรณี, `test:bdd` 8 ฉาก, `test:integration` 59 กรณี, `test:e2e` 40 กรณี, `test:account` 4 กรณี, `test:types`, `build` และ eval แบบ `fake` 12 ฉบับ ยังไม่ได้ทดสอบกับ OpenRouter จริงเนื่องจากไม่มีไฟล์คีย์สำหรับทดสอบ

<a id="ux-audit-p1"></a>
**18 ธันวาคม 2026 · UX audit P1** ตรวจ UX-01–05, UX-11–12, UX-19–20, UX-27–28, UX-31 และ UX-39–40 บนสาขาฟีเจอร์ด้วยข้อมูลสังเคราะห์ ชุด `npm run test:unit` ผ่าน 111 กรณี, `npm run test:bdd` ผ่าน 8 ฉาก 39 ขั้นตอน, `npm run test:types` และ `npm run build` ผ่าน, `npm run test:integration` ผ่าน 59 กรณี, `npm run test:account` ผ่าน 4 กรณี และ `npm run test:e2e` ผ่าน 72 กรณี ตรวจซ้ำการคืนโฟกัสหลังบันทึกใน Calendar และการเลือกวันบนจอแคบผ่าน 16 ครั้ง

ใช้ [ตารางบิลจำลอง](../tests/mixed-schedule.ts) ตรวจยอดแยกสกุลเงินและวันขอบเขตใน [Vitest](../tests/unit/dashboard.test.ts) ตรวจหน้าจอใน [Tracker](../tests/e2e/tracker.spec.ts), [Receipt OCR](../tests/e2e/receipt-ocr.spec.ts) และ [หน้าแรก](../tests/e2e/release.spec.ts) ด้วย Chromium ที่ความกว้าง 320, 390, 768, 1366 และ 1440 พิกเซลตามกรณี ยังไม่ได้ยืนยันบน iOS, Android, Safari หรือด้วยโปรแกรมอ่านหน้าจอจริง และไม่ได้เรียกบริการอีเมลหรือ OCR จริง

<a id="vehicle-bills-spaces"></a>
**22 ธันวาคม 2026 · บิลรถและ Spaces (C-10–C-15, C-25)** ทำบน `feature/C-10-vehicle-bills` จาก `develop` ที่ `61acc95` ตามแผนทดสอบ 27 แถวที่เจ้าของโปรเจกต์อนุมัติ ใช้ข้อมูลสังเคราะห์ทั้งหมด

| ชั้น | ไฟล์ | ผลในเครื่อง |
|---|---|---|
| Rules | [tests/unit/vehicles.test.ts](../tests/unit/vehicles.test.ts) ยอดต่อปีของรถ 1,980,021 satang (19,800.21 บาท ตามภาคผนวก ข), แยก THB/USD, ไม่นับบิลที่ไม่ active, one-time และงวดผ่อนที่ครบ, รายการถัดไปและเกินกำหนด, ชื่อและรอบที่เสนอ, ตัวกรอง space, 29 ก.พ. | `npm run test:unit` ผ่าน 204 กรณี |
| Acceptance | [tests/bdd/vehicles.feature](../tests/bdd/vehicles.feature) บิลทั่วไปไม่มีขั้นเพิ่ม, บิลภาษีรถอยู่ใน Schedule วันที่ถูก, ต่ออายุรายปีเลื่อนหลังจ่าย, ใบเสร็จผูกรถเมื่อผู้ใช้เลือกเท่านั้น | `npm run test:bdd` ผ่าน 11 จาก 12 ฉาก ฉาก `auth.feature` ต้องใช้ Docker ซึ่งเครื่องนี้ไม่มี |
| Database | [vehicles.test.ts](../apps/api/test/integration/vehicles.test.ts) และ [migrations.test.ts](../apps/api/test/integration/migrations.test.ts) แยกบัญชีด้วย id ที่ปลอม, FK ข้ามบัญชี, สร้างซ้ำ, version เก่า, เก็บเข้าคลังแบบ keep และ cancel, ลบรถที่มีบิล, ล้างข้อมูลบัญชี, Pending Review, อัปเกรดและ rollback migration | `npm run test:integration` ผ่าน 96 กรณี รันกับ PostgreSQL 16 ในเครื่องผ่าน shim แทน Testcontainers |
| Browser | [tests/e2e/vehicle-bills.spec.ts](../tests/e2e/vehicle-bills.spec.ts) บิลทั่วไปที่ 390 และ 1280 px, เพิ่มรถในฟอร์มโดยข้อมูลไม่หาย, Add bill จากหน้ารถ, ตัวเลือก space กับรถ 20 คันที่ 320 px ด้วยแป้นพิมพ์, หน้าว่าง, หน้าต่างเก็บเข้าคลัง, บันทึกล้มแล้วลองใหม่, ป้ายรถใน Schedule | ยังไม่ได้รัน เครื่องนี้ดาวน์โหลด Chromium ไม่ได้ รอผลจาก CI |

`npm run test:types` และ `npm run build` ผ่าน `npm run test:account` และ `npm run test:e2e` รอ CI

**Migration** `1795881616000_vehicles.sql` เพิ่มตาราง `vehicles` และคอลัมน์ `subscriptions.vehicle_id`, `subscriptions.vehicle_renewal_type` แบบ nullable ไม่ backfill บิลเดิม FK `(account_id, vehicle_id)` กันการผูกข้ามบัญชี ลบรถที่มีบิลไม่ได้ ลบบัญชีลบรถตาม cascade และ `DELETE /me/data` ลบรถด้วย Down migration ลบคอลัมน์และตารางกลับได้โดยบิลเดิมคงอยู่ ข้อมูลรถและการผูกจะหายเมื่อ rollback

**ยังไม่ได้ตรวจ** การใช้งานบนอุปกรณ์จริง, Safari, โปรแกรมอ่านหน้าจอจริง, OAuth และ OCR ผ่านบริการจริง

**เลื่อนไป** ประเภทรถ cc ปีจดทะเบียน, การเติมยอด พ.ร.บ., การเปิดรายการ ตรอ. ตามอายุรถ, ช่องบริษัทและชั้นประกัน, ตัวกรองรถใน Schedule และ Calendar, ยอดจ่ายจริงรวมต่อรถตามช่วงวัน, C-26

<a id="bill-type-spaces"></a>
**22 ธันวาคม 2026 · Bill type ใน Add manually และ Spaces ใน Bills** ทำบน `feature/simplify-add-bill-spaces` จาก `develop` ที่ `12ccb64` ตามแผนทดสอบ 21 แถวที่เจ้าของโปรเจกต์อนุมัติ ใช้ข้อมูลสังเคราะห์ทั้งหมด งานนี้ยังไม่มีรหัสใน Feature List

| ชั้น | ไฟล์ | ผลในเครื่อง |
|---|---|---|
| Rules | [bill-draft.test.ts](../tests/unit/bill-draft.test.ts) ค่าที่ผู้ใช้พิมพ์แยกจากค่าที่ระบบเสนอเมื่อเปลี่ยนชนิดบิล, [spaces.test.ts](../tests/unit/spaces.test.ts) ชื่อกลุ่มและตัวกรอง, [account-list.test.ts](../tests/unit/account-list.test.ts) คำตอบที่มาช้าหรือมาจากบัญชีอื่น | `npm run test:unit` ผ่าน 227 กรณี |
| Acceptance | [spaces.feature](../tests/bdd/spaces.feature) บิลอยู่ในกลุ่มเดียวและ All Bills, เปลี่ยนจาก Vehicle เป็น Home แล้วไม่ผูกรถ, ชื่อที่แอปใช้อยู่ | `npm run test:bdd` ผ่าน 16 ฉาก |
| Database | [spaces.test.ts](../apps/api/test/integration/spaces.test.ts) และ [migrations.test.ts](../apps/api/test/integration/migrations.test.ts) แยกบัญชี, อยู่ได้ที่เดียว, PATCH ที่ไม่ส่ง `space` ไม่เปลี่ยนกลุ่ม, ชื่อซ้ำ, version เก่า, เก็บกลุ่มแล้วบิลและการจ่ายคงอยู่, อัปเกรดและ rollback | `npm run test:integration` ผ่าน 106 กรณี |
| Browser | [bill-spaces.spec.ts](../tests/e2e/bill-spaces.spec.ts) และ [vehicle-bills.spec.ts](../tests/e2e/vehicle-bills.spec.ts) ที่ 320, 390, 393, 768 และ 1280 px กับ 20 กลุ่มและชื่อยาว, แป้นพิมพ์, แป้นพิมพ์บนจอจำลอง, เลื่อนข้างเฉพาะแถวเทมเพลต, บันทึกล้มแล้วลองใหม่ | `npm run test:e2e` ผ่าน 206 กรณี ข้าม 64 กรณีที่กำหนดให้รันโปรเจกต์เดียว รอบก่อนหน้าที่รันพร้อมชุดอื่น เทสต์จับเฟรม M04/L09 บน mobile ล้มหนึ่งครั้ง รันแยกซ้ำผ่าน 4 จาก 4 |
| Account | [tracker.test.ts](../tests/account/tracker.test.ts) เว็บจริงกับ API และ PostgreSQL | `npm run test:account` ผ่าน 4 กรณี |

`npm run test:types` และ `npm run build` ผ่าน ชุดที่ใช้ PostgreSQL รันกับ PostgreSQL 16 ในเครื่องผ่าน shim แทน Testcontainers และชุดเบราว์เซอร์ใช้ Chromium 158 จาก npm แทนรุ่นที่ Playwright กำหนด CI จะรันด้วยเครื่องมือปกติอีกครั้ง

**Migration** `1795881617000_bill_spaces.sql` เพิ่มตาราง `bill_spaces` และคอลัมน์ `subscriptions.space_id`, `subscriptions.built_in_space` แบบ nullable ไม่ย้ายบิลเดิม CHECK `subscriptions_one_place` ให้บิลอยู่ได้ที่เดียว FK `(account_id, space_id)` กันการผูกข้ามบัญชี Down migration ลบกลุ่มและการผูก บิลและการจ่ายคงอยู่

**ยังไม่ได้ตรวจ** Safari บน iPhone จริง, เว็บแอปที่ติดตั้งบนหน้าจอโฮม, แป้นพิมพ์บนจอของเครื่องจริง, โปรแกรมอ่านหน้าจอจริง

<a id="split-bill"></a>
**23 ธันวาคม 2026 · หารบิลกับเพื่อน** ทำบน `feature/whatsubb-split-bill` จาก `develop` ที่ `6c013c3` ใช้คน บริการ และหมายเลขสังเคราะห์ทั้งหมด งานนี้ยังไม่มีรหัสใน Feature List

| ชั้น | ไฟล์ | ผลในเครื่อง |
|---|---|---|
| Rules | [splits.test.ts](../tests/unit/splits.test.ts) 419 หาร 4 ได้คนละ 104.75, 100 หาร 3 เพื่อน 33.33 เจ้าของ 33.34, ยอดกำหนดเองต้องเท่าบิล, รอบเก็บเงิน, วันที่ 31, ยอดค้างแยก, ไม่บวก THB กับ USD และ [promptpay.test.ts](../tests/unit/promptpay.test.ts) payload ตรงกับตัวอย่าง 8 ชุดจากโปรเจกต์ dtinth/promptpay-qr และ kittinan/php-promptpay-qr | `npm run test:unit` ผ่าน 283 กรณี |
| Acceptance | [split-bill.feature](../tests/bdd/split-bill.feature) | `npm run test:bdd` ผ่าน 28 ฉาก |
| Database | [splits.test.ts](../apps/api/test/integration/splits.test.ts) รันงานซ้ำและพร้อมกันได้รอบเดียว, แยกบัญชี, เข้ารหัสหมายเลข, ไม่มี key แล้ว QR ปิด, เตือนเจ้าของครั้งเดียว, ลบเพื่อน บิล และบัญชี, rollback | `npm run test:integration` ผ่าน 131 จาก 132 กรณีที่ค่าเริ่มต้น 5 วินาที (เทสต์ migration หนึ่งข้อหมดเวลา) และผ่าน 132 กรณีเมื่อใช้ `--testTimeout=60000` |
| Browser | [split-bill.spec.ts](../tests/e2e/split-bill.spec.ts) ที่ 375 และ 1280 px, แป้นพิมพ์ล้วน, แชร์ผ่าน share sheet จำลอง, บันทึกรูปและคัดลอกข้อความ, อ่าน QR จากรูปด้วย jsQR | 14 กรณีผ่าน ชุดเต็ม `npm run test:e2e` ผ่าน 217 ล้ม 3 ข้าม 78 |
| Account | [split-bill.test.ts](../tests/account/split-bill.test.ts) เว็บจริงกับ API และ PostgreSQL | `npm run test:account` ผ่าน 5 กรณี |

`npm run test:types` และ `npm run build` ผ่าน กรณีที่ล้ม 3 ข้อในชุดเต็มเป็นเทสต์เดิม `bill-spaces.spec.ts:259` และ `vehicle-bills.spec.ts:125` ล้มเป็นครั้งคราวบน `develop` ที่ยังไม่มีงานนี้เช่นกัน ส่วน `install-guide.spec.ts:29` เป็นการจับเวลา รันซ้ำผ่าน 6 จาก 6

**Migration** `1795881619000_bill_splits.sql` (เปลี่ยนจาก `…618000` ตอนรวมกับ Feed ซึ่งใช้เลขนั้นบน `develop` แล้ว) เพิ่ม `promptpay_profiles`, `bill_splits`, `bill_split_members`, `bill_collections` และ `bill_collection_shares` และเพิ่มชนิดใน CHECK ของ `reminder_jobs` กับ `notifications` ไม่แก้ `subscriptions` และ `payments` UNIQUE `(split_id, due_date)` กันรอบซ้ำ Down migration ลบข้อมูลการหารบิลและหมายเลขพร้อมเพย์ บิลและการจ่ายคงอยู่

**ยังไม่ได้ตรวจ** สแกน QR ด้วยแอปธนาคารไทยอย่างน้อย 2 แอป, แชร์เข้า LINE บน iOS และ Android จริง, Safari, โปรแกรมอ่านหน้าจอจริง

<a id="combine-2026-12-23"></a>
**23 ธันวาคม 2026 · รวมงาน 3 ชุดบน `feature/whatsubb-combine`** (แก้บั๊ก H1/M1/M2/M3, BDD การจ่าย/เตือน/ค้นพบรายการ, หารบิล) ขัดแย้งเฉพาะแถว `test:bdd` ใน README ผลในเครื่อง: `test:unit` 287, `test:bdd` 47 ฉาก, `test:types`, `build`, `test:integration` 136 (ค่าเริ่มต้น 5 วินาที), `test:account` 5 ผ่านทั้งหมด `test:e2e` ผ่าน 222 ล้ม 2 ข้าม 80 และ `bill-spaces.spec.ts` กับ `vehicle-bills.spec.ts` ด้วย `--repeat-each=5` ผ่าน 140 ข้าม 140 สองข้อที่ล้มคือ `release.spec.ts:202` (UX-40) และ `ux-motion-loading.spec.ts:683` (M04) ซึ่งล้มเป็นครั้งคราวบน `develop` ที่ `6c013c3` ด้วยอาการเดียวกัน

<a id="feed"></a>
**22 ธันวาคม 2026 · Feed, What if และเมนูใหม่ (O-07, O-08)** ทำบน `feature/O-07-O-08-feed` จาก `develop` ที่ `6c013c3` ตามแผนทดสอบ 44 แถวที่เจ้าของโปรเจกต์อนุมัติ ใช้บริการ ราคา และหน้าเว็บสมมติทั้งหมด ไม่มีเทสต์ไหนค้นเว็บหรือเรียกโมเดลจริง

| ชั้น | ไฟล์ | ผลในเครื่อง |
|---|---|---|
| Rules (แถว 1–20) | [feed-rules.test.ts](../tests/unit/feed-rules.test.ts), [feed-scenario.test.ts](../tests/unit/feed-scenario.test.ts), [feed-extract.test.ts](../tests/unit/feed-extract.test.ts) ราคาขึ้น 419 เป็น 459, ยอด 5,508 / 4,788 / 720, bundle 69, โปรช่วงแรก 1,420, สัญญา 24 เดือน, สิทธิ์, วันหมดอายุ, THB แยกจาก USD | `npm run test:unit` ผ่าน 268 กรณี |
| Acceptance (แถว 21–24) | [feed.feature](../tests/bdd/feed.feature) บิลขึ้นราคาจนถึงตัดสินใจ, จอลดจาก 4 เหลือ 2, bundle ที่ต้องถามผู้ให้บริการ, โปรสมาชิกใหม่ | `npm run test:bdd` ผ่าน 20 ฉาก |
| Database และงานรายวัน (แถว 25–36) | [feed.test.ts](../apps/api/test/integration/feed.test.ts), [migrations.test.ts](../apps/api/test/integration/migrations.test.ts) แยกบัญชี, preview ไม่เขียนข้อมูล, รันซ้ำและรันซ้อน, โมเดลตอบผิดรูป, แหล่งข่าวล่ม, ราคาที่ไม่มีหลักฐาน, ข้อความสั่งในหน้าเว็บ, ข้อมูลที่ส่งออก, ลบข้อมูลบัญชี | `npm run test:integration` ผ่าน 127 กรณี |
| Browser (แถว 37–44) | [feed.spec.ts](../tests/e2e/feed.spec.ts), [mobile-dock.spec.ts](../tests/e2e/mobile-dock.spec.ts) ที่ 320, 375, 390, 430 และ 1280 px กลับจากหน้าอ่านถึงการ์ดเดิม, ไม่มีบิล, โหลดใหม่ไม่ได้, ข้อเสนอที่หมดอายุ, แป้นพิมพ์และ Escape | `npm run test:e2e` ผ่าน 240 กรณี ข้าม 64 กรณีที่เทสต์เดิมกำหนดให้รันบนโปรเจกต์เดียว |
| Account | [tracker.test.ts](../tests/account/tracker.test.ts) เว็บจริงกับ API และ PostgreSQL | `npm run test:account` ผ่าน 4 กรณี |

`npm run test:types` และ `npm run build` ผ่าน ชุดที่ใช้ PostgreSQL รันกับ PostgreSQL 16 ในเครื่องผ่าน shim แทน Testcontainers และชุดเบราว์เซอร์ใช้ Chromium จาก npm แทนรุ่นที่ Playwright กำหนด CI จะรันด้วยเครื่องมือปกติอีกครั้ง

**เทสต์เดิมที่แก้เพราะเมนูเปลี่ยน** `mobile-dock.spec.ts`, `schedule-strip.spec.ts`, `tracker.spec.ts` (ลิงก์ Calendar กลายเป็น Month) และ `ux-motion-loading.spec.ts` (แท็บ Calendar กลายเป็น Feed) เกณฑ์ตรวจเดิมไม่ลดลง

**Migration** `1795881618000_feed.sql` เพิ่ม 9 ตาราง ไม่แก้ตารางบิล การจ่าย หรือการเตือน Down migration ลบเฉพาะตารางของ Feed

**ต่างจากแผน** คำตอบว่าเคยเป็นสมาชิกเก็บใน `feed_preferences` แทน `feed_plan_matches` เพราะไม่ได้ผูกกับบิล และเพิ่ม `DELETE /feed/hidden` เพื่อเรียกการ์ดที่ซ่อนกลับมา

**ยังไม่ได้ตรวจ** การค้นด้วย Tavily และการอ่านหน้าเว็บด้วยโมเดลจริง, เวลาปลุกจริงของ GitHub Actions, Safari บน iPhone จริง, โปรแกรมอ่านหน้าจอจริง

**ข้อจำกัดที่รู้** หน้าเว็บที่ต้องรัน JavaScript อ่านไม่ได้และขึ้นสถานะ `unreadable`, Gmail sync เดิมข้ามอีเมลคืนเงิน จึงตัดการ์ดราคาได้เฉพาะเมื่อมีหลักฐานคืนเงินในฐานข้อมูล, bundle มือถือไม่แสดงส่วนต่างเพราะยังไม่ถามค่าแพ็กเกจมือถือ

<a id="combine-feed-2026-12-23"></a>
**23 ธันวาคม 2026 · รวม `develop` ที่ `083e46b` (Feed) เข้า `feature/whatsubb-combine`** เปลี่ยน migration ของการหารบิลเป็น `1795881619000` และเพิ่มการทดสอบอัปเกรดจาก schema ของ `develop` กับถอยกลับ [feed-privacy.test.ts](../apps/api/test/integration/feed-privacy.test.ts) ตรวจว่าหมายเลขพร้อมเพย์ ชื่อเพื่อน และยอดของแต่ละคนไม่ไปถึงคำค้น prompt คำตอบ ตาราง หรือ log ของ Feed และการลบข้อมูลล้างทั้งสองฟีเจอร์ ผลในเครื่อง: `test:types`, `build`, `test:unit` 328, `test:bdd` 51 ฉาก, `test:integration` 159, `test:account` 5, `test:e2e` ผ่าน 258 ข้าม 80 ไม่มีข้อที่ล้ม, `bill-spaces.spec.ts` กับ `vehicle-bills.spec.ts` ด้วย `--repeat-each=5` ผ่าน 140 ข้าม 140

<a id="gmail-skip-spam-2026-12-23"></a>
**23 ธันวาคม 2026 · Gmail ไม่อ่านอีเมลในสแปมและถังขยะ (C-31)** เดิม sync รอบถัดไปใช้ `history.list` ซึ่งรวมอีเมลใหม่ในสแปมด้วย ตอนนี้ตรวจป้าย `SPAM`/`TRASH` ของอีเมลที่ดึงมาทุกเส้นทางก่อนแยกข้อความ และการค้นรอบแรกระบุ `includeSpamTrash=false` รายการที่ผู้ใช้มีอยู่แล้วไม่ถูกลบ อีเมลที่ย้ายออกจากสแปมภายหลังยังไม่ถูกเก็บใน sync รอบปกติ จะพบเมื่อขยายช่วงค้นจาก 90 เป็น 365 วันหรือเชื่อม Gmail ใหม่ ผ่าน: types, build, unit 333, BDD 52 scenarios และ integration ของ discovery กับ migrations (ไม่ได้ทดสอบกับ Gmail จริง)

<a id="feed-model-routing-2026-12-26"></a>
**26 ธันวาคม 2026 · Feed เรียกโมเดลไม่สำเร็จ (O-07)** งานประจำวันจบด้วย `no_source_read` ทั้ง 5 บริการ สาเหตุที่พบจากข้อมูลสาธารณะของ OpenRouter คือ Feed ยังส่ง `temperature` พร้อม `zdr` และ `require_parameters` ทั้งที่ endpoint แบบ ZDR ของ Gemini 3.5 Flash Lite ไม่รับค่านี้ (แบบเดียวกับ C-30) จึงตัดออก เพิ่ม log `feed_model_failed` ที่มีแต่ status, code และข้อความที่อยู่ในรายการอนุญาต หยุดเรียกโมเดลเมื่อคำขอถูกปฏิเสธถาวร และแบ่งโควตาเรียกโมเดลให้ทุกบริการ เทสต์ "keeps to the daily limits" ปรับ `maxModelCalls` จาก 2 เป็น 1 ผ่าน: types, unit 346, integration 164, BDD 52 ฉาก ยังไม่ได้เรียก OpenRouter จริง

<a id="templates-payment-methods"></a>
**26 ธันวาคม 2026 · แม่แบบบิล วิธีชำระ และยอดตามวิธีชำระ (C-06, C-07, C-26)** ทำบน `feature/whatsubb-templates-payment` จาก `develop` ที่ `dacc17c` เจ้าของโปรเจกต์อนุมัติแผนล่วงหน้าและให้ผู้ทำตัดสินใจจุดที่เหลือ ใช้ข้อมูลสังเคราะห์ทั้งหมด

| # | พฤติกรรม | ชั้น | ตัวอย่าง | ผลที่ต้องได้ |
|---|---|---|---|---|
| 1 | แม่แบบไม่ใส่ราคา | Rules | ทุกแม่แบบ | ไม่มีช่องยอดเงิน, id ไม่ซ้ำ, หมวด รอบ และสกุลเงินใช้ได้ |
| 2 | ค้นแม่แบบด้วยไทยหรืออังกฤษ | Rules | `ค่าไฟ`, `netflix`, `กฟน` | เจอค่าไฟ, Netflix, ค่าไฟ (กฟน.) |
| 3 | เลือกแม่แบบแล้วช่องที่เหลือว่าง | Rules | Netflix | ชื่อ Netflix, รายเดือน, THB, Subscriptions, ยอดว่าง |
| 4 | ไม่รับเลขบัตร วันหมดอายุ หรือ CVV ในช่องข้อความ | Rules + Database | `4111 1111 1111 1111`, `๔๑๑๑๑`, `12/28`, `CVV 123` | ปฏิเสธทั้งเว็บ API และ CHECK (ตัวเลขเกิน 4 ตัว) |
| 5 | เลขท้ายมีได้ 4 หลักเท่านั้น | Rules + Database | `4242`, `424`, `42424` | รับ, ไม่รับ, ไม่รับ |
| 6 | ยอด 30 วันแยกตามวิธีชำระ | Rules | บัตร 349.00 + เงินสด 100.00 + ไม่ระบุ 50.00 | รวม 499.00 เท่ากับยอดเดิม |
| 7 | พยากรณ์ 12 เดือนแยกตามวิธีชำระ | Rules | รายปี 1,200 บัตร, รายเดือน 100 ไม่ระบุ | รวม 2,400.00 และทุกเดือนเท่ากับ forecast เดิม |
| 8 | ไม่บวก THB กับ USD | Rules | บัตรใบเดียวมีทั้งสองสกุล | แยกยอดคนละชุด |
| 9 | บัญชีอื่นอ่าน แก้ ลบ หรือผูกวิธีชำระไม่ได้ | Database | id ของบัญชี A | 404 หรือ 400, FK ปฏิเสธ |
| 10 | ลบวิธีชำระแล้วบิลยังอยู่และไม่มีวิธีชำระ | Database + Acceptance | บิลสองใบ | `paymentMethodId` เป็น null วันครบกำหนดและประวัติเดิม |
| 11 | เว็บเก่าแก้บิลโดยไม่ส่งช่องนี้ | Database | PATCH ชื่อ | วิธีชำระเดิมคงอยู่ |
| 12 | เว็บใหม่กับ API เก่า | Browser | `/payment-methods` ตอบ 404 | บันทึกบิลได้ ไม่ส่งช่องใหม่ ไม่แสดงส่วนวิธีชำระ |
| 13 | ล้างข้อมูลและลบบัญชี | Database | `DELETE /me/data`, `DELETE /me` | ไม่เหลือวิธีชำระ |
| 14 | migration อัปเกรดและถอยกลับ | Database | ฐานที่ `1795881619000` | บิลและการจ่ายเดิมไม่เปลี่ยน |
| 15 | ตัวเลือกแม่แบบ ฟอร์ม กระเป๋า ตัวกรอง และยอด | Browser | 320, 375, 768, 1440 px, แป้นพิมพ์, reduced motion | ทำงานครบ ไม่เลื่อนข้าง |

**การออกแบบ** แม่แบบเป็นข้อมูลคงที่ใน `lib/templates.ts` มีเลขรุ่น วิธีชำระเป็นแถวของบัญชีใน `payment_methods` บิลชี้ด้วย `payment_method_id` ที่ว่างได้ ยอดตามวิธีชำระเรียก `forecastMonths` และ `agendaTotalsByCurrency` เดิมกับบิลแต่ละกลุ่ม จึงเป็นจำนวนเต็มและรวมเท่ายอดเดิมเสมอ เว็บส่ง `paymentMethodId` เฉพาะเมื่อค่าเปลี่ยน

**ผลตรวจ 26 ธันวาคม 2026**

| ชุด | ผล |
|---|---|
| Unit (`npm run test:unit`) | ผ่าน 388 |
| Types และ `npm run build` | ไม่มี error |
| BDD (`tests/bdd/templates-payment.feature` รวมในชุดเต็ม) | ผ่าน 61 scenarios |
| Integration บน PostgreSQL 16 | ผ่าน 169 |
| Account (`tests/account`) | ผ่าน 5 ข้อ ต่อเนื่อง 5 รอบ หลังแก้เทสต์ให้รอฟอร์มปิดก่อนเปลี่ยนหน้า เดิมเทสต์เปลี่ยนหน้าทันทีและยกเลิก POST เป็นครั้งคราว |
| Playwright ทั้งชุด desktop และ mobile | ผ่าน 299, ข้ามตามเงื่อนไข project 81, ไม่ผ่าน 2 คือ UX-05 ทั้งสอง project เพราะเทสต์เดิมคาดว่าแม่แบบมีราคา แก้เทสต์ให้ตรงกับ C-06 แล้วรัน `tracker.spec.ts` ซ้ำผ่าน 38 |

ใช้ PostgreSQL 16 ในเครื่องแทน container เพราะ Docker ไม่ได้เปิด ข้อความบนการ์ดทุกสีมี contrast อย่างน้อย 5.8:1

**ยังไม่ได้ตรวจ** เครื่องจริง iOS และ Android, โปรแกรมอ่านหน้าจอจริง (ตรวจชื่อและ role ผ่าน Playwright เท่านั้น), Safari และ Firefox, migration บนฐานที่ใช้งานจริง และ CI บน GitHub

<a id="thai-ui"></a>
**26 ธันวาคม 2026 · UI ภาษาไทยและระบบสลับภาษาไทย/อังกฤษ** ทำบน `feature/whatsubb-thai-ui` จาก `develop` และรวม `origin/develop` (`b7b44c8`) แล้ว ใช้ข้อมูลสังเคราะห์ทั้งหมด

| # | พฤติกรรม | ชั้น | ตัวอย่าง | ผลที่ต้องได้ |
|---|---|---|---|---|
| 1 | ครบทุกคีย์ทั้งไทยและอังกฤษ | Rules | สแกนทุกไฟล์ใน `lib/i18n/messages/*.ts` | คีย์ตรงกันทั้ง `en`/`th`, ไม่มีข้อความว่าง, arity ฟังก์ชันตรงกัน |
| 2 | ลำดับการเลือกภาษา | Rules | saved > browser (`th-TH`) > default (`en`) | ค่าที่บันทึกชนะเสมอ ภาษาเบราว์เซอร์ไทยเปิดไทยอัตโนมัติ |
| 3 | ปี พ.ศ. และตัวเลข 0–9 เท่านั้น | Rules + Browser | `2026-12-27`, `2027-01-03` | ไทยแสดง `27 ธ.ค. 2569`, `3 มกราคม 2570` ไม่มีเลขไทย `๐–๙` เก็บ/CSV ยังเป็น ISO ค.ศ. |
| 4 | ยอดเงินแยกสกุล | Rules + Browser | `41900 THB`, `999 USD` | ไทยแสดง `419.00 บาท` / `9.99 USD` อังกฤษแสดง `฿419.00` / `$9.99` |
| 5 | สลับภาษาทันทีไม่ล้างค่าที่กำลังพิมพ์ | Browser | หน้า `/login/` พิมพ์อีเมลและรหัสผ่านแล้วกดสลับภาษา | `<html lang>` เปลี่ยนทันที ค่าในช่องกรอกยังอยู่ครบ |
| 6 | ไม่กระพริบผิดภาษาและ First Paint ใกล้เคียงอังกฤษ | Browser | รีโหลดหน้า `/` ในภาษาไทย | ไม่เห็นหัวข้ออังกฤษก่อนเปลี่ยน (0 flash), median First Visible Paint ไทย 126.6 ms เทียบอังกฤษ 22.8 ms (+103.8 ms) |
| 7 | บันทึกภาษาผูกกับบัญชีข้ามอุปกรณ์ | Database + Browser | `PATCH /api/v1/me { locale: "th" }` แล้วเปิดจากอุปกรณ์ใหม่ | ค่า `accounts.locale` บันทึกลง PostgreSQL, ปฏิเสธค่าอื่น (400/CHECK), เครื่องใหม่เปิดเป็นไทยอัตโนมัติ |
| 8 | อีเมลยืนยัน รีเซ็ต และแจ้งเตือนตามภาษาบัญชี | Rules + Database | `locale: "th"` | หัวข้อและเนื้อหาอีเมลเป็นภาษาไทย แสดงปี พ.ศ. และตัวเลข 0–9 |
| 9 | migration อัปเกรดและถอยกลับ | Database | `1795881621000_account_locale.sql` ต่อจาก `1795881620000_payment_methods.sql` | อัปเกรด 22 migrations และ rollback ผ่านโดยข้อมูลเดิมไม่เปลี่ยน |
| 10 | การแสดงผลหลายขนาดจอและคีย์บอร์ด | Browser | 320, 375, 768, 1440 px ทั้งไทยและอังกฤษ | `scrollWidth <= innerWidth` ทุกหน้า, `LanguageSwitch` กดด้วยแป้นพิมพ์ได้, รองรับ `prefers-reduced-motion`, ฟอนต์ Noto Sans Thai ไม่ตัดสระ/วรรณยุกต์ |

**การออกแบบ** ฐาน i18n อยู่ใน `lib/i18n/` (`index.ts`, `format.ts`, `react.tsx`, `messages/*.ts`) ใช้ `LocaleProvider` ร่วมกับสคริปต์ก่อน paint (`LOCALE_BOOTSTRAP_SCRIPT`) เพื่อกันหน้ากระพริบผิดภาษาบน static export เพิ่มปุ่มสลับภาษาพร้อม thumb เลื่อนแบบ GPU (`components/language-switch.tsx`) บนหน้าแรก หน้าเข้าสู่ระบบ และหน้าบัญชี เพิ่มคอลัมน์ `accounts.locale` (`en` / `th` / `NULL`) ใน migration `1795881621000_account_locale.sql` คง `/terms/` และ `/privacy/` ไว้ตามร่างภาษาไทยเดิม

**ผลตรวจ 26 ธันวาคม 2026**

| ชุด | ผล |
|---|---|
| TypeScript (`npm run test:types`) | ผ่าน (0 errors) |
| Unit (`npm run test:unit`) | ผ่าน 32 ไฟล์ 404 กรณี (รวม `i18n.test.ts` 26 กรณี: ครบทุกคีย์, fallback เมื่อ API เก่าปฏิเสธ `locale`, ไม่มีข้อความ CSV, localized Feed/discovery/receipt error helpers และ `mail.test.ts` ไทย) |
| BDD (`npm run test:bdd`) | ผ่าน 61 scenarios, 402 steps |
| Production build (`unset NODE_ENV && npm run build`) | ผ่าน 14/14 static routes |
| Integration (`npm run test:integration -- --testTimeout=60000`) | ผ่าน 12 ไฟล์ 173 กรณีบน PostgreSQL 16 (รวม `feed.test.ts` 23/23 และ `subscription-discovery.test.ts` 22/22 ทดสอบประโยค API ภาษาไทย + `auth.test.ts` 10/10 ไม่พบ `57P01`) |
| Account (`npm run test:account`) | ผ่าน 2 ไฟล์ 5 กรณี (PostgreSQL 16 + NestJS + Chromium) |
| Playwright E2E (`npm run test:e2e`) | ผ่าน 317 กรณี (รวม `thai-ui.spec.ts` 16 กรณี, `release.spec.ts` 14 กรณี, `feed.spec.ts`, `templates.spec.ts`, `payment-methods.spec.ts`), ข้าม 81 ตามเงื่อนไข project, ล้ม 0 |
| Screenshot audit (320 / 375 / 768 / 1440 px) | ตรวจภาพจริงรวม 37 ภาพ (รวมหน้าจอ 375 px ภาษาไทยที่เพิ่มใหม่ 10 ภาพ: `bill-detail`, `split-bill`, `split-qr`, `review-center`, `review-notifications`, `receipt-scan`, `spaces`, `vehicle-form`, `feed-detail`, `install-guide`) ไม่พบ overflow, ไม่พบเลขไทย `๐–๙`, ไม่ตัดคำไทยในหัวข้อ, โลโก้ตัวอักษรใช้ sans-serif ชัด, แถบหัวหน้าแรก 375 px แสดงแถวเดียวพร้อมปุ่มสูงอย่างน้อย 44 px |

**รอบเก็บรายละเอียด (Polish round 26 ธันวาคม 2026)**
- ปรับปุ่มการกระทำไม่ให้ซ้ำกับป้ายสถานะ: ใช้ `บันทึกว่าจ่าย` บนปุ่มจ่ายบิล / รายละเอียดบิล / หารบิล (คง `จ่ายแล้ว` เป็นป้ายสถานะ), ใช้ `ทำเครื่องหมายว่าอ่าน` / `ทำเครื่องหมายอ่านทั้งหมด` ในศูนย์แจ้งเตือน
- ควบคุมการตัดคำไทยในหัวข้อใหญ่หน้าแรกและหน้าเข้าสู่ระบบด้วย phrase chunks (`<wbr>` + `.pulse-nowrap`) ไม่ให้ตัดคำกลางวลี (`รู้ล่วงหน้าว่าบิลไหน / จะถึงรอบจ่าย`) และเกลาคำบรรยายรองรวมถึงคำศัพท์เทคนิค (`เซสชัน`, `salt`, `แคช`, `OCR`, `Gmail sync`) เป็นภาษาไทยธรรมชาติ
- ลบประโยคกล่าวถึงการส่งออก CSV ออกจากข้อความภาษาในหน้าบัญชีทั้งภาษาไทยและอังกฤษ
- สลับลำดับฟอนต์ `html[lang="th"] .pulse-app` และ `.pulse-logo` ให้ `"Plus Jakarta Sans"` นำหน้า `"Noto Sans Thai Variable"` เพื่อให้อักษรละติน/ตัวเลข/โลโก้ตัวอักษร (`I` ของ `iCloud+`) คมแบบ sans-serif ขณะที่อักษรไทยยังใช้ `Noto Sans Thai Variable` เต็มรูปแบบ
- ปรับแถบหัวหน้าแรกที่ 375 px ให้เรียงแถวเดียวพร้อมพื้นที่สัมผัสอย่างน้อย 44 px และคงการตัดบรรทัดปลอดภัยที่ 320 px แม้ขยายตัวอักษร 200%
- เพิ่ม `postAuthWithLocaleFallback` ใน `lib/tracker-api.ts` สำหรับ `/auth/signup`, `/auth/resend-verification`, `/auth/forgot-password` เพื่อลองส่งซ้ำ 1 ครั้งโดยไม่แนบ `locale` เมื่อ API รุ่นเก่าปฏิเสธฟิลด์ที่ไม่รู้จักด้วย HTTP 400 (`Bad Request`) ระหว่าง deploy แยกฝั่ง พร้อม unit + E2E test
- แก้ `pg` error `57P01` ตอนปิด `auth.test.ts`: ติดตาม background `deliverCode` ใน `Identity` ด้วย `OnApplicationShutdown` ให้ `app.close()` รอจนส่งเมล/ลบโค้ดเสร็จ และรอปิด pg client ใน `pool.end()` ครบทุกตัวก่อน `db.stop()` (ยืนยันด้วยการรัน `auth.test.ts` 10/10 รอบผ่านสะอาด)
- ปรับข้อความที่ฝั่ง API สร้างเองทั้งหมดให้ตามภาษาของผู้ใช้ (`accounts.locale` และ header `X-WhatSubb-Locale` โดยคงการรองรับเว็บเก่า + API ใหม่): `FeedService` (`storyImpact`, `offerImpact`, `increase`, `what_if`, `why`, `conditions`, `reasons`, `compareBenefits`, `introLabel`), การแจ้งเตือนทั้ง 8 ประเภทใน `discovery-core.ts` / `discovery-service.ts` / `split-core.ts`, เหตุผลการจับคู่ใน `lib/discovery.ts`, และการแมป error code ของใบเสร็จ/Gmail/รอตรวจสอบไม่ให้หลุดข้อความอังกฤษในโหมดไทย คงเนื้อหาจากบทความต้นฉบับตามภาษาเดิมโดยไม่แปลอัตโนมัติ และติดป้าย `เนื้อหาต้นฉบับภาษาอังกฤษ` ในโหมดไทย
- แก้ race condition การย้ายโฟกัสใน `components/payment-methods.tsx` (`PaymentMethodPicker` หลังบันทึกการ์ดใหม่จาก `StackedDialog` และ `PaymentMethodsCard` หลังลบหรือยกเลิก/กด `Escape` บนแถบยืนยัน): แทนที่ `requestAnimationFrame` และ `addRef.current?.focus()` แบบเร่งด่วนด้วย state + `useEffect` ที่รอจน dialog/confirm panel ปิดและองค์ประกอบเป้าหมายอยู่ใน DOM แล้วจึงโฟกัสโดยไม่เพิ่ม sleep และไม่ลดความเข้มงวดของเทสต์ พิสูจน์ด้วย CPU slowdown 8× (`repro-focus-race.mjs`: ก่อนแก้ล้ม 6/6 → หลังแก้ผ่าน 6/6) และรัน `tests/e2e/payment-methods.spec.ts --repeat-each=20 --workers=4` ผ่าน **480/480** (รวม `test:types` 0 errors และ `test:unit` 404/404)

**ยังไม่ได้ตรวจ** เครื่องจริง iOS และ Android, Safari/Firefox จริง, โปรแกรมอ่านหน้าจอจริง (VoiceOver/NVDA — ตรวจผ่าน ARIA role/name และคีย์บอร์ดใน Playwright), การส่งอีเมลภาษาไทยผ่าน SMTP/Gmail จริง และ CI บน GitHub

<a id="manual-gmail-settings"></a>
### 27 ธันวาคม 2026 · TRK-08 / C-31, C-17, C-19

- เชื่อมหรือเชื่อม Gmail ใหม่แล้วรอให้ผู้ใช้กดค้นหา เลือก 90 วันหรือ 12 เดือนได้ทุกครั้ง และเลือกเฉพาะอีเมลใหม่ได้เมื่อเคยค้นหาแล้ว กลับจาก Google ไปยังจุดที่เริ่มเชื่อม
- ทดสอบ callback แบบเดิมและแบบใหม่ การกู้คิวหลังเชื่อมใหม่ การเปลี่ยนช่วงค้นหา และการไม่เปิด Google ถ้า API ยังเริ่มค้นหาเอง ปรับขั้นเตรียมข้อมูลเดิมให้กดค้นหาอย่างชัดเจนแทนการพึ่งงานอัตโนมัติหลังเชื่อม
- บัญชีมีทางลัด 7 หมวด แยกการลบข้อมูล ทดสอบคีย์บอร์ดและ Back / reload ที่ 320 px รวมลิงก์ #payment-methods, #email-sync และ ?gmail=connected
- ตรวจในเครื่องด้วย npm run test:unit -- gmail (21), npm run test:integration -- subscription-discovery (24), npm run test:bdd -- --tags @discovery (12 scenarios), npm run build และ npm run test:e2e -- account-navigation gmail-sync add-bill-overlay --workers=1 ใช้ข้อมูลจำลอง ไม่ได้เชื่อม Google จริง

**ตรวจ UX รอบสองและผลรวมบน feature/whatsubb-ux-polish**

- C-29, C-31 · ทดสอบโหลด Gmail และที่อยู่ส่งต่อไม่สำเร็จแล้วลองใหม่โดยไม่เขียนข้อมูล เปิดรอตรวจสอบจากผล Gmail และเปิดที่อยู่ส่งต่อจากกล่องว่างทั้งบนหน้าแรกและหน้าบัญชี
- C-22 · ตรวจคำว่า December และ Subscriptions ไม่ถูกตัดกลางคำ และปุ่มบนรายละเอียดบิลภาษาไทยอยู่ครบในกรอบที่ 320 px
- ตรวจ 19 หน้าหรือสถานะ ทั้งไทยและอังกฤษ ที่ 320, 390, 768 และ 1440 px ด้วยข้อมูลจำลอง รวมการตอบกลับช้าและ HTTP 503
- ผ่าน npm run test:types, npm run test:unit -- --maxWorkers=2 (404), npm run test:bdd (62 scenarios, 408 steps), npm run build, npm run test:integration -- --maxWorkers=1 (175 บน PostgreSQL), npm run test:account -- --maxWorkers=1 (5)
- Playwright ทั้งชุด 1 รอบ ผ่าน 336 ข้าม 84 ตามเงื่อนไขชุดทดสอบ ใช้ npm run test:e2e กับ --workers=2 และสำเนา config ชั่วคราวบนพอร์ต 45178 เพราะ 4173 มีผู้ใช้อยู่ ไม่ได้เปลี่ยน testDir หรือ project ที่ทดสอบ
- ยังไม่ได้ตรวจ Google หรืออีเมลจริง ระบบภายนอก อุปกรณ์จริง โปรแกรมอ่านหน้าจอจริง Safari, Firefox หรือเครือข่ายออฟไลน์เต็มรูปแบบ ควรอัปเดต API ก่อนเว็บ

---

<a id="gmail-recurring-evidence-2026-12-27"></a>
**27 ธันวาคม 2026 · แก้การค้นหาบิลสมาชิกใน Gmail ให้เปิดการ์ดเฉพาะบิลที่มีหลักฐานจ่ายซ้ำ และแปลเงื่อนไขการแชร์ของผู้ให้บริการเป็นภาษาไทย** ทำบน `feature/whatsubb-gmail-subs` จาก `develop` (`0f53fda`) และรวม `origin/develop` (`bb5460f`) แล้ว ใช้ชุดอีเมลสังเคราะห์ทั้งหมด ไม่ได้เข้าถึงกล่องจดหมายหรือข้อมูลโปรดักชันจริง

**สาเหตุที่จำลองได้ก่อนแก้ (`0f53fda`)**
- `SEARCH_TERMS` ใน `apps/api/src/discovery/discovery-service.ts` ค้นหา `"order"` และใบเสร็จทั่วไปทุกฉบับ, `classifyEmailEvent` นับทุกเมลที่มีคำว่าใบเสร็จและตัวเลขเงินใด ๆ เป็น `payment`, และ `ingestEvidence` เปิดการ์ดรอตรวจสอบให้ทุก `payment` โดยไม่ตรวจหลักฐานการจ่ายซ้ำ
- ตัวอ่านยอดเงินอ่านเฉพาะบรรทัดที่ขึ้นต้นด้วยป้ายยอดรวมและมีตัวเลขในบรรทัดเดียวกัน อีเมล HTML ที่แยกป้ายกับตัวเลขไว้คนละบรรทัดจึงได้ `ไม่ทราบราคา`
- ผลบนชุดอีเมลสังเคราะห์ 86 ฉบับ (42 ใบเสร็จซื้อครั้งเดียว + 44 บิลซ้ำ/ค่าบริการ) ก่อนปรับกฎรอบทั่วไป: ใบเสร็จซื้อครั้งเดียวเปิดการ์ดผิด 2/42 (ราคาผิด 8/42), บิลสมาชิกจริงพลาด 15/44 (ราคาผิด 2/44, รอบจ่ายผิด 5/44, วันต่ออายุผิด 4/44) → หลังปรับกฎ: การ์ดผิด **0/42**, บิลจริงที่พลาด **0/44**, ราคาที่พลาด **0/44**, รอบจ่ายผิด **0/44**, วันต่ออายุผิด **0/44** (และชุดตัวอย่างรีวิว 28 ฉบับ: การ์ดผิด **0/14**, บิลจริงที่พลาด **0/14**)

**การเปลี่ยนแปลง**
- `lib/email-evidence.ts` และ `lib/recurring-senders.ts`: ตัดฟุตเตอร์ เมนู ลิงก์ตั้งค่าการรับข่าวสาร/ปุ่มจัดการ (`Manage your membership`, `Manage your subscriptions`, `จัดการการสมัครรับข้อมูล`), แผนฟรี (`Membership plan: Basic (free)`), และโฆษณา/CTA (`Renew your subscription today`, `You saved ...`, `Become a member`, `สมัครเลย`, `ส่งฟรีตลอดเดือน`) ก่อนตรวจหลักฐานการจ่ายซ้ำ (`recurringSignal`); ใช้ข้อความบอกข้อเท็จจริงของการเรียกเก็บเงินรอบนี้, ช่วงวันให้บริการแบบสั้นและเต็มทั้งอังกฤษ-ไทย (`Nov 30 – Dec 30, 2026`, `Dec 15 – Jan 15, 2027`, `15 ธ.ค. – 15 ม.ค. 2570`) โดยแยกช่วงวันโรงแรม/ที่พัก/เช่ารถ/เที่ยวบิน/อีเวนต์/ประกันสินค้าออก, สัญญาณผู้ส่งที่เป็นบริการรายเดือนล้วนจากแค็ตตาล็อกแม่แบบและโลโก้ของแอป (`lib/templates.ts`, `lib/bill-logos.ts`) โดยไม่รวมร้านขายผสม, อ่านยอดรวมจากบรรทัดติดกันของอีเมล HTML และไม่เดาเมื่อมียอดขัดแย้งกัน
- `lib/discovery.ts` (`detectRecurringPattern`): ตรวจรูปแบบการจ่ายซ้ำตามช่วงเวลาสม่ำเสมอและยอดเงินใกล้เคียงกัน (ปฏิเสธใบเสร็จเรียกรถ/ซื้อของที่วันและราคาไม่สม่ำเสมอ)
- `apps/api/src/discovery/discovery-core.ts` & `discovery-service.ts`: ตัด `"order"` ออกจาก `GMAIL_SEARCH_TERMS` และเพิ่มคำบิล/สมาชิกไทย-อังกฤษ; ใบเสร็จ Gmail ที่ยังไม่มีหลักฐานจ่ายซ้ำเก็บไว้เงียบ ๆ ใน `detection_sources` (`candidate_id = NULL`, ไม่นับในป้ายแจ้งเตือน/รายการรอตรวจสอบ/ยอดพบใน Gmail) และเปิดการ์ดเมื่อมีรูปแบบจ่ายซ้ำในภายหลัง; คงพฤติกรรมเชื่อมต่อ/เชื่อมใหม่แล้วรอผู้ใช้กดค้นหาของ `origin/develop` (`last_synced_at = NULL`, reconnect guards, page-token resume) ร่วมกับการสแกนซ้ำครั้งเดียวเมื่อผู้ใช้เริ่มค้นหาสำหรับบัญชี `rules_version = 1`
- Migration `1795881622000_gmail_recurring_evidence.sql` (additive ปลอดภัยขณะ API รุ่นเก่ายังทำงาน): เพิ่ม `detection_sources.parser_version`, `email_accounts.rules_version` และ `subscription_candidates.rules_version` (ค่าเริ่มต้น `1`); ล้างการ์ด Gmail เดิมที่ยังไม่ได้ตัดสินใจและไม่มีหลักฐานจ่ายซ้ำอัตโนมัติทันทีเมื่อผู้ใช้เปิดดู (ไม่แตะการ์ดที่ตัดสินใจแล้ว, การ์ด OCR, การ์ดเปลี่ยนราคา หรือการ์ดที่มีหลักฐานจ่ายซ้ำ) และอ่านอีเมล Gmail เดิมซ้ำ 1 ครั้งเมื่อผู้ใช้เริ่มค้นหาครั้งถัดไปเพื่ออัปเกรดเป็นกฎรุ่น 2
- คอมมิตแยกส่วนภาษา (`lib/i18n/messages/sharing-rules.ts`, `lib/sharing-rules.ts`, `components/bill-split.tsx`): แปลข้อความเงื่อนไขการแชร์ของ Netflix, Spotify, YouTube และ Apple/iCloud+ เป็นภาษาไทยผ่านระบบ i18n เดิม โดยคงชื่อแหล่งอ้างอิงและลิงก์ทางการไว้ตามเดิม

**ผลตรวจ 27 ธันวาคม 2026 (หลังรวม `origin/develop` `bb5460f` และปรับกฎรอบที่ 3)**

- **รอบที่ 3–4 (กฎทั่วไปเพิ่มเติมบน `lib/email-evidence.ts` และ `lib/recurring-senders.ts`)**: ตัดบรรทัดราคาต่อรอบที่ต่างจากยอดที่จ่ายจริง (เผื่อภาษี/จำนวนที่นั่ง) และคำโฆษณา/ข้อเสนอ (`from`, `or get`, `or try`, `สมัคร ...`) ออกจากการนับหลักฐาน; ใช้ตัวอ่านยอดรวมเดียวกับ `classifyEmailEvent` (รองรับ `GRAND TOTAL (THB)\n380.00` และ `ยอดสุทธิ` / `Your total for this transaction`), รองรับวันที่/ช่วงวันแบบ `DD-MON-YYYY` (`01-DEC-2026 to 31-DEC-2026`), เพิ่ม `hotstar.com` ในผู้ส่งรายเดือน, รองรับการต่ออายุโดเมน/บริการรายปี (`domain renewal`, `1 year`, `Expires ...`), ใส่ชื่อผู้ให้บริการนำหน้าชื่อแผนทั่วไป (`Notion Plus`, `Figma Professional`), ใช้ชื่อผู้ให้บริการเมื่อรายการ Stripe เป็นหน่วยที่นั่ง/ผู้ใช้/ส่วนเสริมที่ไม่ใช่ชื่อสินค้า (`Full seat (Professional)` → `Figma`), อ่านยอดเดี่ยวที่ไม่มีป้ายรวมเมื่อทั้งอีเมลมีเพียง 1 ยอดที่ไม่ซ้ำกัน, และแยกวัน/เดือนในวันที่ตัวเลข `a/b/YYYY` (ทั้งคู่ ≤ 12) จากหลักฐานในอีเมล (วันที่อื่นที่มีเลข > 12, วันรับเมล, รอบจ่าย) โดยปล่อยว่างแทนการเดาเมื่อยังคลุมเครือ และใช้รูปแบบวันนำหน้าเป็นค่าเริ่มต้นสำหรับผู้ส่งไทยหรือสกุลเงิน THB
- ผลบนชุดตัวอย่างรีวิวที่ 3 (`review-samples-3.mts`, 17 ฉบับ): ก่อนแก้ผิด **2/8**, พลาด **3/9** → หลังแก้ผิด **0/8**, พลาด **0/9**; ชุดตัวอย่างรีวิวที่ 4 (`review-samples-4.mts`, 12 ฉบับ): ผิด **0/6**, พลาด **0/6**, วันต่ออายุ Dropbox USD `2027-12-05`, ชื่อ Figma `Figma` (คงชุดที่ 1 และ 2 ที่ผิด 0/14 พลาด 0/14 และชุด 86 ฉบับที่ผิด 0/42 พลาด 0/44)
- ผลบนชุดอีเมลใหม่ 30 ฉบับที่เขียนก่อนแก้ (`eval-30-round3.mts`, 15 ซื้อครั้งเดียว + 15 บิลซ้ำ): รอบแรกผิด **5/15**, พลาด **8/15**, ยอดผิด **10/30**, ชื่อผิด **2/15**, รอบจ่ายผิด **6/15** → รอบสุดท้ายผิด **0/15**, พลาด **0/15**, ยอดผิด **0/30**, ชื่อผิด **0/15**, รอบจ่ายผิด **0/15**

| ชุด | ผล |
|---|---|
| TypeScript (`npm run test:types`) | ผ่าน (0 errors) |
| Unit (`npm run test:unit`) | ผ่าน 32 ไฟล์ 540 กรณี (รวม `email-evidence.test.ts` 137 กรณี ครอบคลุมชุดเมล 86 + 30 ฉบับ, วันที่ตัวเลขกำกวม และรายการที่นั่ง Stripe, `discovery.test.ts` 23 กรณี, `splits.test.ts` 29 กรณี, `i18n.test.ts` 27 กรณี) |
| BDD (`npm run test:bdd`) | ผ่าน 66 scenarios, 450 steps (รวมฉากภาษาไทยเพิ่ม 4 ฉากใน `subscription-discovery.feature` และฉากรอผู้ใช้เลือกช่วงค้นหาจาก `origin/develop`) |
| Production build (`unset NODE_ENV && npm run build`) | ผ่าน (14/14 static pages) |
| Integration (`subscription-discovery.test.ts` ล่าสุด; เต็มชุด 12 ไฟล์ที่ `9a658da`) | `subscription-discovery.test.ts` ผ่าน 27/27 บน PostgreSQL 16 (เต็มชุด 12 ไฟล์ 179/179 ที่ `9a658da`) |
| Playwright E2E (`gmail-sync.spec.ts` + `review-center.spec.ts` ที่ `c3f766a`; เต็มชุดที่ `9a658da`) | `gmail-sync` + `review-center` ผ่าน 25 กรณี (ข้าม 7, ล้ม 0); เต็มชุดที่ `9a658da` ผ่าน 337 กรณี (ข้าม 85, ล้ม 0) |

**ยังไม่ได้ตรวจ** กล่องจดหมาย Gmail และข้อมูลโปรดักชันจริง (ใช้เฉพาะอีเมลสังเคราะห์ทั้งหมด), เครื่องจริง iOS/Android, Safari/Firefox จริง และ CI บน GitHub

<a id="daily-journeys"></a>
### 27 ธันวาคม 2026 · การใช้งานประจำวันบนมือถือและเดสก์ท็อป

| ขอบเขต | จุดตรวจ |
|---|---|
| C-22 หน้าแรก | วันที่ 17 ธ.ค. ยอดที่เหลือในเดือนนี้ 20,767 บาทตรงกับ forecast ค่าเฉลี่ย 4,191 บาท ยอดเกินกำหนด 1,250 บาทแยกออกมา สลับสกุลเงินได้ และบิลถัดไปบอกเวลาที่เหลือ |
| TRK-08 รอตรวจสอบ | เลือก 8 จาก 10 รายการที่ข้อมูลพร้อม ล้างที่เลือกได้ ไม่เขียนข้อมูลจนกว่าจะกดยืนยันที่หน้าสรุป แจ้งผลและคืนโฟกัส จำกัดที่ 50 รายการต่อครั้ง |
| C-01 รายละเอียดบิล | รายชื่อที่ยังไม่จ่ายแยกรอบนี้กับรอบก่อน ตัดคนที่จ่ายแล้วหรือข้ามออก และตรวจหลังย้อนรายการจ่าย |
| C-20 การแจ้งเตือน | หลังบันทึกบิลที่มีวันครบกำหนด ตรวจระยะเวลาแจ้งเตือนหรือทางลัดไปเปิดการแจ้งเตือนที่บัญชี |
| C-17 บัญชี | แถบเมนูแสดงหมวดตามตำแหน่งที่เลื่อนโดยไม่เปลี่ยน URL ตรวจด้วยคีย์บอร์ดและ Back |
| C-01, O-07, TRK-08 จอ 320 px | ตัวอย่างชื่อบิลอยู่ครบ เห็นตัวกรองฟีดทั้งหมด และแท็บแสดงจำนวนที่รอตรวจสอบพร้อมชื่อ |

ตรวจในเครื่องที่ `775af6c` หลังรวม `origin/develop` ที่ `929ab5c` ใช้ข้อมูลจำลองและรันทีละชุด

- `npm run test:types`, `npm run test:unit -- --maxWorkers=2` (540), `npm run test:bdd` (66 scenarios, 450 steps) และ `npm run build` ผ่าน
- `npm run test:integration -- --maxWorkers=1` ผ่าน 179 รายการบน PostgreSQL และ `npm run test:account -- --maxWorkers=1` ผ่าน 5 รายการ มีคำเตือนจาก pg เรื่องเรียก query ซ้อนบน client เดียวกัน
- `npm run test:e2e` ทั้งชุดผ่าน 354 รายการ ข้ามตามเงื่อนไข 86 รายการ ใช้ Playwright สอง workers และสำเนา config สำหรับพอร์ต 45178 ตรวจหน้าจอด้วย Chrome ภาษาไทยและอังกฤษ ไม่ได้ทดสอบการส่งอีเมลจริง เครื่องมือถือจริง หรือโปรแกรมอ่านหน้าจอ

**C-22 · ตรวจข้อความและยอดประมาณบนหน้าแรกหลังทบทวน**

- เปลี่ยนข้อความที่คาดหวังใน `tracker.spec.ts` เพราะ “ที่เหลือในเดือนนี้” อาจเข้าใจว่าเป็นเงินที่ยังใช้ได้ หน้าแรกและคาดการณ์ 12 เดือนใช้ข้อความเดียวกันว่า “ยังต้องจ่ายเดือนนี้” หรือ “Left to pay this month” ยอดเกินกำหนดแสดงแยกต่างหาก
- `home.spec.ts` ตรวจที่ 320 และ 390 px ทั้งไทยและอังกฤษ สลับ THB และ USD แล้วหัวข้อและยอดทั้งสองจุดตรงกัน บิลยอดไม่คงที่มีข้อความประมาณเพียงครั้งเดียว รวมกรณีที่เริ่มเก็บเงินวันสิ้นสุดทดลองใช้ ตรวจคำอธิบายที่เทคโนโลยีช่วยเหลืออ่านได้ และช่องว่างระหว่างป้ายสิ้นสุดทดลองใช้กับราคาอย่างน้อย 6 px
- ผ่าน types, build, unit 540 รายการ, BDD 66 scenarios และ Playwright 114 รายการจาก home, journeys, tracker, thai-ui, schedule-strip และ ux-motion-loading รอบแก้ข้อความนี้ไม่ได้รัน Playwright ทั้งชุดซ้ำ
