import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.CLASSLOOP_WEB_TEST_URL || "https://classloop-followup.vercel.app/";
const parsedBaseURL = new URL(baseURL);
const usesLocalServer = parsedBaseURL.hostname === "127.0.0.1" || parsedBaseURL.hostname === "localhost";
// Start the local server where Playwright waits for it: the host and port come from CLASSLOOP_WEB_TEST_URL.
const localWebHost = parsedBaseURL.hostname;
const localWebPort = Number(parsedBaseURL.port || 80);
const reuseExistingServer = process.env.CLASSLOOP_REUSE_PLAYWRIGHT_SERVER === "1";
// "preview" serves the built dist/ bundle (service worker, production env gates); default is the dev server.
const localServerScript = process.env.CLASSLOOP_WEB_TEST_SERVER === "preview" ? "preview" : "dev";

export default defineConfig({
  testDir: "./tests/browser",
  testMatch: ["**/classloop-web.spec.ts"],
  timeout: 60_000,
  forbidOnly: !!process.env.CI,
  expect: {
    timeout: 10_000,
  },
  use: {
    baseURL,
    trace: "retain-on-failure",
  },
  webServer: usesLocalServer && !reuseExistingServer
    ? {
        command: `npm run ${localServerScript} -- --host ${localWebHost} --port ${localWebPort} --strictPort`,
        url: baseURL,
        timeout: 60_000,
      }
    : undefined,
  projects: [
    {
      name: "web-chromium",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "web-mobile",
      use: { ...devices["Pixel 7"] },
    },
  ],
});
