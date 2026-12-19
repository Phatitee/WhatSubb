import { defineConfig } from "@playwright/test";

// Temporary config for PR #12 screenshots. Not part of the feature.
export default defineConfig({
  testDir: ".",
  reporter: [["list"]],
  use: { baseURL: process.env.SHOT_BASE_URL ?? "http://127.0.0.1:4173", browserName: "chromium" },
});
