// C-06: ready-made starts for a new bill. Static data, reviewed with the code.
//
// A template says what a bill is, never what it costs: prices and plans change, so the amount is
// always the user's. The currency is the one these services usually bill in from Thailand and can
// be changed in the form. `logo` is a logo already in the repo; `domain` lets the app's own logo
// service find one after the template is chosen, so opening the picker asks for nothing.
import type { BillTemplate } from "./bill-draft";
import type { BillCategory, BillingCycle } from "./bills";

/** Raise this when an entry is added, removed or changed. */
export const TEMPLATES_VERSION = "2026-12-26";

export const TEMPLATE_GROUPS = [
  "streaming", "music", "ai", "cloud", "games", "telecom", "home", "insurance", "instalment",
] as const;
export type TemplateGroup = (typeof TEMPLATE_GROUPS)[number];

export type TemplateLanguage = "en" | "th";

export type CatalogTemplate = {
  id: string;
  group: TemplateGroup;
  name: string;
  /** Only where the Thai name differs. Brand names stay as they are. */
  nameTh?: string;
  category: BillCategory;
  cycle: BillingCycle;
  currency: "THB" | "USD";
  logo?: string;
  domain?: string;
  /** Other words people type, in Thai or English. */
  keywords?: readonly string[];
};

type Entry = Omit<CatalogTemplate, "group" | "category" | "cycle" | "currency"> &
  Partial<Pick<CatalogTemplate, "category" | "cycle" | "currency">>;

function group(
  name: TemplateGroup,
  defaults: Pick<CatalogTemplate, "category" | "cycle">,
  entries: readonly Entry[],
): CatalogTemplate[] {
  return entries.map((entry) => ({ currency: "THB", ...defaults, ...entry, group: name }));
}

const SUBSCRIPTION = { category: "subscription", cycle: "monthly" } as const;

