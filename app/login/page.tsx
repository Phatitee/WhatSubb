import type { Metadata } from "next";
import "@fontsource/plus-jakarta-sans/400.css";
import "@fontsource/plus-jakarta-sans/500.css";
import "@fontsource/plus-jakarta-sans/600.css";
import "@fontsource/plus-jakarta-sans/700.css";
import "@fontsource/plus-jakarta-sans/800.css";
import "../pulse-schedule.css";
import { AuthFlow } from "../../components/auth-flow";

export const metadata: Metadata = {
  title: "Sign in | WhatSubb",
  description: "Sign in or create a WhatSubb account to track your recurring bills.",
};

export default function LoginPage() {
  return (
    <div className="pulse-app pulse-auth-page" lang="en">
      <a className="skip-link" href="#main">
        Skip to sign in
      </a>
      <main id="main" className="pulse-auth-shell" tabIndex={-1}>
        <AuthFlow />
        <a className="pulse-auth-back" href="/">
          ← Back to home
        </a>
      </main>
    </div>
  );
}
