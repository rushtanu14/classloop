import { createHash } from "node:crypto";
import { expect, test, type Page, type Route } from "@playwright/test";

// Paid plans are off by default (no VITE_CLASSLOOP_BILLING): playwright.config.ts serves that build on the next port.
const billingOffPort = Number(process.env.CLASSLOOP_PLAYWRIGHT_PORT || 5177) + 1;
test.use({ baseURL: `http://${process.env.CLASSLOOP_PLAYWRIGHT_HOST || "127.0.0.1"}:${billingOffPort}` });

const paymentText = /Upgrade to Pro|Plan options|Pro feature|\$3\.99|Teacher Pro|Pro only|1 session per day|Stripe/i;

async function fulfillJson(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

// The server answers this Free profile's upload with 200 because billing is off there too.
async function mockFreeCloudBackend(page: Page, email: string) {
  const puts: string[] = [];
  const user = {
    id: "00000000-0000-4000-8000-000000000790",
    aud: "authenticated",
    role: "authenticated",
    email,
    email_confirmed_at: "2026-07-28T12:00:00.000Z",
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: { product: "ClassLoop", role: "teacher", name: "Free Teacher" },
    identities: [],
    created_at: "2026-07-28T12:00:00.000Z",
    updated_at: "2026-07-28T12:00:00.000Z",
  };
  await page.route("**/auth/v1/token**", (route) =>
    fulfillJson(route, {
      access_token: "billing-off-access-token",
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      refresh_token: "billing-off-refresh-token",
      user,
    }),
  );
  await page.route("**/auth/v1/user**", (route) => fulfillJson(route, user));
  await page.route("**/api/profile", (route) =>
    fulfillJson(route, {
      email,
      role: "teacher",
      billingProfile: { tier: "free", status: "not_configured" },
      noTrainingOnStudentData: true,
    }),
  );
  await page.route("**/api/integrations/status", (route) => fulfillJson(route, {}));
  await page.route("**/api/cloud-state**", async (route) => {
    const method = route.request().method();
    if (method === "PUT") {
      puts.push(method);
      return fulfillJson(route, { ok: true, updatedAt: "2026-07-29T09:00:00.000Z" });
    }
    return fulfillJson(route, { state: null, updatedAt: null });
  });
  return puts;
}

test.describe("billing off (default)", () => {
  test.beforeEach(async ({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Billing-off coverage only needs one browser project.");
  });

  test("public pages show no pricing or upgrade", async ({ page }) => {
    await page.goto("/?demoOnly=1#/home");
    await expect(page.getByRole("heading", { name: /^ClassLoop$/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /upgrade to pro/i })).toHaveCount(0);
    await page.goto("/?demoOnly=1#/docs");
    await expect(page.getByRole("heading", { name: /business model/i })).toBeVisible();
    await expect(page.getByText(/ClassLoop is free for every teacher/i)).toBeVisible();
    await expect(page.locator(".landing-page")).not.toContainText(paymentText);
  });

  test("a fresh Free teacher can upload a cloud copy and generate more than one session a day", async ({ page }) => {
    test.setTimeout(90_000);
    const runId = Date.now().toString(36);
    const email = `billing-off-${runId}@classloop.test`;
    const password = `billing-off-pass-${runId}`;
    page.on("dialog", (dialog) => void dialog.accept());
    await page.addInitScript(() => {
      (window as Window & { __CLASSLOOP_TEST_AUTO_CLOUD__?: boolean }).__CLASSLOOP_TEST_AUTO_CLOUD__ = true;
    });
    const puts = await mockFreeCloudBackend(page, email);

    await page.goto("/manifest.webmanifest");
    await page.evaluate(
      (account) => {
        localStorage.clear();
        sessionStorage.clear();
        localStorage.setItem("classloop:accounts:v1", JSON.stringify([account]));
      },
      {
        id: "teacher-billing-off",
        role: "teacher",
        email,
        name: "Free Teacher",
        passwordHash: createHash("sha256").update(password).digest("hex"),
        createdAt: new Date().toISOString(),
      },
    );
    await page.goto("/#/dashboard");
    await page.waitForSelector(".auth-entry-actions, .auth-mode-link", { timeout: 15_000 });
    const logIn = page.locator(".auth-entry-actions").getByRole("button", { name: /^log in$/i });
    if (await logIn.isVisible().catch(() => false)) await logIn.click();
    else await page.locator(".auth-mode-link").click();
    await page.getByRole("tab", { name: /^class$/i }).click();
    await page.getByRole("tab", { name: /^teacher$/i }).click();
    await page.getByPlaceholder("name@example.com").fill(email);
    await page.getByPlaceholder("Enter password").fill(password);
    await page.locator("form.login-form button[type='submit']").click();
    await expect(page.getByText("Today in ClassLoop")).toBeVisible({ timeout: 15_000 });

    await page.getByRole("button", { name: /^cloud sync$/i }).click();
    await expect(page.getByRole("heading", { level: 2, name: /^Cloud sync\.$/i })).toBeVisible();
    await expect(page.getByText(`Connected as ${email}`)).toBeVisible({ timeout: 15_000 });
    await expect(page.locator(".main-area")).not.toContainText(paymentText);
    const controls = page.locator("details.settings-options-panel").filter({
      hasText: "Upload this device or pull the latest cloud copy.",
    });
    await controls.locator("summary").click();
    await controls.getByRole("button", { name: /Upload this device/i }).click();
    await expect(page.getByText("Uploaded this account's workspace to cloud sync.")).toBeVisible();
    expect(puts.length).toBeGreaterThan(0);

    for (const title of [`First draft ${runId}`, `Second draft ${runId}`]) {
      await page.evaluate(() => {
        window.location.hash = "/new-session";
      });
      await page.getByRole("button", { name: /use geometry sample/i }).click();
      await expect(page.locator(".main-area")).not.toContainText(paymentText);
      await page.getByLabel(/session title/i).fill(title);
      await page.getByRole("button", { name: /generate draft/i }).click();
      await expect(page.locator(".review-page")).toBeVisible({ timeout: 20_000 });
    }
  });
});
