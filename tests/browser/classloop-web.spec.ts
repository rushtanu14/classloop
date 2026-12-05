import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { expectContrast, expectNoUnnamedInteractive, expectReadableMobileLayout } from "./accessibility-helpers";

// Download landing (the public root). Every selector must match visible text there; .landing-message only shows
// when a manifest notice applies, so it is optional.
const landingContrastSelectors = [
  ".landing-primary",
  ".landing-secondary",
  ".landing-message",
  ".landing-card-kicker",
  ".landing-pwa-checklist h2",
  ".landing-pwa-checklist p",
];

const gotoHostedRoute = async (page: Page, route: string) => {
  await page.goto(route, { waitUntil: "domcontentloaded" });
  await page.locator("#root").waitFor({ state: "attached" });
};

// The hosted CSP lives only in vercel.json, so a smoke run against a preview or production URL is the only check under it.
let cspViolations: string[] = [];
test.beforeEach(async ({ page }) => {
  cspViolations = [];
  page.on("console", (message) => {
    if (message.text().startsWith("Content Security Policy violation:")) cspViolations.push(message.text());
  });
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      console.error(`Content Security Policy violation: ${event.violatedDirective} ${event.blockedURI}`);
    });
  });
});
test.afterEach(() => {
  expect(cspViolations, "the hosted page must load without Content-Security-Policy violations").toEqual([]);
});

test("public root opens the download landing page instead of the upgrade screen", async ({ page }) => {
  await gotoHostedRoute(page, "/");

  await expect(page.locator(".landing-page-download")).toBeVisible();
  await expect(page.getByRole("heading", { name: /^download classloop\.?$/i })).toBeVisible();
  await expect(page.getByRole("heading", { name: /^desktop installers$/i })).toBeVisible();
  await expect(
    page.getByRole("region", { name: /^classloop on mobile$/i }).getByRole("button", { name: /^add to phone$/i }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^open demo$/i })).toBeVisible();
  await expect(page.getByRole("button", { name: /^upgrade to pro$/i })).toHaveCount(0);
  expect(new URL(page.url()).hash).toBe("");

  await expect(page).toHaveTitle("ClassLoop: download the class follow-up app for teachers");
  // Content checks, not just status: a missing file falls back to index.html with a 200 on the local servers.
  expect(await (await page.request.get("/robots.txt")).text()).toContain("Sitemap: https://classloop-followup.vercel.app/sitemap.xml");
  expect(await (await page.request.get("/sitemap.xml")).text()).toContain("<loc>https://classloop-followup.vercel.app/</loc>");
});

test("hosted dashboard keeps cloud sign-up but never creates a local-only account", async ({ page, baseURL }) => {
  // A non-loopback hostname makes a local dev server behave like the hosted site (*.localhost still resolves here).
  const hostedUrl = new URL("/#/dashboard", baseURL ?? "https://classloop-followup.vercel.app/");
  if (["127.0.0.1", "localhost"].includes(hostedUrl.hostname)) hostedUrl.hostname = "classloop-hosted.localhost";
  const email = `hosted-signup-${Date.now().toString(36)}@classloop.test`;
  // Never create a real cloud user from a smoke test: answer sign-up as "confirm your email first".
  await page.route("**/auth/v1/signup**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        user: {
          id: "00000000-0000-4000-8000-000000000999",
          aud: "authenticated",
          email,
          email_confirmed_at: null,
          identities: [{ id: "00000000-0000-4000-8000-000000000999", provider: "email" }],
        },
      }),
    });
  });

  await gotoHostedRoute(page, hostedUrl.toString());
  const entryCreate = page.locator(".auth-entry-actions").getByRole("button", { name: /^create account$/i });
  await entryCreate.or(page.locator(".auth-mode-link")).first().click();
  await expect(page.getByText(/Create your ClassLoop account/i)).toBeVisible();
  await page.getByRole("tab", { name: /^class$/i }).click();
  await page.getByRole("tab", { name: /^teacher$/i }).click();
  await page.getByPlaceholder("Your name").fill("Hosted Signup Teacher");
  await page.getByPlaceholder("name@example.com").fill(email);
  await page.getByPlaceholder("Enter password", { exact: true }).fill("hosted-signup-password");
  await page.getByPlaceholder("Re-enter password").fill("hosted-signup-password");
  await page.locator("form.login-form button[type='submit']").click();

  // Cloud builds wait for email confirmation; builds without cloud refuse. Neither keeps a local-only account.
  await expect(
    page.getByText(/check your inbox|confirm your email|sample-only/i).first(),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /continue on this device/i })).toHaveCount(0);
  await expect(page.getByText("Today in ClassLoop")).toHaveCount(0);
});

