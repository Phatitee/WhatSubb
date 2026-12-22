import type { FetchedPage, FeedExtractor, ExtractInput, PageFetcher, SearchClient } from "./adapters";
import type { RegistrySource } from "./sources";
import { addMonthsClamped } from "../../../../lib/cycles";

// Fictional services, pages and answers for local development, demos and tests. Nothing here
// describes a real provider, and production refuses this mode.

const source = (serviceKey: string, kind: RegistrySource["kind"], publisher: string, path: string): RegistrySource => ({
  market: "TH", serviceKey, kind, publisher, url: `https://${path}`,
});

export const FIXTURE_REGISTRY: readonly RegistrySource[] = [
  source("streambox", "official", "Streambox", "streambox.example/plans"),
  source("streambox", "official", "Streambox", "streambox.example/news"),
  source("streambox", "partner", "Nimbus Fibre", "nimbus.example/streambox"),
  source("streambox", "partner", "Larkline Home", "larkline.example/included"),
  source("tunely", "official", "Tunely", "tunely.example/premium"),
  source("tunely", "official", "Tunely", "tunely.example/news"),
];

type FixturePage = { content: string; items: Record<string, unknown>[] };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const spoken = (iso: string) => `${Number(iso.slice(8))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

/** Dates move with the calendar, so a local copy always has a current offer and a coming change. */
export function fixtureDates(now: Date) {
  const first = now.toISOString().slice(0, 8) + "01";
  const effective = addMonthsClamped(first, 1);
  const lastDay = new Date(Date.parse(addMonthsClamped(first, 3) + "T00:00:00Z") - 86_400_000).toISOString().slice(0, 10);
  return { announced: first, effective, validUntil: lastDay };
}

const price = (field: string, quote: string) => ({ field, quote });

export function fixturePages(now: Date): Record<string, FixturePage> {
  const { announced, effective, validUntil } = fixtureDates(now);
  const standard = { screens: 4, quality: "4K", ads: false };
  const lite = { screens: 1, quality: "720p", ads: false };
  const offer = { kind: "offer", currency: "THB", period: "monthly", studentOnly: false, newSubscribersOnly: false, taxIncluded: true, upfrontAmount: null };
  return {
    "https://streambox.example/plans": {
      content: `Streambox plans in Thailand
Lite: 169 baht per month. One screen, 720p, no ads.
Standard: 459 baht per month. 4 screens, 4K, no ads.
Standard Saver: 399 baht per month. 4 screens, 4K, no ads. Joining fee: none.
Prices include VAT. New and existing members can choose any plan. There is no joining fee on any plan.`,
      items: [
        ["Lite", "169", lite, "One screen in 720p, without ads."],
        ["Standard", "459", standard, "Four screens in 4K, without ads."],
        ["Standard Saver", "399", standard, "The same screens and quality as Standard at a lower monthly price."],
      ].map(([plan, amount, benefits, summary]) => ({
        ...offer, offerType: "direct", headline: `Streambox ${plan as string}`, summary, plan, seller: "Streambox", ongoingAmount: amount, upfrontAmount: "0", benefits,
        evidence: [
          price("ongoingAmount", `${plan as string}: ${amount as string} baht per month`), price("upfrontAmount", "There is no joining fee on any plan"),
          price("taxIncluded", "Prices include VAT"), price("newSubscribersOnly", "New and existing members can choose any plan"),
        ],
      })),
    },
    "https://streambox.example/news": {
      content: `Streambox newsroom
Published ${spoken(announced)}.
From ${spoken(effective)}, Streambox Standard moves from 4 screens to 2 screens at the same time. The price stays the same.
People who pay for Standard are affected. Lite does not change.`,
      items: [{
        kind: "plan_change", headline: "Streambox Standard drops to 2 screens", summary: "Fewer people can watch at the same time on Standard. The price stays the same.",
        whatChanged: "Screens at the same time go from 4 to 2.", affectedPlans: ["Standard"], publishedOn: announced, effectiveOn: effective,
        benefitsBefore: standard, benefitsAfter: { ...standard, screens: 2 },
        evidence: [
          price("whatChanged", "moves from 4 screens to 2 screens at the same time"), price("effectiveOn", `From ${spoken(effective)}`),
          price("publishedOn", `Published ${spoken(announced)}`),
        ],
      }],
    },
    "https://nimbus.example/streambox": {
      content: `Nimbus Fibre with Streambox
Home 500 with Streambox Lite: 799 baht per month on a 12-month contract. VAT included.
For Nimbus Home 500 customers. Existing Streambox members can link their account.
Available until ${spoken(validUntil)}.`,
      items: [{
        ...offer, offerType: "bundle", headline: "Nimbus Home 500 with Streambox Lite", summary: "Home internet and Streambox Lite on one bill, with a one-year contract.",
        plan: "Lite", seller: "Nimbus Fibre", ongoingAmount: "799", contractMonths: 12, providerKind: "internet", providerName: "Nimbus Fibre", providerPlans: ["Home 500"],
        benefits: lite, validUntil, termsNote: "Installation costs are not stated on the page.",
        evidence: [
          price("ongoingAmount", "Home 500 with Streambox Lite: 799 baht per month"), price("contractMonths", "on a 12-month contract"), price("taxIncluded", "VAT included"),
          price("providerName", "For Nimbus Home 500 customers"), price("newSubscribersOnly", "Existing Streambox members can link their account"),
          price("validUntil", `Available until ${spoken(validUntil)}`),
        ],
      }],
    },
    "https://larkline.example/included": {
      content: `Included with Larkline Home
