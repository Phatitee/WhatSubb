import type { Metadata } from "next";
import {
  ArrowRightIcon,
  CheckIcon,
  LockSimpleIcon,
  ShieldCheckIcon,
} from "@phosphor-icons/react/ssr";
import "@fontsource/plus-jakarta-sans/400.css";
import "@fontsource/plus-jakarta-sans/500.css";
import "@fontsource/plus-jakarta-sans/600.css";
import "@fontsource/plus-jakarta-sans/700.css";
import "@fontsource/plus-jakarta-sans/800.css";
import "./pulse-schedule.css";
import { AnnualExample } from "../components/annual-example";
import { GuestRedirect } from "../components/guest-redirect";
import { PageMotion } from "../components/motion";
import { PulseBrand } from "../components/pulse-brand";
import { Receipt } from "../components/receipt";

export const metadata: Metadata = {
  title: "WhatSubb | Track every recurring bill",
  description:
    "See monthly averages separated by currency, know your next billing date, and manage subscriptions from one account.",
  openGraph: {
    title: "WhatSubb | Track every recurring bill",
    description:
      "See monthly averages by currency and know every recurring bill before it hits.",
  },
};

const steps = [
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
];

const features: {
  title: string;
  detail: string;
  comingSoon?: boolean;
}[] = [
  {
    title: "Monthly averages separated by THB and USD",
    detail:
      "Calculates monthly and annual bills accurately in minor units without mixing different currencies together.",
  },
  {
    title: "Upcoming bills sorted by due date",
    detail:
      "Spot the next charges hitting your account first and catch anything past due right away.",
  },
  {
    title: "One account across every device",
    detail:
      "Syncs your bills in the cloud with conflict protection across mobile and desktop web.",
  },
  {
    title: "Add, edit, and remove bills anytime",
    detail:
      "Supports monthly and annual cycles so you can update amounts or due dates whenever plans change.",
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
];

const privacyCommitments = [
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
];

export default function Home() {
  return (
    <div className="pulse-app pulse-landing" lang="en">
      <GuestRedirect />
      <header className="pulse-header">
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        <div className="pulse-header-inner">
          <PulseBrand href="/" label="WhatSubb home" />
          <nav className="pulse-desktop-tabs" aria-label="Primary">
            <a className="pulse-tab" href="#how">
              How it works
            </a>
            <a className="pulse-tab" href="#features">
              Features
            </a>
            <a className="pulse-tab" href="#privacy">
              Privacy
            </a>
          </nav>
          <div className="pulse-header-actions pulse-landing-nav-actions">
            <a
              className="pulse-btn pulse-btn-sm pulse-btn-surface"
              href="/login/"
            >
              Sign in
            </a>
            <a
              className="pulse-btn pulse-btn-sm pulse-btn-accent"
              href="/login/?mode=signup"
            >
              Get started
            </a>
          </div>
        </div>
      </header>

      <main id="main" className="pulse-landing-main" tabIndex={-1}>
        <section className="pulse-landing-hero">
          <div className="pulse-landing-hero-copy">
            <div className="pulse-landing-eyebrow">
              <span className="pulse-landing-eyebrow-dot" aria-hidden="true" />
              WHATSUBB WEB TRACKER
            </div>
            <h1>
              All your recurring bills,
              <br />
              <em>in one clear schedule</em>
            </h1>
            <p className="pulse-landing-lead">
              See monthly averages separated by currency, know your next billing
              date, and manage every subscription from one account—without
              linking your bank.
            </p>
            <div className="pulse-landing-actions">
              <a
                className="pulse-btn pulse-btn-accent pulse-btn-lg"
                href="/login/?mode=signup"
              >
                Get started free{" "}
                <ArrowRightIcon size={18} weight="bold" aria-hidden="true" />
              </a>
              <a
                className="pulse-btn pulse-btn-surface pulse-btn-lg"
                href="/login/"
              >
                Sign in
              </a>
            </div>
            <p className="pulse-landing-trust">
              No bank login required · Email code or Google sign-in · Mobile &amp; desktop web
            </p>
          </div>
          <Receipt />
        </section>

        <section className="pulse-landing-section" id="how">
          <div className="pulse-landing-how-grid">
            <div className="pulse-landing-how-intro">
              <p className="pulse-eyebrow-label pulse-landing-eyebrow-top">
                How it works
              </p>
              <h2 className="pulse-landing-title pulse-landing-how-title">
                Start in 3 simple steps,
                <br />
                from first bill to monthly clarity
              </h2>
              <p className="pulse-landing-section-lead">
                No bank connections or complex statement imports. Add only the
                bills you want to track and see your numbers immediately.
              </p>
              <AnnualExample />
            </div>
            <ol className="pulse-landing-steps">
              {steps.map((step) => (
                <li key={step.number} className="pulse-card pulse-step-card">
                  <span className="pulse-step-num pulse-tabular" aria-hidden="true">
                    {step.number}
                  </span>
                  <div className="pulse-step-body">
                    <h3>{step.title}</h3>
                    <p>{step.detail}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="pulse-landing-section" id="features">
          <div className="pulse-landing-section-head">
            <p className="pulse-eyebrow-label pulse-landing-eyebrow-top">
              Features
            </p>
            <h2 className="pulse-landing-title">
              Built for real bills in everyday life
            </h2>
            <p className="pulse-landing-section-lead">
              Start with an accurate, clutter-free tracker today—plus new
              capabilities rolling out on our roadmap.
            </p>
          </div>
          <ul className="pulse-feature-grid">
            {features.map((item) => (
              <li
                key={item.title}
                className="pulse-card pulse-feature-card"
                data-upcoming={item.comingSoon || undefined}
              >
                <div className="pulse-feature-head">
                  <h3>{item.title}</h3>
                  {item.comingSoon ? (
                    <span className="pulse-badge pulse-badge-soft">
                      Coming soon
                    </span>
                  ) : (
                    <span className="pulse-badge pulse-badge-ready">
                      <CheckIcon weight="bold" size={13} aria-hidden="true" />
                      Available now
                    </span>
                  )}
                </div>
                <p>{item.detail}</p>
              </li>
            ))}
          </ul>
        </section>

        <section className="pulse-landing-section" id="privacy">
          <div className="pulse-card-dark pulse-privacy-card">
            <div className="pulse-privacy-intro">
              <div className="pulse-privacy-mark" aria-hidden="true">
                <ShieldCheckIcon size={26} weight="bold" />
              </div>
              <h2>Privacy comes first</h2>
              <p>
                WhatSubb stores only the data needed to show your recurring
                bills. We never ask for bank passwords, never pull credit card
                details, and never sell your information.
              </p>
              <div className="pulse-privacy-links">
                <a href="/privacy/">Read Privacy Policy</a>
                <a href="/terms/">Terms of Service</a>
              </div>
            </div>
            <ul className="pulse-privacy-list">
              {privacyCommitments.map((item) => (
                <li key={item.title} className="pulse-privacy-item">
                  <span className="pulse-privacy-icon" aria-hidden="true">
                    <LockSimpleIcon size={18} weight="bold" />
                  </span>
                  <div>
                    <strong>{item.title}</strong>
                    <p>{item.detail}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="pulse-landing-section pulse-landing-closing">
          <div className="pulse-card pulse-closing-card">
            <div className="pulse-closing-copy">
              <span className="pulse-badge pulse-badge-ready">
                Free to start
              </span>
              <h2>Know every bill before it hits</h2>
              <p>
                Create your account in seconds and gather every recurring
                service you pay for into one calm schedule.
              </p>
            </div>
            <div className="pulse-landing-actions">
              <a
                className="pulse-btn pulse-btn-accent pulse-btn-lg"
                href="/login/?mode=signup"
              >
                Create free account{" "}
                <ArrowRightIcon size={18} weight="bold" aria-hidden="true" />
              </a>
              <a
                className="pulse-btn pulse-btn-surface pulse-btn-lg"
                href="/login/"
              >
                Sign in
              </a>
            </div>
          </div>
        </section>
      </main>

      <footer className="pulse-landing-footer">
        <div className="pulse-landing-footer-inner">
          <PulseBrand href="/" label="WhatSubb home" />
          <nav aria-label="Footer links" className="pulse-landing-footer-links">
            <a href="/terms/">Terms of Service</a>
            <a href="/privacy/">Privacy Policy</a>
            <a href="/login/">Sign in</a>
          </nav>
        </div>
      </footer>

      <PageMotion />
    </div>
  );
}
