import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  expectContrast,
  expectKeyboardFocusOrder,
  expectNoUnnamedInteractive,
  expectReadableMobileLayout,
} from "./accessibility-helpers";

const teacherEmail = "teacher@classloop.demo";
const teacherPassword = "classloop-teacher";
const studentEmail = "maya@classloop.demo";
const studentPassword = "classloop-student";

// Home route only: the other landing selectors live on their own routes and are checked there.
const landingContrastSelectors = [".landing-hero h1", ".landing-primary"];

const loginContrastSelectors = [
  ".login-panel h1",
  ".login-copy p",
  ".field > span",
  ".role-tabs button.active",
  ".primary-button",
  ".text-button",
  ".security-card p",
];

async function resetBrowser(page: Page) {
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await page.goto("/#/dashboard");
  await openSignInForm(page);
  await chooseAuthRole(page, "teacher");
}

async function openSignInForm(page: Page) {
  const signInHeading = page.getByText(/Sign in to ClassLoop/i);
  if (await signInHeading.isVisible().catch(() => false)) return;
  await page.waitForSelector(".auth-entry-actions, .auth-mode-link", { timeout: 15_000 });
  const entryLogin = page.locator(".auth-entry-actions").getByRole("button", { name: /^log in$/i });
  if (await entryLogin.isVisible().catch(() => false)) {
    await entryLogin.click();
  } else {
    await page.locator(".auth-mode-link").click();
  }
  await expect(signInHeading).toBeVisible();
}

async function chooseAuthRole(page: Page, role: "teacher" | "student") {
  await page.getByRole("tab", { name: /^class$/i }).click();
  await page.getByRole("tab", { name: role === "teacher" ? /^teacher$/i : /^student$/i }).click();
  await expect(page.getByPlaceholder("name@example.com")).toBeVisible();
}

async function skipAutoWalkthrough(page: Page) {
  const dialog = page.getByRole("dialog", { name: /classloop guided walkthrough/i });
  await dialog.waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.getByRole("button", { name: /skip/i }).click();
  }
}

async function signIn(page: Page, role: "teacher" | "student") {
  await resetBrowser(page);
  await chooseAuthRole(page, role);
  await page.getByPlaceholder("name@example.com").fill(role === "teacher" ? teacherEmail : studentEmail);
  await page.getByPlaceholder("Enter password").fill(role === "teacher" ? teacherPassword : studentPassword);
  await page.locator("form.login-form button[type='submit']").click();
  await skipAutoWalkthrough(page);
}

async function expectFocusInside(dialog: Locator) {
  await expect.poll(() => dialog.evaluate((node) => node.contains(document.activeElement))).toBe(true);
}

// Tab and Shift+Tab past every control in the dialog and expect focus to wrap instead of leaving it.
async function expectTabTrapped(page: Page, dialog: Locator) {
  const stops = await dialog.locator("button:not([disabled]), input:not([disabled]), select, textarea, a[href]").count();
  for (let index = 0; index <= stops; index += 1) {
    await page.keyboard.press("Tab");
    await expectFocusInside(dialog);
  }
  for (let index = 0; index <= stops; index += 1) {
    await page.keyboard.press("Shift+Tab");
    await expectFocusInside(dialog);
  }
}

async function generateDraft(page: Page, transcript?: string) {
  await page.getByRole("button", { name: /new session/i }).first().click();
  if (transcript) {
    await page.getByLabel(/paste transcript text/i).fill(transcript);
  } else {
    await page.getByRole("button", { name: /use geometry sample/i }).click();
  }
  await page.getByRole("button", { name: /generate draft/i }).click();
  await expect(page.locator(".review-page")).toBeVisible({ timeout: 20_000 });
}

