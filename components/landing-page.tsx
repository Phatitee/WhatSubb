"use client";

import { Fragment } from "react";
import {
  ArrowRightIcon,
  CheckIcon,
  LockSimpleIcon,
  ShieldCheckIcon,
} from "@phosphor-icons/react";
import { useCatalog, useMessages } from "../lib/i18n/react";
import { landingCatalog } from "../lib/i18n/messages/landing";
import { AnnualExample } from "./annual-example";
import { GuestRedirect } from "./guest-redirect";
import { LanguageSwitch } from "./language-switch";
import { PageMotion } from "./motion";
import { PulseBrand } from "./pulse-brand";
import { Receipt } from "./receipt";

function PhraseHeading({ text }: { text: string }) {
  const parts = text.split("|");
  if (parts.length === 1) return <>{text}</>;
  return (
    <>
      {parts.map((part, idx) => (
        <Fragment key={idx}>
          {idx > 0 && <wbr />}
          <span className="pulse-nowrap">{part}</span>
        </Fragment>
      ))}
    </>
  );
}

export function LandingPage() {
  const t = useCatalog(landingCatalog);
  const common = useMessages();

  return (
    <div className="pulse-app pulse-landing">
      <GuestRedirect />
      <header className="pulse-header">
        <a className="skip-link" href="#main">
          {common.nav.skipToContent}
        </a>
        <div className="pulse-header-inner">
          <PulseBrand href="/" label={t.homeLabel} />
          <nav className="pulse-desktop-tabs" aria-label={t.primaryNav}>
            <a className="pulse-tab" href="#how">
              {t.navHow}
            </a>
            <a className="pulse-tab" href="#features">
              {t.navFeatures}
            </a>
            <a className="pulse-tab" href="#privacy">
              {t.navPrivacy}
            </a>
          </nav>
          <div className="pulse-header-actions pulse-landing-nav-actions">
            <LanguageSwitch variant="compact" />
            <a
              className="pulse-btn pulse-btn-sm pulse-btn-surface"
              href="/login/"
            >
              {t.signIn}
            </a>
            <a
              className="pulse-btn pulse-btn-sm pulse-btn-accent"
              href="/login/?mode=signup"
            >
              {t.getStarted}
            </a>
          </div>
        </div>
      </header>

      <main id="main" className="pulse-landing-main" tabIndex={-1}>
        <section className="pulse-landing-hero">
          <div className="pulse-landing-hero-copy">
            <div className="pulse-landing-eyebrow">
              <span className="pulse-landing-eyebrow-dot" aria-hidden="true" />
              {t.eyebrow}
            </div>
            <h1>
              <span className="pulse-nowrap">{t.heroTitleBefore}</span>
              <wbr />
              <em>
                <PhraseHeading text={t.heroTitleEm} />
              </em>
            </h1>
            <p className="pulse-landing-lead">{t.heroLead}</p>
            <div className="pulse-landing-actions">
              <a
                className="pulse-btn pulse-btn-accent pulse-btn-lg"
                href="/login/?mode=signup"
              >
                {t.getStartedFree}{" "}
                <ArrowRightIcon size={18} weight="bold" aria-hidden="true" />
              </a>
              <a
                className="pulse-btn pulse-btn-surface pulse-btn-lg"
                href="#demo"
              >
                {t.tryDemo}
              </a>
            </div>
            <p className="pulse-landing-trust">{t.heroTrust}</p>
          </div>
          <Receipt />
        </section>

        <section className="pulse-landing-section" id="how">
          <div className="pulse-landing-how-grid">
            <div className="pulse-landing-how-intro">
              <p className="pulse-eyebrow-label pulse-landing-eyebrow-top">
                {t.howEyebrow}
              </p>
              <h2 className="pulse-landing-title pulse-landing-how-title">
                <PhraseHeading text={t.howTitleLine1} />
                <br />
                <PhraseHeading text={t.howTitleLine2} />
              </h2>
              <p className="pulse-landing-section-lead">{t.howLead}</p>
              <AnnualExample />
            </div>
            <ol className="pulse-landing-steps">
              {t.steps.map((step) => (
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
              {t.featuresEyebrow}
            </p>
            <h2 className="pulse-landing-title">
              <PhraseHeading text={t.featuresTitle} />
            </h2>
            <p className="pulse-landing-section-lead">{t.featuresLead}</p>
          </div>
          <ul className="pulse-feature-grid">
            {t.features.map((item) => (
              <li
                key={item.title}
                className="pulse-card pulse-feature-card"
                data-upcoming={item.comingSoon || undefined}
              >
                <div className="pulse-feature-head">
                  <h3>{item.title}</h3>
                  {item.comingSoon ? (
                    <span className="pulse-badge pulse-badge-soft">
                      {t.badgeComingSoon}
                    </span>
                  ) : (
                    <span className="pulse-badge pulse-badge-ready">
                      <CheckIcon weight="bold" size={13} aria-hidden="true" />
                      {t.badgeAvailable}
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
              <h2>
                <PhraseHeading text={t.privacyTitle} />
              </h2>
              <p>{t.privacyLead}</p>
              <div className="pulse-privacy-links">
                <a href="/privacy/">{t.readPrivacy}</a>
                <a href="/terms/">{t.termsOfService}</a>
              </div>
            </div>
            <ul className="pulse-privacy-list">
              {t.privacyCommitments.map((item) => (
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
                {t.closingBadge}
              </span>
              <h2>
                <PhraseHeading text={t.closingTitle} />
              </h2>
              <p>{t.closingLead}</p>
            </div>
            <div className="pulse-landing-actions">
              <a
                className="pulse-btn pulse-btn-accent pulse-btn-lg"
                href="/login/?mode=signup"
              >
                {t.createFreeAccount}{" "}
                <ArrowRightIcon size={18} weight="bold" aria-hidden="true" />
              </a>
              <a
                className="pulse-btn pulse-btn-surface pulse-btn-lg"
                href="/login/"
              >
                {t.signIn}
              </a>
            </div>
          </div>
        </section>
      </main>

      <footer className="pulse-landing-footer">
        <div className="pulse-landing-footer-inner">
          <PulseBrand href="/" label={t.homeLabel} />
          <nav aria-label={t.footerNav} className="pulse-landing-footer-links">
            <a href="/terms/">{t.termsOfService}</a>
            <a href="/privacy/">{t.privacyPolicy}</a>
            <a href="/login/">{t.signIn}</a>
          </nav>
        </div>
      </footer>

      <PageMotion />
    </div>
  );
}
