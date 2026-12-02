import { defineConfig, devices } from "@playwright/test";

const testHost = process.env.CLASSLOOP_PLAYWRIGHT_HOST || "127.0.0.1";
const testPort = Number(process.env.CLASSLOOP_PLAYWRIGHT_PORT || 5177);
const baseURL = `http://${testHost}:${testPort}`;
// billing-off.spec.ts runs against a second dev server on the next port built with paid plans off (the default).
const billingOffURL = `http://${testHost}:${testPort + 1}`;
const reuseExistingServer = process.env.CLASSLOOP_REUSE_PLAYWRIGHT_SERVER === "1";
const browserTestEnv = {
  VITE_SUPABASE_URL: "https://classloop-playwright.supabase.co",
  VITE_SUPABASE_ANON_KEY: "classloop-playwright-anon-key",
  VITE_CLASSLOOP_FILESTACK_UPLOAD_ENABLED: "1",
  VITE_STRIPE_PAYMENT_LINK_URL: "https://buy.stripe.com/7sY28qeT16Mh5wi0ZbeME00",
  // Most specs cover the paid-plan rules, so this server keeps billing on.
  VITE_CLASSLOOP_BILLING: "on",
};

export default defineConfig({
  testDir: "./tests/browser",
  testIgnore: ["**/classloop-web.spec.ts"],
  timeout: 45_000,
  forbidOnly: !!process.env.CI,
  expect: {
    timeout: 8_000,
  },
  use: {
    baseURL,
    trace: "retain-on-failure",
  },
  webServer: reuseExistingServer
    ? undefined
    : [
        {
          command: `npm run dev -- --host ${testHost} --port ${testPort} --strictPort`,
          env: browserTestEnv,
          url: baseURL,
          timeout: 60_000,
        },
        {
          command: `npm run dev -- --host ${testHost} --port ${testPort + 1} --strictPort`,
          env: { ...browserTestEnv, VITE_CLASSLOOP_BILLING: "" },
          url: billingOffURL,
          timeout: 60_000,
        },
      ],
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "mobile-chrome",
      use: { ...devices["Pixel 7"] },
    },
  ],
});