test("hosted web landing and sample-only demo are usable", async ({ page }) => {
  await gotoHostedRoute(page, "/?demoOnly=1");
  await expect(page.getByRole("heading", { name: /download classloop/i })).toBeVisible();
  await expect(page.getByRole("button", { name: /^open demo$/i })).toBeVisible();
  await expect(page.getByText("Class, club, and personal notes")).toHaveCount(0);
  await expect(page.getByText("Teacher review built in")).toHaveCount(0);
  await expect(page.getByText("Student-specific next steps")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^beta$/i })).toHaveCount(0);
  await expectNoUnnamedInteractive(page, ".landing-page");
  await expectContrast(page, landingContrastSelectors, { optional: [".landing-message"] });
  if ((page.viewportSize()?.width ?? 0) <= 500 && (await page.locator(".landing-route-frame").count())) {
    await expectReadableMobileLayout(page, ".landing-page");
  }

  await gotoHostedRoute(page, "/?demoOnly=1#/screenshots");
  await expect(page.getByRole("heading", { name: /screenshots: how classloop works/i })).toBeVisible();
  await expect(page.getByRole("img", { name: /teacher import and review screen/i })).toBeVisible();
  await expect(page.getByRole("img", { name: /student dashboard/i })).toBeVisible();
  await expect(page.getByRole("img", { name: /teacher analytics screen/i })).toBeVisible();
  await expect(page.locator(".landing-card-kicker").filter({ hasText: /^Teacher workflow$/ })).toBeVisible();
  await expect(page.locator(".landing-card-kicker").filter({ hasText: /^Student workspace$/ })).toBeVisible();
  await expect(page.locator(".landing-card-kicker").filter({ hasText: /^Support signals$/ })).toBeVisible();

  await gotoHostedRoute(page, "/?demoOnly=1#/beta");
  await expect(page.getByText(/run a 15-minute classloop beta test/i)).toHaveCount(0);
  await expect(page.getByText(/copy beta invite/i)).toHaveCount(0);
  await expect(page.getByText(/feedback scorecard/i)).toHaveCount(0);

  await gotoHostedRoute(page, "/?demoOnly=1#/docs");
  await expect(page.getByRole("heading", { name: /^ClassLoop docs\.$/i })).toBeVisible();
  await expect(page.getByRole("heading", { name: /business model/i })).toBeVisible();
  // The hosted build runs with paid plans off (the default), so the docs promise no price.
  await expect(page.getByText(/ClassLoop is free for every teacher/i)).toBeVisible();
  await expect(page.getByText(/\$3\.99|Teacher Pro/i)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /launch gates/i })).toBeVisible();

  await gotoHostedRoute(page, "/?demoOnly=1");
  const downloadRouteHeading = page.getByRole("heading", { name: /download classloop/i });
  await expect(downloadRouteHeading).toBeVisible();
  await expect(page.getByRole("heading", { name: /use the pwa for fast after-class cleanup/i })).toBeVisible();
  await expect(page.getByRole("region", { name: /hosted pwa launch checklist/i })).toBeVisible();
  await expect(page.getByRole("heading", { name: /zoom transcript first/i })).toBeVisible();
  await expect(page.getByRole("heading", { name: /teacher review stays central/i })).toBeVisible();
  await expect(page.getByRole("heading", { name: /manual sharing stays explicit/i })).toBeVisible();
  await expect(page.getByText(/copy or export only the reviewed class recap/i)).toBeVisible();
  const addToPhoneButton = page.locator(".landing-mobile-band").getByRole("button", { name: /^add to phone$/i });
  await expect(addToPhoneButton).toBeVisible();
  await addToPhoneButton.click();
  const installMessage = /home screen|install app|install menu|already running|added|share then add to home screen|browser menu/i;
  const statusMessage = page.getByRole("status").filter({ hasText: installMessage });
  if (await statusMessage.isVisible().catch(() => false)) {
    await expect(statusMessage).toBeVisible();
  } else {
    await expect(page.locator("p.landing-message, [role='status']").filter({ hasText: installMessage }).first()).toBeVisible();
  }
  const revealInstallers = page.getByRole("button", { name: /not your system|view desktop installers/i }).first();
  if (await revealInstallers.isVisible().catch(() => false)) {
    await revealInstallers.click();
  }
  const platformDownloads = page.locator(".landing-platform-list");
  await expect(platformDownloads).toBeVisible();
  await expectContrast(page, [
    ".landing-mobile-card h2",
    ".landing-mobile-card p",
    ".mobile-step span",
    ".landing-pwa-checklist h2",
    ".landing-pwa-checklist p",
    ".landing-download-band h2",
    ".landing-download-band p",
  ]);

  // Branch on the manifest itself: the buttons read "Packaging pending" until its fetch resolves.
  const downloadsManifest = await (await page.request.get("/classloop-downloads.json")).json();
  const readyDownloads = Boolean(downloadsManifest.macos?.arm64Url);
  if (!readyDownloads) {
    await expect(platformDownloads.getByRole("button", { name: /macos.*packaging pending/i })).toBeVisible();
    await expect(platformDownloads.getByRole("button", { name: /windows.*packaging pending/i })).toBeVisible();
    await expect(platformDownloads.getByRole("button", { name: /linux.*packaging pending/i })).toBeVisible();
  } else {
    await expect(platformDownloads.getByText(/download ready/i).first()).toBeVisible();
    const appleSiliconDmg = platformDownloads.getByRole("button", { name: /macOS Swift app \(Apple silicon DMG\)/i });
    await expect(appleSiliconDmg).toBeVisible();
    await expect(appleSiliconDmg).toContainText(/Recommended default/i);
    await expect(appleSiliconDmg).toContainText(/Native Swift macOS app/i);
    const swiftSource = platformDownloads.getByRole("button", { name: /macOS Swift source/i });
    await expect(swiftSource).toBeVisible();
    await expect(swiftSource).toContainText(/Source ready/i);
    await expect(swiftSource).toContainText(/npm run package:mac/i);
    await expect(platformDownloads.getByRole("button", { name: /macOS \(Intel/i })).toHaveCount(0);
  }

  const manifest = await page.request.get("/manifest.webmanifest");
  expect(manifest.ok()).toBeTruthy();
  const manifestJson = await manifest.json();
  expect(manifestJson.display).toBe("standalone");
  expect(manifestJson.description).toContain("shared resources");
  expect(manifestJson.start_url).toContain("source=pwa");
  expect(manifestJson.icons?.map((icon: { src: string }) => icon.src)).toContain("/classloop-app-icon-512.png");
  expect(manifestJson.shortcuts?.map((shortcut: { name: string }) => shortcut.name)).toContain("Download ClassLoop");

  const serviceWorker = await page.request.get("/sw.js");
  expect(serviceWorker.ok()).toBeTruthy();
  const serviceWorkerText = await serviceWorker.text();
  expect(serviceWorkerText).toContain("classloop-mobile-shell");
  const shellAssetsBlock = serviceWorkerText.match(/const SHELL_ASSETS = \[[\s\S]*?\];/)?.[0] ?? "";
  expect(shellAssetsBlock).not.toContain("/classloop-downloads.json");
  expect(serviceWorkerText).toContain('requestUrl.pathname === "/classloop-downloads.json"');
  expect(serviceWorkerText).toContain('requestUrl.pathname === "/classloop-template-links.json"');
  expect(serviceWorkerText).toContain('cache.put("/", shellCopy)');
  expect(shellAssetsBlock).not.toContain("/abyssal-");

  if (readyDownloads) {
    const firstReadyDownload = platformDownloads.getByRole("button").filter({ hasText: /download ready/i }).first();
    await expect(firstReadyDownload).toBeVisible();
  } else {
    // A "packaging pending" button must explain itself, never start a download.
    await platformDownloads.getByRole("button", { name: /macos.*packaging pending/i }).click();
    await expect(page.getByRole("status").filter({ hasText: /macos packaging pending/i })).toBeVisible();
  }

  await gotoHostedRoute(page, "/?demoOnly=1#/features");
  await page.getByRole("button", { name: /open web demo|open demo/i }).first().click();
  await expect(page.getByRole("heading", { name: /try classloop as a teacher or student/i })).toBeVisible();
  await expect(page.getByRole("button", { name: /demo teacher side/i })).toBeVisible();
  await expect(page.getByRole("button", { name: /demo student side/i })).toBeVisible();
  await expect(page.getByPlaceholder("name@example.com")).toHaveCount(0);
  await expect(page.getByPlaceholder("Enter password")).toHaveCount(0);

  await page.getByRole("button", { name: /demo teacher side/i }).click();
  const walkthroughDialog = page.getByRole("dialog", { name: /classloop guided walkthrough/i });
  await walkthroughDialog.waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
  if (await walkthroughDialog.isVisible().catch(() => false)) {
    const skipButton = walkthroughDialog.getByRole("button", { name: /skip/i });
    await skipButton.click({ force: true, timeout: 5_000 }).catch(async () => {
      await skipButton.dispatchEvent("click").catch(() => undefined);
    });
    await walkthroughDialog.waitFor({ state: "hidden", timeout: 5_000 }).catch(() => undefined);
  } else {
    await expect(page.getByLabel(/open interactive walkthrough/i)).toBeVisible();
  }
  await expect(page.getByText(/You are on a demo account/i)).toBeVisible();
  await expect(page.getByRole("button", { name: /^plan options$/i })).toHaveCount(0);
  await page.getByRole("button", { name: /^cloud sync$/i }).click();
  await expect(page.locator('iframe[src*="stripe"]')).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 2, name: /^cloud sync\.$/i })).toBeVisible();
  await expect(page.getByText(/Upgrade to Pro|Demo account upgrades/i)).toHaveCount(0);
  await expect(page.locator(".nav-list").getByRole("button", { name: /^Integrations$/i })).toHaveCount(0);
  await expect(page.getByText(/Setup status|MCP config id/i)).toHaveCount(0);
  await page.evaluate(() => {
    window.location.hash = "#/integrations";
  });
  await expect(page.getByText("Today in ClassLoop")).toBeVisible();
  await expect(page.getByTestId("integration-page")).toHaveCount(0);
});

