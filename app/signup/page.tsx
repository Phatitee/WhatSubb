import type { Metadata } from "next";
import "@fontsource/plus-jakarta-sans/400.css";
import "@fontsource/plus-jakarta-sans/500.css";
import "@fontsource/plus-jakarta-sans/600.css";
import "@fontsource/plus-jakarta-sans/700.css";
import "@fontsource/plus-jakarta-sans/800.css";
import "../pulse-schedule.css";
import { AuthPageShell } from "../../components/auth-flow";

export const metadata: Metadata = {
  title: "Create account | WhatSubb",
  description: "Create your WhatSubb account to track recurring bills and upcoming charges.",
};

export default function SignupPage() {
  return <AuthPageShell initialMode="signup" />;
}