export const TEMPLATE_CATALOG: readonly CatalogTemplate[] = [
  ...group("streaming", SUBSCRIPTION, [
    { id: "netflix", name: "Netflix", logo: "si:netflix", keywords: ["เน็ตฟลิกซ์", "หนัง", "ซีรีส์"] },
    { id: "youtube-premium", name: "YouTube Premium", logo: "si:youtube", keywords: ["ยูทูบ"] },
    { id: "disney-plus", name: "Disney+", domain: "disneyplus.com", keywords: ["ดิสนีย์", "hotstar"] },
    { id: "hbo-max", name: "HBO Max", domain: "hbomax.com", keywords: ["เอชบีโอ", "max"] },
    { id: "prime-video", name: "Prime Video", domain: "primevideo.com", keywords: ["amazon", "อเมซอน"] },
    { id: "viu", name: "Viu", domain: "viu.com", keywords: ["วิว", "ซีรีส์เกาหลี"] },
    { id: "wetv", name: "WeTV", domain: "wetv.vip", keywords: ["วีทีวี", "ซีรีส์จีน"] },
    { id: "iqiyi", name: "iQIYI", domain: "iq.com", keywords: ["อ้ายฉีอี้"] },
    { id: "trueid", name: "TrueID", domain: "trueid.net", keywords: ["ทรูไอดี", "บอล"] },
    { id: "monomax", name: "Monomax", domain: "monomax.me", keywords: ["โมโนแมกซ์", "บอล"] },
  ]),
  ...group("music", SUBSCRIPTION, [
    { id: "spotify", name: "Spotify Premium", logo: "si:spotify", keywords: ["สปอติฟาย", "เพลง"] },
    { id: "youtube-music", name: "YouTube Music", logo: "si:youtube", keywords: ["ยูทูบมิวสิก", "เพลง"] },
    { id: "apple-music", name: "Apple Music", domain: "music.apple.com", keywords: ["แอปเปิลมิวสิก", "เพลง"] },
  ]),
  ...group("ai", SUBSCRIPTION, [
    { id: "chatgpt", name: "ChatGPT", currency: "USD", domain: "chatgpt.com", keywords: ["openai", "แชตจีพีที", "เอไอ"] },
    { id: "claude", name: "Claude", currency: "USD", domain: "claude.ai", keywords: ["anthropic", "คลอด", "เอไอ"] },
    { id: "gemini", name: "Google AI", domain: "gemini.google.com", keywords: ["gemini", "เจมิไน", "เอไอ"] },
    { id: "perplexity", name: "Perplexity", currency: "USD", domain: "perplexity.ai", keywords: ["เอไอ"] },
    { id: "midjourney", name: "Midjourney", currency: "USD", domain: "midjourney.com", keywords: ["ภาพ", "เอไอ"] },
    { id: "github-copilot", name: "GitHub Copilot", currency: "USD", domain: "github.com", keywords: ["โค้ด", "เอไอ"] },
  ]),
  ...group("cloud", SUBSCRIPTION, [
    { id: "icloud", name: "iCloud+", domain: "icloud.com", keywords: ["apple", "ไอคลาวด์", "พื้นที่"] },
    { id: "google-one", name: "Google One", domain: "one.google.com", keywords: ["กูเกิลวัน", "drive", "พื้นที่"] },
    { id: "microsoft-365", name: "Microsoft 365", cycle: "annual", domain: "microsoft.com", keywords: ["office", "word", "excel", "ออฟฟิศ"] },
    { id: "canva", name: "Canva Pro", domain: "canva.com", keywords: ["แคนวา", "ออกแบบ"] },
    { id: "notion", name: "Notion", currency: "USD", logo: "si:notion", keywords: ["โน้ต"] },
    { id: "adobe", name: "Adobe Creative Cloud", currency: "USD", domain: "adobe.com", keywords: ["photoshop", "อะโดบี"] },
    { id: "headspace", name: "Headspace", currency: "USD", logo: "si:headspace", keywords: ["สมาธิ", "meditation"] },
  ]),
  ...group("games", SUBSCRIPTION, [
    { id: "playstation-plus", name: "PlayStation Plus", domain: "playstation.com", keywords: ["ps plus", "ps5", "เกม"] },
    { id: "xbox-game-pass", name: "Xbox Game Pass", domain: "xbox.com", keywords: ["เกม"] },
    { id: "apple-arcade", name: "Apple Arcade", domain: "apple.com", keywords: ["เกม"] },
  ]),
  ...group("telecom", { category: "home_utilities", cycle: "monthly" }, [
    { id: "mobile", name: "Mobile plan", nameTh: "ค่าโทรศัพท์มือถือ", keywords: ["postpaid", "มือถือ", "รายเดือน", "โทรศัพท์"] },
    { id: "internet", name: "Home internet", nameTh: "ค่าอินเทอร์เน็ตบ้าน", keywords: ["wifi", "ไวไฟ", "เน็ตบ้าน", "fiber", "3bb"] },
    { id: "ais", name: "AIS", domain: "ais.th", keywords: ["เอไอเอส", "มือถือ", "mobile"] },
    { id: "true", name: "True", domain: "true.th", keywords: ["ทรู", "มือถือ", "mobile"] },
    { id: "dtac", name: "dtac", domain: "dtac.co.th", keywords: ["ดีแทค", "มือถือ", "mobile"] },
  ]),
  ...group("home", { category: "home_utilities", cycle: "monthly" }, [
    { id: "electricity", name: "Electricity", nameTh: "ค่าไฟ", cycle: "variable", keywords: ["ไฟฟ้า", "power"] },
    { id: "water", name: "Water", nameTh: "ค่าน้ำ", cycle: "variable", keywords: ["ประปา"] },
    { id: "rent", name: "Rent", nameTh: "ค่าเช่า", keywords: ["บ้าน", "ห้อง", "คอนโด", "หอพัก"] },
    { id: "electricity-mea", name: "Electricity (MEA)", nameTh: "ค่าไฟ (กฟน.)", cycle: "variable", domain: "mea.or.th", keywords: ["การไฟฟ้านครหลวง", "ไฟฟ้า"] },
    { id: "electricity-pea", name: "Electricity (PEA)", nameTh: "ค่าไฟ (กฟภ.)", cycle: "variable", domain: "pea.co.th", keywords: ["การไฟฟ้าส่วนภูมิภาค", "ไฟฟ้า"] },
    { id: "water-mwa", name: "Water (MWA)", nameTh: "ค่าน้ำ (กปน.)", cycle: "variable", domain: "mwa.co.th", keywords: ["การประปานครหลวง"] },
    { id: "water-pwa", name: "Water (PWA)", nameTh: "ค่าน้ำ (กปภ.)", cycle: "variable", domain: "pwa.co.th", keywords: ["การประปาส่วนภูมิภาค"] },
    { id: "common-fee", name: "Common area fee", nameTh: "ค่าส่วนกลาง", keywords: ["นิติบุคคล", "หมู่บ้าน", "คอนโด"] },
  ]),
  ...group("insurance", { category: "insurance_health", cycle: "annual" }, [
    { id: "health-insurance", name: "Health insurance", nameTh: "ประกันสุขภาพ", keywords: ["เบี้ยประกัน"] },
    { id: "life-insurance", name: "Life insurance", nameTh: "ประกันชีวิต", keywords: ["เบี้ยประกัน"] },
    { id: "home-insurance", name: "Home insurance", nameTh: "ประกันบ้าน", keywords: ["อัคคีภัย", "fire", "เบี้ยประกัน"] },
    { id: "social-security", name: "Social Security", nameTh: "ประกันสังคม", cycle: "monthly", keywords: ["ม.39", "ม.40"] },
  ]),
  ...group("instalment", { category: "installment", cycle: "installments" }, [
    { id: "phone-instalment", name: "Phone instalments", nameTh: "ผ่อนมือถือ", keywords: ["โทรศัพท์", "iphone", "0%"] },
    { id: "appliance-instalment", name: "Appliance instalments", nameTh: "ผ่อนเครื่องใช้ไฟฟ้า", keywords: ["แอร์", "ทีวี", "0%"] },
    { id: "card-instalment", name: "Credit card instalments", nameTh: "ผ่อนบัตรเครดิต", keywords: ["0%"] },
    { id: "home-loan", name: "Home loan", nameTh: "ผ่อนบ้าน", cycle: "monthly", keywords: ["สินเชื่อบ้าน", "mortgage", "คอนโด"] },
    { id: "student-loan", name: "Student loan (SLF)", nameTh: "กยศ.", cycle: "annual", keywords: ["กู้ยืมเรียน", "กองทุน"] },
  ]),
];