test("hosted public screenshots and privacy routes expose compliance boundaries", async ({ page }) => {
  await gotoHostedRoute(page, "/?demoOnly=1#/screenshots");
  await expect(page.getByRole("heading", { name: /screenshots: how classloop works/i })).toBeVisible();
  await expect(page.getByRole("img", { name: /teacher import and review screen/i })).toBeVisible();
  await expect(page.getByRole("img", { name: /student dashboard/i })).toBeVisible();
  await expect(page.getByRole("img", { name: /teacher analytics screen/i })).toBeVisible();
  await page.waitForFunction(() => {
    const images = Array.from(document.querySelectorAll<HTMLImageElement>(".landing-screenshot-card img"));
    return (
      images.length === 3 &&
      images.every((image) => image.complete && image.naturalWidth > 100 && image.naturalHeight > 100)
    );
  });
  const screenshotImageStates = await page.locator(".landing-screenshot-card img").evaluateAll((images) =>
    images.map((image) => {
      const screenshot = image as HTMLImageElement;
      return {
        complete: screenshot.complete,
        naturalHeight: screenshot.naturalHeight,
        naturalWidth: screenshot.naturalWidth,
      };
    }),
  );
  expect(screenshotImageStates).toHaveLength(3);
  expect(screenshotImageStates.every((image) => image.complete && image.naturalWidth > 100 && image.naturalHeight > 100)).toBeTruthy();
  for (const screenshotPath of [
    "/screenshots/classloop-import-review.svg",
    "/screenshots/classloop-student-dashboard.svg",
    "/screenshots/classloop-analytics.svg",
  ]) {
    const response = await page.request.get(screenshotPath);
    expect(response.ok()).toBeTruthy();
  }

  await gotoHostedRoute(page, "/?demoOnly=1#/privacy");
  await expect(page.getByRole("heading", { name: /classloop privacy policy/i })).toBeVisible();
  await expect(page.getByRole("heading", { name: /local desktop data/i })).toBeVisible();
  await expect(page.getByRole("heading", { name: /no training on student records/i })).toBeVisible();
  await expect(page.getByRole("heading", { name: /retention and exports/i })).toBeVisible();
  await expect(page.getByRole("heading", { name: /hosted demo boundary and school readiness/i })).toBeVisible();
  await expect(page.getByText(/sample accounts only/i)).toBeVisible();
  await expect(page.getByText(/deleted on request/i)).toBeVisible();
  await expect(page.getByText(/COPPA, FERPA, PPRA/i)).toBeVisible();
  await expect(page.getByPlaceholder("name@example.com")).toHaveCount(0);
  await expect(page.getByPlaceholder("Enter password")).toHaveCount(0);
  await expectNoUnnamedInteractive(page, ".landing-page");
  await expectContrast(page, [
    ".landing-page-header h1",
    ".landing-page-header p",
    ".landing-feature-band h2",
    ".landing-feature-band p",
    ".landing-policy-panel h2",
    ".landing-policy-panel p",
  ]);

  await gotoHostedRoute(page, "/?demoOnly=1#/terms");
  await expect(page.getByRole("heading", { name: /classloop terms of use/i })).toBeVisible();
  await expect(page.getByRole("heading", { name: /service scope/i })).toBeVisible();
  await expect(page.getByRole("heading", { name: /sample hosted demo/i })).toBeVisible();
  await expect(page.getByRole("heading", { name: /teacher review responsibility/i })).toBeVisible();
  await expect(page.getByText(/not an official gradebook/i)).toBeVisible();
  await expectNoUnnamedInteractive(page, ".landing-page");

  await gotoHostedRoute(page, "/?demoOnly=1#/eula");
  await expect(page.getByRole("heading", { name: /classloop desktop eula/i })).toBeVisible();
  await expect(page.getByRole("heading", { name: /unsigned builds/i })).toBeVisible();
  await expect(page.getByText(/manual install-over-replace/i)).toBeVisible();
  await expectNoUnnamedInteractive(page, ".landing-page");

  const supportFeedbackPayloads: any[] = [];
  await page.route("**/api/feedback", async (route) => {
    supportFeedbackPayloads.push(route.request().postDataJSON());
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, notified: true }),
    });
  });
  await gotoHostedRoute(page, "/?demoOnly=1#/support");
  await expect(page.getByRole("heading", { name: /classloop support/i })).toBeVisible();
  await expect(page.getByText(/rushilcpm02@gmail.com/i)).toBeVisible();
  await expect(page.getByRole("region", { name: /classloop installer feedback/i })).toBeVisible();
  await page.getByLabel("Platform").selectOption("windows");
  await page.getByLabel("Problem").selectOption("app_wont_open");
  await page.getByLabel("Email for follow-up").fill("tester@classloop.test");
  await page.getByLabel("What happened?").fill("Windows clean machine opened the installer but the app would not start after first launch.");
  await page.getByRole("button", { name: /send report/i }).click();
  await expect(page.getByRole("status").filter({ hasText: /installer report sent to classloop support/i })).toBeVisible();
  expect(supportFeedbackPayloads).toHaveLength(1);
  expect(supportFeedbackPayloads[0].source).toBe("download_install_feedback");
  expect(supportFeedbackPayloads[0].metadata.platform).toBe("windows");
  expect(supportFeedbackPayloads[0].metadata.issueType).toBe("app_wont_open");
  expect(JSON.stringify(supportFeedbackPayloads[0])).not.toContain("maya@classloop.demo");
});

test("service worker refreshes mutable files and the offline shell", async ({ page }) => {
  await gotoHostedRoute(page, "/?demoOnly=1");
  // Loopback builds never register the worker on their own, so register it here to exercise the real fetch handler.
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
  });
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);

  const templateLinks = await page.evaluate(async () => {
    const shellCache = (await caches.keys()).find((name) => name.startsWith("classloop-mobile-shell"));
    const cache = await caches.open(shellCache!);
    await cache.put("/classloop-template-links.json", new Response('{"stale":true}', { headers: { "Content-Type": "application/json" } }));
    await cache.put("/", new Response("stale offline shell", { headers: { "Content-Type": "text/html" } }));
    const response = await fetch("/classloop-template-links.json", { cache: "no-store" });
    return response.json();
  });
  expect(templateLinks.stale, "template links must come from the network, not a stale cache entry").toBeUndefined();

  await gotoHostedRoute(page, "/?demoOnly=1");
  await expect
    .poll(() => page.evaluate(async () => (await (await caches.match("/"))?.text()) ?? ""), {
      message: "a successful navigation must refresh the cached offline shell",
    })
    .toContain('<div id="root">');
});
