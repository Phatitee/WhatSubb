import type { Metadata } from "next";
import "@fontsource/plus-jakarta-sans/400.css";
import "@fontsource/plus-jakarta-sans/500.css";
import "@fontsource/plus-jakarta-sans/600.css";
import "@fontsource/plus-jakarta-sans/700.css";
import "@fontsource/plus-jakarta-sans/800.css";
import "../pulse-schedule.css";
import { AuthPageShell } from "../../components/auth-flow";

export const metadata: Metadata = {
  title: "Sign in | WhatSubb",
  description: "Sign in or create a WhatSubb account to track your recurring bills.",
};

export default function LoginPage() {
  return <AuthPageShell initialMode="signin" />;
}