Larkline Home 1000 includes Streambox Lite free of charge for as long as you keep the plan.
Existing Streambox members can link their account. VAT included. No extra fee.`,
      items: [{
        ...offer, offerType: "bundle", headline: "Larkline Home 1000 includes Streambox Lite", summary: "The home internet plan already covers Streambox Lite while you keep it.",
        plan: "Lite", seller: "Larkline Home", ongoingAmount: "0", upfrontAmount: "0", providerKind: "internet", providerName: "Larkline Home", providerPlans: ["Home 1000"], benefits: lite,
        evidence: [
          price("ongoingAmount", "includes Streambox Lite free of charge"), price("upfrontAmount", "No extra fee"), price("taxIncluded", "VAT included"),
          price("providerName", "Larkline Home 1000 includes Streambox Lite"), price("newSubscribersOnly", "Existing Streambox members can link their account"),
        ],
      }],
    },
    "https://tunely.example/premium": {
      content: `Tunely Premium in Thailand
First-time members pay 79 baht in total for 3 months, then 149 baht per month. Join by ${spoken(validUntil)}.
Regular price: 149 baht per month, open to everyone.
Yearly: 1,590 baht per year, open to everyone.
Students: 79 baht per month with a yearly student check, for new and existing members.
All prices include VAT. There is no joining fee.`,
      items: [
        {
          ...offer, offerType: "intro", headline: "Three months of Tunely Premium at an introductory price", summary: "One introductory payment for the first months, then the regular monthly price.",
          plan: "Premium", seller: "Tunely", ongoingAmount: "149", promoAmount: "79", promoBasis: "total", promoMonths: 3, upfrontAmount: "0", newSubscribersOnly: true, benefits: { ads: false }, validUntil,
          evidence: [
            price("ongoingAmount", "then 149 baht per month"), price("promoAmount", "79 baht in total for 3 months"), price("promoMonths", "79 baht in total for 3 months"),
            price("newSubscribersOnly", "First-time members pay"), price("validUntil", `Join by ${spoken(validUntil)}`), price("taxIncluded", "All prices include VAT"), price("upfrontAmount", "There is no joining fee"),
          ],
        },
        {
          ...offer, offerType: "direct", headline: "Tunely Premium", summary: "The regular monthly price, without ads.", plan: "Premium", seller: "Tunely", ongoingAmount: "149", upfrontAmount: "0", benefits: { ads: false },
          evidence: [price("ongoingAmount", "Regular price: 149 baht per month"), price("newSubscribersOnly", "open to everyone"), price("taxIncluded", "All prices include VAT"), price("upfrontAmount", "There is no joining fee")],
        },
        {
          ...offer, offerType: "annual", period: "annual", headline: "Pay for Tunely Premium once a year", summary: "One yearly payment for the same plan.", plan: "Premium", seller: "Tunely", ongoingAmount: "1,590", upfrontAmount: "0", benefits: { ads: false },
          evidence: [price("ongoingAmount", "Yearly: 1,590 baht per year"), price("newSubscribersOnly", "open to everyone"), price("taxIncluded", "All prices include VAT"), price("upfrontAmount", "There is no joining fee")],
        },
        {
          ...offer, offerType: "student", headline: "Tunely Premium for students", summary: "A lower monthly price while your student status is confirmed each year.", plan: "Premium", seller: "Tunely", ongoingAmount: "79", upfrontAmount: "0", studentOnly: true, benefits: { ads: false },
          evidence: [price("ongoingAmount", "Students: 79 baht per month"), price("studentOnly", "with a yearly student check"), price("newSubscribersOnly", "for new and existing members"), price("taxIncluded", "All prices include VAT"), price("upfrontAmount", "There is no joining fee")],
        },
      ],
    },
    "https://tunely.example/news": {
      content: `Tunely newsroom
Published ${spoken(announced)}.
Tunely starts rolling out offline playlists for smart watches. Every Premium member gets the feature over the coming weeks.`,
      items: [{
        kind: "news", headline: "Tunely brings offline playlists to watches", summary: "Premium members will be able to play saved music from a smart watch as the feature rolls out.",
        affectedPlans: ["Premium"], publishedOn: announced, evidence: [price("publishedOn", `Published ${spoken(announced)}`)],
      }],
    },
  };
}

export class FixtureSearch implements SearchClient {
  async search() {
    return [];
  }
}

export class FixtureFetcher implements PageFetcher {
  constructor(private readonly now: () => Date = () => new Date()) {}
  async fetch(url: string): Promise<FetchedPage> {
    const page = fixturePages(this.now())[url];
    return page ? { ok: true, finalUrl: url, content: page.content } : { ok: false, reason: "http_error" };
  }
}

export class FixtureExtractor implements FeedExtractor {
  readonly modelId = "fixture";
  constructor(private readonly now: () => Date = () => new Date()) {}
  async extract(input: ExtractInput) {
    return { items: fixturePages(this.now())[input.url]?.items ?? [], inputTokens: 0, outputTokens: 0 };
  }
}
