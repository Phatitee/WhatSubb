import { defineCatalog } from "../index";

export const landingCatalog = defineCatalog({
  en: {
    homeLabel: "WhatSubb home",
    primaryNav: "Primary",
    footerNav: "Footer links",
    navHow: "How it works",
    navFeatures: "Features",
    navPrivacy: "Privacy",
    signIn: "Sign in",
    getStarted: "Get started",
    eyebrow: "WHATSUBB WEB TRACKER",
    heroTitleBefore: "See what’s ",
    heroTitleEm: "due next",
    heroLead:
      "Track bills and monthly averages separately in THB and USD, without linking a bank account.",
    getStartedFree: "Get started free",
    tryDemo: "Try demo",
    heroTrust: "Email code or Google sign-in · Mobile & desktop web",
    howEyebrow: "How it works",
    howTitleLine1: "Start in 3 simple steps,",
    howTitleLine2: "from first bill to monthly clarity",
    howLead:
      "No bank connections or complex statement imports. Add only the bills you want to track and see your numbers immediately.",
    steps: [
      {
        number: "01",
        title: "Sign up and verify your email",
        detail:
          "Create an account with your email and password, or continue with Google. Verify one 6-digit code and you are ready to go.",
      },
      {
        number: "02",
        title: "Add your services and billing cycles",
        detail:
          "Enter the service name, amount per cycle in THB or USD, pick monthly or annual billing, and set the next billing date.",
      },
      {
        number: "03",
        title: "See monthly averages and next due dates",
        detail:
          "Annual bills are averaged into monthly totals per currency, with upcoming charges sorted in one account across every device.",
      },
    ],
    featuresEyebrow: "Features",
    featuresTitle: "Built for real bills in everyday life",
    featuresLead:
      "Start with an accurate, clutter-free tracker today—plus new capabilities rolling out on our roadmap.",
    badgeAvailable: "Available now",
    badgeComingSoon: "Coming soon",
    features: [
      {
        title: "Monthly averages separated by THB and USD",
        detail:
          "Calculates monthly and annual bills accurately in minor units without mixing different currencies together.",
        comingSoon: false,
      },
      {
        title: "Upcoming bills sorted by due date",
        detail:
          "Spot the next charges hitting your account first and catch anything past due right away.",
        comingSoon: false,
      },
      {
        title: "One account across every device",
        detail:
          "Syncs your bills in the cloud with conflict protection across mobile and desktop web.",
        comingSoon: false,
      },
      {
        title: "Add, edit, and remove bills anytime",
        detail:
          "Supports monthly and annual cycles so you can update amounts or due dates whenever plans change.",
        comingSoon: false,
      },
      {
        title: "Vehicle costs: tax, compulsory insurance & inspection",
        detail:
          "Keep annual car expenses for each vehicle right alongside your regular subscriptions.",
        comingSoon: true,
      },
      {
        title: "Email reminders before each due date",
        detail:
          "Get timely reminders in your time zone so you never miss a cancellation window or card charge.",
        comingSoon: true,
      },
      {
        title: "12-month forecast and spending calendar",
        detail:
          "Spot heavy billing months early with clear breakdowns by category and schedule.",
        comingSoon: true,
      },
      {
        title: "Forward receipts and review with AI",
        detail:
          "Forward receipt emails so WhatSubb extracts the service and amount, always with your review before saving.",
        comingSoon: true,
      },
    ],
    privacyTitle: "Privacy comes first",
    privacyLead:
      "WhatSubb stores only the data needed to show your recurring bills. We never ask for bank passwords, never pull credit card details, and never sell your information.",
    readPrivacy: "Read Privacy Policy",
    termsOfService: "Terms of Service",
    privacyPolicy: "Privacy Policy",
    privacyCommitments: [
      {
        title: "Strict per-account isolation",
        detail:
          "Every bill belongs exclusively to your verified email account and is accessed through secure sessions.",
      },
      {
        title: "Encrypted passwords no one can read",
        detail:
          "Passwords are never stored in plain text, protected with per-account salts and brute-force limits.",
      },
      {
        title: "You stay in full control",
        detail:
          "Add, edit, or delete bills anytime and sign out of unused devices immediately.",
      },
    ],
    closingBadge: "Free to start",
    closingTitle: "Know every bill before it hits",
    closingLead:
      "Create your account in seconds and gather every recurring service you pay for into one calm schedule.",
    createFreeAccount: "Create free account",
    demo: {
      ariaLabel: "Interactive monthly schedule preview",
      monthlyAvgLabel: "Monthly average · THB",
      examplePill: "Example",
      activeBills: "Active bills:",
      nextUp: "Next up:",
      addYoutube: "Try adding YouTube",
      removeYoutube: "Remove YouTube",
      upcomingSchedule: "Upcoming schedule",
      tomorrow: "Tomorrow",
    },
    annual: {
      label: "Try converting an annual bill",
      sub: "Enter any yearly charge to see its exact monthly average.",
      unit: "THB / yr",
      perMonth: "/mo",
      invalid: "Enter a valid amount",
      announce: (formatted: string) => `Monthly average ${formatted} per month`,
    },
  },
  th: {
    homeLabel: "หน้าแรก WhatSubb",
    primaryNav: "เมนูหลัก",
    footerNav: "ลิงก์ส่วนท้าย",
    navHow: "วิธีใช้งาน",
    navFeatures: "ความสามารถ",
    navPrivacy: "ความเป็นส่วนตัว",
    signIn: "เข้าสู่ระบบ",
    getStarted: "เริ่มใช้งาน",
    eyebrow: "WHATSUBB ตัวช่วยติดตามบิล",
    heroTitleBefore: "รู้ล่วงหน้าว่า",
    heroTitleEm: "บิลไหน|จะถึงรอบจ่าย",
    heroLead:
      "รวมบิลและค่าสมาชิกทั้งหมดไว้ในที่เดียว เห็นยอดเฉลี่ยต่อเดือนแยกบาทและ USD ชัดเจน โดยไม่ต้องผูกบัญชีธนาคาร",
    getStartedFree: "เริ่มใช้งานฟรี",
    tryDemo: "ลองเล่นตัวอย่าง",
    heroTrust: "เข้าสู่ระบบด้วยรหัสอีเมลหรือ Google · ใช้งานได้ทั้งมือถือและคอมพิวเตอร์",
    howEyebrow: "วิธีใช้งาน",
    howTitleLine1: "เริ่มต้นง่ายๆ |ใน 3 ขั้นตอน",
    howTitleLine2: "จากบิลแรก|สู่ภาพรวมรายเดือน|ที่ชัดเจน",
    howLead:
      "ไม่ต้องเชื่อมธนาคารหรืออัปโหลดสเตตเมนต์ที่ยุ่งยาก เลือกเพิ่มเฉพาะบิลที่อยากติดตามแล้วเห็นตัวเลขทันที",
    steps: [
      {
        number: "01",
        title: "สมัครและยืนยันอีเมล",
        detail:
          "สร้างบัญชีด้วยอีเมลและรหัสผ่าน หรือเข้าสู่ระบบด้วย Google ยืนยันรหัส 6 หลักครั้งเดียวก็พร้อมใช้",
      },
      {
        number: "02",
        title: "เพิ่มบริการและรอบการจ่าย",
        detail:
          "กรอกชื่อบริการ ยอดต่อรอบเป็นบาทหรือดอลลาร์ เลือกรอบจ่ายรายเดือนหรือรายปี และระบุวันครบกำหนดถัดไป",
      },
      {
        number: "03",
        title: "เห็นยอดเฉลี่ยต่อเดือนและวันครบกำหนด",
        detail:
          "บิลรายปีถูกเฉลี่ยเป็นรายเดือนแยกตามสกุลเงิน พร้อมเรียงรายการใกล้ครบกำหนดในบัญชีเดียวทุกอุปกรณ์",
      },
    ],
    featuresEyebrow: "ความสามารถ",
    featuresTitle: "ออกแบบมาเพื่อ|บิลจริง|ในชีวิตประจำวัน",
    featuresLead:
      "เริ่มต้นด้วยระบบติดตามบิลที่แม่นยำและสบายตา พร้อมฟีเจอร์ใหม่ที่ทยอยเปิดใช้ตามแผนพัฒนา",
    badgeAvailable: "พร้อมใช้งาน",
    badgeComingSoon: "เร็วๆ นี้",
    features: [
      {
        title: "ยอดเฉลี่ยต่อเดือนแยกบาทและ USD ชัดเจน",
        detail:
          "คำนวณบิลรายเดือนและรายปีด้วยหน่วยสตางค์อย่างแม่นยำ ไม่นำต่างสกุลเงินมารวมปนกัน",
        comingSoon: false,
      },
      {
        title: "เรียงบิลใกล้ครบกำหนดตามวันที่",
        detail:
          "เห็นรายการที่จะถูกตัดเงินก่อนใคร และรู้ทันทีหากมีบิลไหนเกินกำหนดจ่าย",
        comingSoon: false,
      },
      {
        title: "บัญชีเดียวใช้งานได้ทุกเครื่อง",
        detail:
          "เก็บข้อมูลบนคลาวด์และอัปเดตตรงกันทุกเครื่อง พร้อมป้องกันการแก้ไขทับกันทั้งมือถือและคอมพิวเตอร์",
        comingSoon: false,
      },
      {
        title: "เพิ่ม แก้ไข และลบบิลได้ทุกเมื่อ",
        detail:
          "รองรับทั้งรอบรายเดือน รายปี และรอบอื่นๆ ปรับยอดหรือวันครบกำหนดได้ทันทีเมื่อเปลี่ยนแพ็กเกจ",
        comingSoon: false,
      },
      {
        title: "ค่าใช้จ่ายรถ: ภาษี พ.ร.บ. และตรวจสภาพ (ตรอ.)",
        detail:
          "เก็บกำหนดต่ออายุประจำปีของรถแต่ละคันไว้คู่กับบิลสมาชิกประจำวัน",
        comingSoon: true,
      },
      {
        title: "อีเมลแจ้งเตือนก่อนวันครบกำหนด",
        detail:
          "รับการแจ้งเตือนตรงเวลาตามเขตเวลาของคุณ ไม่พลาดช่วงยกเลิกทดลองใช้หรือวันตัดบัตร",
        comingSoon: true,
      },
      {
        title: "คาดการณ์ 12 เดือนและปฏิทินค่าใช้จ่าย",
        detail:
          "เห็นเดือนที่ยอดสูงล่วงหน้า พร้อมสรุปแยกตามหมวดหมู่และตารางรายเดือน",
        comingSoon: true,
      },
      {
        title: "ส่งต่อใบเสร็จให้ AI ช่วยอ่านก่อนบันทึก",
        detail:
          "ส่งต่ออีเมลใบเสร็จเพื่อให้ WhatSubb ดึงชื่อบริการและยอดให้อัตโนมัติ โดยคุณตรวจสอบได้ทุกครั้งก่อนบันทึก",
        comingSoon: true,
      },
    ],
    privacyTitle: "ความเป็นส่วนตัว|ต้องมาก่อน",
    privacyLead:
      "WhatSubb เก็บเฉพาะข้อมูลที่จำเป็นสำหรับการติดตามบิล ไม่ขอรหัสผ่านธนาคาร ไม่ดึงข้อมูลบัตรเครดิต และไม่ขายข้อมูลของคุณ",
    readPrivacy: "อ่านนโยบายความเป็นส่วนตัว",
    termsOfService: "ข้อกำหนดการใช้งาน",
    privacyPolicy: "นโยบายความเป็นส่วนตัว",
    privacyCommitments: [
      {
        title: "แยกข้อมูลตามบัญชีอย่างเข้มงวด",
        detail:
          "ทุกรายการบิลเป็นของบัญชีอีเมลที่ยืนยันแล้วเท่านั้น และเข้าถึงผ่านการเข้าสู่ระบบที่ปลอดภัย",
      },
      {
        title: "เข้ารหัสรหัสผ่าน ไม่มีใครเปิดอ่านได้",
        detail:
          "ไม่เก็บรหัสผ่านเป็นข้อความตรงๆ ป้องกันด้วยการเข้ารหัสเฉพาะแต่ละบัญชีและจำกัดจำนวนครั้งที่กรอกรหัสผิด",
      },
      {
        title: "คุณควบคุมข้อมูลทั้งหมดได้เอง",
        detail:
          "เพิ่ม แก้ไข หรือลบข้อมูลและบัญชีได้ทุกเมื่อ พร้อมออกจากระบบได้ทันที",
      },
    ],
    closingBadge: "เริ่มต้นฟรี",
    closingTitle: "รู้ทุกบิลล่วงหน้า|ก่อนถูกตัดเงิน",
    closingLead:
      "สร้างบัญชีได้ในไม่กี่วินาที แล้วรวบรวมทุกบริการที่จ่ายประจำไว้ในกำหนดจ่ายเดียวที่ดูง่าย",
    createFreeAccount: "สร้างบัญชีฟรี",
    demo: {
      ariaLabel: "ตัวอย่างตารางค่าใช้จ่ายรายเดือนแบบโต้ตอบได้",
      monthlyAvgLabel: "เฉลี่ยต่อเดือน · บาท",
      examplePill: "ตัวอย่าง",
      activeBills: "บิลที่ใช้งาน:",
      nextUp: "ถัดไป:",
      addYoutube: "ลองเพิ่ม YouTube",
      removeYoutube: "นำ YouTube ออก",
      upcomingSchedule: "รายการใกล้ครบกำหนด",
      tomorrow: "พรุ่งนี้",
    },
    annual: {
      label: "ลองแปลงบิลรายปีเป็นรายเดือน",
      sub: "กรอกยอดที่จ่ายต่อปีเพื่อดูค่าเฉลี่ยต่อเดือนทันที",
      unit: "บาท / ปี",
      perMonth: "/เดือน",
      invalid: "กรุณากรอกตัวเลขให้ถูกต้อง",
      announce: (formatted: string) => `เฉลี่ยต่อเดือน ${formatted} ต่อเดือน`,
    },
  },
});
