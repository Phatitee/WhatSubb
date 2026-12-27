// Retakes docs/report/screenshots from a local app, with synthetic data only.
// The report is in Thai, so the app is opened in Thai; only 25-english shows the English UI.
// Run it through screenshots.sh, which prepares the database, the Feed fixtures and the app.
import { chromium } from "playwright-core";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const base = process.env.BASE_URL ?? "http://127.0.0.1:3917";
const out = fileURLToPath(new URL("../screenshots", import.meta.url));
const outbox = process.env.MAIL_OUTBOX_DIR;
if (!outbox) throw new Error("Set MAIL_OUTBOX_DIR to the app's outbox");
const email = "demo@example.com";
const password = "Synthetic-Pass-123";

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 1,
  locale: "th-TH",
  timezoneId: "Asia/Bangkok",
  reducedMotion: "reduce",
});
const page = await context.newPage();
const shot = async (name, opts = {}) => {
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${out}/${name}.png`, ...opts });
  console.log("shot", name);
};
const go = async (path) => {
  await page.goto(base + path, { waitUntil: "networkidle" });
};

await go("/");
await shot("01-landing");
await go("/signup/");
await shot("02-signup");
await page.getByLabel("ชื่อที่แสดง").fill("ผู้ใช้ตัวอย่าง");
await page.getByLabel("อีเมล").fill(email);
await page.getByLabel(/^รหัสผ่าน/).fill(password);
await page.getByRole("checkbox").check();
rmSync(outbox, { recursive: true, force: true });
await page.getByRole("button", { name: "สร้างบัญชีใหม่" }).click();
await page.getByLabel("รหัสยืนยัน 6 หลัก").waitFor();
let code;
for (let i = 0; i < 40 && !code; i++) {
  await page.waitForTimeout(250);
  try {
    for (const f of readdirSync(outbox).filter((n) => n.endsWith(".json"))) code = JSON.parse(readFileSync(`${outbox}/${f}`, "utf8")).text.match(/\b\d{6}\b/)?.[0] ?? code;
  } catch {}
}
await page.getByLabel("รหัสยืนยัน 6 หลัก").fill(code);
await page.getByRole("button", { name: "ยืนยันและเข้าสู่ระบบ" }).click();
await page.waitForURL("**/app/**");
await page.waitForLoadState("networkidle");

// ---- synthetic data through the same-origin API
const api = (method, path, body, headers = {}) =>
  page.evaluate(
    async ([method, path, body, headers]) => {
      const res = await fetch("/api/v1" + path, {
        method,
        headers: { "content-type": "application/json", ...headers },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`${method} ${path} ${res.status} ${text}`);
      return text ? JSON.parse(text) : null;
    },
    [method, path, body, headers],
  );
const day = (offset) => {
  const d = new Date(Date.now() + offset * 86400000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(d);
};
const car = await api("POST", "/vehicles", { name: "รถตัวอย่าง", registration: "TEST-1234", makeModel: "Example Sedan" });
const carId = car.id ?? car.vehicle.id;
const space = await api("POST", "/spaces", { name: "ที่ทำงาน" });
const spaceId = space.id ?? space.space.id;
const method = async (m) => (await api("POST", "/payment-methods", { kind: "card", issuer: null, last4: null, ...m })).id;
const card = await method({ label: "บัตรใช้ประจำ", issuer: "ธนาคารตัวอย่าง", last4: "1234", color: "forest" });
const wallet = await method({ kind: "wallet", label: "วอลเล็ตตัวอย่าง", color: "ocean" });
const bank = await method({ kind: "bank", label: "บัญชีเงินเดือน", issuer: "ธนาคารตัวอย่าง", last4: "5678", color: "violet" });
const bill = (b) => api("POST", "/subscriptions", { currency: "THB", nextBillingDateSource: "user-confirmed", ...b });
await bill({ name: "Netflix", amountInMinorUnits: 41900, cycle: "monthly", nextBillingDate: day(2), category: "subscription", logo: "si:netflix", paymentMethodId: card });
await bill({ name: "Spotify Premium", amountInMinorUnits: 13900, cycle: "monthly", nextBillingDate: day(9), category: "subscription", logo: "si:spotify", paymentMethodId: wallet });
await bill({ name: "Notion", amountInMinorUnits: 1000, currency: "USD", cycle: "monthly", nextBillingDate: day(12), category: "subscription", logo: "si:notion", space: spaceId, paymentMethodId: card });
await bill({ name: "ค่าไฟ", amountInMinorUnits: 125000, cycle: "variable", variableRecentAmounts: [118000, 131000, 126000], nextBillingDate: day(5), category: "home_utilities", space: "home", paymentMethodId: bank });
await bill({ name: "ผ่อนมือถือ", amountInMinorUnits: 150000, cycle: "installments", installmentsTotal: 10, installmentsPaid: 3, nextBillingDate: day(18), category: "installment", paymentMethodId: card });
await bill({ name: "ภาษีรถประจำปี", amountInMinorUnits: 165000, cycle: "annual", nextBillingDate: day(40), category: "vehicle", vehicleId: carId, vehicleRenewalType: "annual_tax" });
await bill({ name: "พ.ร.บ. รถ", amountInMinorUnits: 64500, cycle: "annual", nextBillingDate: day(-3), category: "vehicle", vehicleId: carId, vehicleRenewalType: "compulsory_insurance" });
// A fictional service from the Feed fixtures whose price went up between two payments.
const stream = await bill({ name: "Streambox", amountInMinorUnits: 41900, cycle: "monthly", nextBillingDate: day(-49), category: "subscription" });
const streamId = stream.id;
for (const amountInMinorUnits of [41900, 45900])
  await api("POST", `/subscriptions/${streamId}/payments`, { paidOn: day(-1), amountInMinorUnits }, { "Idempotency-Key": crypto.randomUUID() });
const { version } = (await api("GET", "/subscriptions")).find((b) => b.id === streamId);
await api("PATCH", `/subscriptions/${streamId}`, { amountInMinorUnits: 45900 }, { "If-Match": `"${version}"` });

await go("/app/");
await shot("05-schedule");
await page.getByRole("region", { name: "แยกตามวิธีชำระเงิน" }).evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 110));
await shot("22-by-method");
await go("/app/bills/");
await shot("07-bills");
await go("/app/calendar/");
await shot("08-calendar");
await go("/app/account/");
await shot("09-account");
const methods = page.locator("#payment-methods");
await methods.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 110));
await methods.getByRole("button", { name: "เพิ่มวิธีชำระเงิน" }).click();
await page.getByRole("dialog", { name: "เพิ่มวิธีชำระเงิน" }).waitFor();
await shot("24-payment-method");
await page.keyboard.press("Escape");

await go("/app/bills/");
await page.getByRole("button", { name: "เพิ่มบิล" }).first().click();
await page.getByRole("dialog", { name: "เพิ่มบิล" }).waitFor();
await shot("10-add-chooser");
await page.getByRole("button", { name: /^เลือกจากแม่แบบ/ }).click();
await page.getByRole("dialog", { name: "เลือกแม่แบบเพิ่มบิล" }).waitFor();
await shot("23-templates");
await go("/app/bills/");
await page.getByRole("button", { name: "เพิ่มบิล" }).first().click();
await page.getByRole("button", { name: /^เพิ่มด้วยตนเอง/ }).click();
await page.getByRole("dialog", { name: "เพิ่มด้วยตนเอง" }).waitFor();
await shot("11-add-manually");

await go("/app/bills/");
await page.getByText("Netflix").first().click();
await shot("12-bill-detail");

// vehicles view
await go("/app/bills/?space=vehicles");
await shot("13-vehicles");

await go("/app/feed/");
await shot("16-feed");
await go(`/app/feed/?scenario=${streamId}`);
await page.getByLabel(/^ราคาใหม่/).fill("399");
await page.getByRole("button", { name: "อัปเดตผลจำลอง" }).click();
await page.waitForTimeout(600);
await page.evaluate(() => window.scrollTo(0, 0));
await shot("18-what-if", { fullPage: true });

// receipt review from a synthetic document read by the local fake OCR
await api("POST", "/receipt-ocr/consent", { accepted: true });
const receipt = [
  "%PDF-1.4",
  "1 0 obj << /Type /Catalog >> endobj",
  "%WHATSUBB_DOC_TEXT_START",
  "Receipt",
  "Service: Example Cloud Storage",
  "Total: THB 99.00",
  `Paid date: ${day(-1)}`,
  "Billed monthly",
  `Next billing date: ${day(29)}`,
  "WHATSUBB_DOC_TEXT_END",
  "%%EOF",
].join("\n");
await api("POST", "/documents", { filename: "example-receipt.pdf", contentBase64: Buffer.from(receipt).toString("base64"), runOcr: true });
await page.waitForTimeout(2500);
await go("/app/?action=review");
await shot("14-review");

// phone widths
await page.setViewportSize({ width: 390, height: 844 });
await go("/app/");
await shot("15-mobile-schedule");

// splitting a bill with friends: made-up names and an e-wallet ID of zeros, so the QR pays nobody
await page.setViewportSize({ width: 1280, height: 1000 });
await go("/app/bills/");
await page.getByText("Netflix").first().click();
const split = page.getByRole("region", { name: "หารบิลกับเพื่อน" });
await split.getByRole("button", { name: "หารบิลนี้" }).click();
for (const [i, name] of ["นก", "พลอย", "ต้น"].entries()) {
  if (i) await page.getByRole("button", { name: "เพิ่มเพื่อน" }).click();
  await page.getByLabel(`ชื่อเพื่อนคนที่ ${i + 1}`).fill(name);
}
await shot("19-split-setup");
await page.getByRole("button", { name: "บันทึกการหาร" }).click();
await split.getByRole("button", { name: /^แสดง QR สำหรับ นก/ }).click();
await page.getByLabel("รหัส E-Wallet", { exact: true }).check();
await page.getByLabel("รหัส E-Wallet 15 หลัก").fill("000000000000000");
await page.getByLabel("ชื่อที่แสดงคู่กับ QR").fill("ผู้ใช้ตัวอย่าง");
await page.getByRole("button", { name: "บันทึก", exact: true }).click();
const qr = page.getByRole("dialog", { name: "QR สำหรับ นก" });
await qr.getByRole("img").waitFor();
await shot("21-split-qr");
await qr.getByRole("button", { name: "ปิด" }).click();
await split.getByRole("button", { name: /^บันทึกว่า นก/ }).click();
await split.scrollIntoViewIfNeeded();
await shot("20-split-card");

// the one English example: the same Account page after switching the language
await page.setViewportSize({ width: 1280, height: 800 });
await go("/app/account/");
await page.getByRole("button", { name: "English" }).click();
await page.getByRole("heading", { name: "Account" }).first().waitFor();
await shot("25-english");
await page.getByRole("button", { name: "ไทย" }).click();
await page.waitForTimeout(500);

await context.clearCookies();
await go("/login/");
await shot("17-login");
await browser.close();
