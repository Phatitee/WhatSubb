import { defineConfig, devices } from "@playwright/test";

const baseURL = "http://127.0.0.1:4173";

/**
 * The Home Screen guide opens by itself on phones. Specs other than install-guide.spec.ts start
 * with it turned off in browser storage, as a user who ticked "Don't show this again" would.
 */
export const INSTALL_GUIDE_OFF = {
  cookies: [],
  origins: [
    {
      origin: baseURL,
      localStorage: [
        { name: "whatsubb.installGuide.v1", value: JSON.stringify({ snoozedUntil: null, optedOut: true, installed: false }) },
      ],
    },
  ],
};

export default defineConfig({
  testDir: "./tests/e2e",
  forbidOnly: Boolean(process.env.CI),
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL,
    trace: "retain-on-failure",
    storageState: INSTALL_GUIDE_OFF,
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command: "npm exec -- serve out --listen tcp://127.0.0.1:4173 --no-port-switching",
    url: baseURL + "/tracker/",
    reuseExistingServer: false,
  },
});