async function chooseTheme(page: Page, name: RegExp, key: string) {
  await page.goto("/#/appearance");
  await page.getByRole("button", { name }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", key);
}

test.describe("WCAG-targeted accessibility checks", () => {
  test("login and student completion support keyboard navigation, focus order, labels, contrast, and announcements", async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Runs once on desktop; PWA/mobile WCAG checks run in their own tests.");

    await resetBrowser(page);
    await expectNoUnnamedInteractive(page, ".login-panel");
    await expect(
      page.getByRole("tablist", { name: /choose workspace type/i }).getByRole("tab", { name: /class/i }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(
      page.getByRole("tablist", { name: /choose class role/i }).getByRole("tab", { name: /teacher/i }),
    ).toHaveAttribute("aria-selected", "true");
    await expectKeyboardFocusOrder(page, [
      /Create account$/,
      /^Individual$/,
      /^Class$/,
      /^Teacher$/,
      /^Student$/,
      /Email name@example.com/,
      /Password Enter password/,
      /^Show password$/,
      /^Forgot password\?$/,
      /^Sign in$/,
    ]);
    await expectContrast(page, loginContrastSelectors);

    // Arrow keys move between tabs and select them.
    await page.getByRole("tab", { name: /^teacher$/i }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("tab", { name: /^student$/i })).toBeFocused();
    await expect(page.getByRole("tab", { name: /^student$/i })).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByRole("tab", { name: /^teacher$/i })).toHaveAttribute("aria-selected", "true");

    await expect(page.getByPlaceholder("Enter password")).toHaveAttribute("autocomplete", "current-password");
    await page.getByPlaceholder("name@example.com").fill(teacherEmail);
    await page.getByPlaceholder("Enter password").fill("not-the-password");
    await page.locator("form.login-form button[type='submit']").click();
    await expect(page.locator(".login-panel").getByRole("alert")).toBeVisible();

    await signIn(page, "student");
    await expectNoUnnamedInteractive(page, ".app-shell");
    await page.getByRole("button", { name: /open detail/i }).first().click();
    const liveRegion = page.locator(".checkin-celebration[aria-live='polite']");
    await expect(liveRegion).toBeVisible();
    const checkInButton = liveRegion.getByRole("button", { name: /complete check-in|completed/i });
    if (!/completed/i.test((await checkInButton.textContent()) ?? "")) {
      await checkInButton.click();
    }
    await expect(liveRegion.getByRole("button", { name: /completed/i })).toBeVisible();
  });

  test("landing PWA install controls expose names, contrast, and screen-reader status announcements", async ({ page }) => {
    await page.goto("/?demoOnly=1#/home");
    await expect(page.getByRole("heading", { name: /^ClassLoop$/i })).toBeVisible();
    await expect(page.locator(".landing-page-home button")).toHaveCount(1);
    await expect(page.getByRole("button", { name: /^open demo$/i })).toHaveCount(0);

    await expectNoUnnamedInteractive(page, ".landing-page");
    await expectContrast(page, landingContrastSelectors);

    await expect(page.locator(".landing-hero").getByRole("button", { name: /^upgrade to pro$/i })).toBeVisible();

    await page.goto("/#/download");
    if ((page.viewportSize()?.width ?? 0) > 920) {
      await expect(page.getByRole("button", { name: /^screenshots$/i })).toBeVisible();
      await expect(page.getByRole("button", { name: /^docs$/i })).toBeVisible();
      await expect(page.getByRole("button", { name: /^support$/i })).toBeVisible();
    }
    await expect(page.getByRole("heading", { name: /use the pwa for fast after-class cleanup/i })).toBeVisible();
    await page.locator(".landing-mobile-band").getByRole("button", { name: /^add to phone$/i }).click();
    await expect(
      page.getByRole("status").filter({ hasText: /home screen|install app|install menu|already running|added/i }),
    ).toBeVisible();
  });

  test("screenshot gallery stays readable on a phone viewport", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 850 });
    await page.goto("/#/screenshots");
    await expect(page.getByRole("heading", { name: /screenshots: how classloop works/i })).toBeVisible();
    await expect(page.getByRole("img", { name: /teacher import and review screen/i })).toBeVisible();
    await expectReadableMobileLayout(page, ".landing-page");
    await expectContrast(page, [
      ".landing-page-header h1",
      ".landing-page-header p",
      ".landing-screenshot-card h2",
      ".landing-screenshot-card p",
      ".landing-workflow-strip h2",
      ".landing-workflow-strip p",
    ]);
  });

  test("PWA and add-to-home-screen layout stays readable on a phone viewport", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 850 });
    await page.goto("/#/download");
    await expect(page.getByRole("heading", { name: /use the pwa for fast after-class cleanup/i })).toBeVisible();

    await expectReadableMobileLayout(page, ".landing-page");
    await expectContrast(page, [
      ".landing-mobile-card h2",
      ".landing-mobile-card p",
      ".mobile-step span",
      ".landing-pwa-checklist h2",
      ".landing-pwa-checklist p",
      ".landing-download-band h2",
      ".landing-download-band p",
      ".landing-primary",
      ".landing-secondary",
    ]);
    await page.locator(".landing-mobile-band").getByRole("button", { name: /add to phone/i }).click();
    await expectContrast(page, [".landing-message"]);
    await expect(
      page.getByRole("status").filter({ hasText: /home screen|install app|install menu|already running|added/i }),
    ).toBeVisible();
    await expectReadableMobileLayout(page, ".landing-page");
  });

  test("public page changes set the document title and move focus to the new page", async ({ page }) => {
    await page.goto("/#/privacy");
    await expect(page).toHaveTitle("Privacy - ClassLoop");
    await page.locator(".landing-route-frame").getByRole("button", { name: /^terms$/i }).first().click();
    await expect(page).toHaveTitle("Terms - ClassLoop");
    await expect(page.locator(".landing-route-frame")).toBeFocused();
  });

  test("dialogs and the export menu take focus, trap Tab, close on Escape and return focus", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Keyboard dialog checks run once on desktop.");

    await resetBrowser(page);
    const forgot = page.getByRole("button", { name: /^forgot password\?$/i });
    await forgot.click();
    const resetDialog = page.getByRole("dialog", { name: /reset password/i });
    await expect(resetDialog).toBeVisible();
    await expectFocusInside(resetDialog);
    await expectTabTrapped(page, resetDialog);
    await page.keyboard.press("Escape");
    await expect(resetDialog).toHaveCount(0);
    await expect(forgot).toBeFocused();

    await page.getByPlaceholder("name@example.com").fill(teacherEmail);
    await page.getByPlaceholder("Enter password").fill(teacherPassword);
    await page.locator("form.login-form button[type='submit']").click();
    const tour = page.getByRole("dialog", { name: /classloop guided walkthrough/i });
    await tour.waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
    if (await tour.isVisible().catch(() => false)) {
      await expectFocusInside(tour);
      await page.keyboard.press("Escape");
      await expect(tour).toHaveCount(0);
    }

    await generateDraft(page);
    await page.getByRole("button", { name: /preview and publish/i }).click();
    await page.getByRole("button", { name: /publish to students/i }).click();
    const rosterDialog = page.getByRole("dialog", { name: /save this roster/i });
    await expect(rosterDialog).toBeVisible();
    await expect(rosterDialog.getByLabel(/roster name/i)).toBeFocused();
    await expectTabTrapped(page, rosterDialog);
    await page.keyboard.press("Escape");
    await expect(rosterDialog).toHaveCount(0);

    const exportButton = page.getByRole("button", { name: /^export$/i });
    await exportButton.click();
    await expect(page.getByRole("menuitem", { name: /download json/i })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: /download csv/i })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu", { name: /export options/i })).toHaveCount(0);
    await expect(exportButton).toBeFocused();
  });

  test("dark and accent themes keep warning cards, buttons and selected states readable", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Theme contrast runs once on desktop.");
    // Reduced motion turns off button colour transitions, so contrast is measured on the final theme colours.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await signIn(page, "teacher");

    for (const theme of [
      { name: /graphite focus/i, key: "graphite" },
      { name: /abyssal glass/i, key: "abyssal" },
    ]) {
      await chooseTheme(page, theme.name, theme.key);
      await expectContrast(page, [".panel h3", ".primary-button", ".theme-option.selected strong"]);
      await page.goto("/#/dashboard");
      await expectContrast(page, ["h2", ".primary-button"]);
    }

    // A transcript without a roster produces a blocking "roster needs confirmation" warning on the review page.
    await generateDraft(page, "Maya Chen: I think the fractions stay balanced.\nAarav Patel: Can we check with a number line?");
    for (const theme of [
      { name: /graphite focus/i, key: "graphite" },
      { name: /abyssal glass/i, key: "abyssal" },
    ]) {
      await chooseTheme(page, theme.name, theme.key);
      await page.goto("/#/review");
      await expect(page.locator(".import-warning-card.blocking").first()).toBeVisible();
      await expectContrast(page, [".import-warning-card strong", ".import-warning-card p", ".review-tabs button.active"]);
      await page.getByRole("tab", { name: /roster & matching/i }).click();
      // Each roster row's student-access button sits on the soft theme fill, not a hard-coded light grey.
      await expectContrast(page, [".student-access-cell .text-button"]);
    }

    await chooseTheme(page, /botanical studio/i, "botanical");
    await expectContrast(page, [".primary-button", ".theme-option.selected strong"]);
  });

  test("layout regressions: roster rows, preview editor, analytics bars, approve switches and sticky navigation", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Layout regressions run once on desktop.");
    await signIn(page, "teacher");

    // Participation switch: clicking the row title must not flip the approve checkbox.
    await generateDraft(page);
    await page.getByRole("tab", { name: /follow-up/i }).click();
    const firstSignal = page.locator(".signal-row").first();
    const approve = firstSignal.locator(".switch input");
    await expect(approve).toHaveAccessibleName(/approve .* signal for /i);
    const approvedBefore = await approve.isChecked();
    await firstSignal.locator("strong").click();
    await expect(approve).toBeChecked({ checked: approvedBefore });
    await expect(page.locator(".followup-card select").first()).toHaveAccessibleName(/status for /i);

    // Sticky sidebar stays at the top of the viewport after scrolling a long page.
    await page.evaluate(() => window.scrollTo(0, 2000));
    await expect.poll(async () => Math.round((await page.locator(".sidebar").boundingBox())?.y ?? -1)).toBe(0);

    // A finished page-enter animation must not leave a transform behind: it would make the page the containing
    // block for position: fixed dialogs rendered inside it.
    await expect(page.locator(".page-stack").first()).toHaveCSS("transform", "none");

    // Analytics: a 100%-wide participation bar keeps its gradient (a [style*="0%"] rule used to match "100%").
    await page.goto("/#/analytics");
    await page.evaluate(() => {
      const bar = document.querySelector<HTMLElement>(".analytics-bar-row i");
      if (bar) bar.style.width = "100%";
    });
    await expect(page.locator(".analytics-bar-row i").first()).not.toHaveCSS("background-image", "none");

    // Publish preview: the per-student editor fits its panel, so "Add task" is reachable (it used to overflow).
    await page.goto("/#/review");
    await page.getByRole("button", { name: /preview and publish/i }).click();
    await page.locator(".preview-diff-row").nth(1).click();
    const editor = page.locator(".student-visible-editor").first();
    await expect.poll(() => editor.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);

    // Saved roster rows (no attendance column) reflow instead of overflowing on tablets and phones.
    await page.getByRole("button", { name: /publish to students/i }).click();
    const rosterDialog = page.getByRole("dialog", { name: /save this roster/i });
    await rosterDialog.getByLabel(/roster name/i).fill("Layout check roster");
    await rosterDialog.getByRole("button", { name: /save roster/i }).click();
    for (const width of [1024, 768, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/#/rosters");
      const list = page.locator(".roster-editor-list").first();
      await expect(list).toBeVisible();
      await expect.poll(() => list.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    }
  });
});