/** Shown first, before the user searches or picks a group. */
export const POPULAR_TEMPLATE_IDS = ["netflix", "youtube-premium", "spotify", "electricity", "internet", "mobile"] as const;

/** The short row inside the form, by bill type. */
export const QUICK_GENERAL_IDS = ["youtube-premium", "netflix", "spotify"] as const;
export const QUICK_HOME_IDS = ["rent", "electricity", "water", "internet"] as const;

export function findTemplate(id: string): CatalogTemplate | undefined {
  return TEMPLATE_CATALOG.find((template) => template.id === id);
}

export function templateName(template: CatalogTemplate, language: TemplateLanguage): string {
  return language === "th" ? (template.nameTh ?? template.name) : template.name;
}

function searchKey(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[\s.()+\-]/g, "");
}

/** Matches names in both languages and keywords. A name that starts with the query comes first. */
export function searchTemplates(
  query: string,
  only: TemplateGroup | "all" = "all",
  catalog: readonly CatalogTemplate[] = TEMPLATE_CATALOG,
): CatalogTemplate[] {
  const inGroup = only === "all" ? [...catalog] : catalog.filter((template) => template.group === only);
  const wanted = searchKey(query);
  if (!wanted) return inGroup;
  const rank = (template: CatalogTemplate) => {
    const names = [template.name, template.nameTh ?? ""].map(searchKey);
    if (names.some((name) => name.startsWith(wanted))) return 0;
    if (names.some((name) => name.includes(wanted))) return 1;
    return template.keywords?.some((word) => searchKey(word).includes(wanted)) ? 2 : 3;
  };
  return inGroup
    .map((template) => ({ template, rank: rank(template) }))
    .filter((match) => match.rank < 3)
    .sort((a, b) => a.rank - b.rank)
    .map(({ template }) => template);
}

/** What the bill form receives. There is no amount to pass on. */
export function toBillTemplate(template: CatalogTemplate, language: TemplateLanguage): BillTemplate {
  return {
    name: templateName(template, language),
    category: template.category,
    cycle: template.cycle,
    currency: template.currency,
    ...(template.logo ? { logo: template.logo } : template.domain ? { logo: `domain:${template.domain}` } : {}),
  };
}
