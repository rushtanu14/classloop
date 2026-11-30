import { expect, test, type Page } from "@playwright/test";

// West of UTC is where a UTC date string and the local day disagree for most of the school day.
test.use({ timezoneId: "America/Los_Angeles" });

async function signInAsDemoTeacher(page: Page) {
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await page.goto("/#/dashboard");
  await page.waitForSelector(".auth-entry-actions, .auth-mode-link", { timeout: 15_000 });
  const entryLogin = page.locator(".auth-entry-actions").getByRole("button", { name: /^log in$/i });
  if (await entryLogin.isVisible().catch(() => false)) await entryLogin.click();
  else await page.locator(".auth-mode-link").click();
  await page.getByRole("tab", { name: /^class$/i }).click();
  await page.getByRole("tab", { name: /^teacher$/i }).click();
  await page.getByPlaceholder("name@example.com").fill("teacher@classloop.demo");
  await page.getByPlaceholder("Enter password").fill("classloop-teacher");
  await page.locator("form.login-form button[type='submit']").click();
  const walkthrough = page.getByRole("dialog", { name: /classloop guided walkthrough/i });
  await walkthrough.waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
  if (await walkthrough.isVisible().catch(() => false)) {
    await walkthrough.getByRole("button", { name: /skip/i }).click({ force: true });
  }
}

test("free daily limit counts a draft generated in the morning west of UTC", async ({ page }) => {
  // 10:00 in Los Angeles. A UTC "YYYY-MM-DD" read as UTC midnight lands on the previous local day,
  // so before the fix this draft never counted toward the 1-session-per-day free limit.
  await page.clock.setFixedTime(new Date("2026-04-28T17:00:00Z"));
  await signInAsDemoTeacher(page);

  await page.getByRole("button", { name: /new session/i }).first().click();
  await page.getByRole("button", { name: /use geometry sample/i }).click();
  await page.getByRole("button", { name: /generate draft/i }).click();
  await expect(page.locator(".review-page")).toBeVisible({ timeout: 20_000 });

  await page.goto("/#/new-session");
  await page.getByRole("button", { name: /use geometry sample/i }).click();
  await expect(page.getByRole("button", { name: /generate draft/i })).toBeDisabled();
  await expect(page.getByText(/Free accounts can generate 1 session per day/i)).toBeVisible();
});

test("speaker link control waits for the teacher to choose a student", async ({ page }) => {
  await signInAsDemoTeacher(page);
  await page.getByRole("button", { name: /new session/i }).first().click();
  await page.getByLabel(/paste transcript text/i).fill(`Unknown Guest: I am observing from the district team.
Maya iPad: I can explain why the equivalent fractions stay balanced.`);
  const summary = page.locator(".summary-input-card");
  await summary.getByLabel(/^Roster$/i).fill("Uma Patel, uma@classloop.test\nMaya Chen, maya@classloop.test");
  await page.getByRole("button", { name: /generate draft/i }).click();
  await expect(page.locator(".review-page")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("tab", { name: /roster & matching/i }).click();

  // "Unknown Guest" only shares a first letter with Uma: no suggestion, so nothing is preselected.
  const guestCard = page.locator(".participant-card").filter({ has: page.getByRole("heading", { name: "Unknown Guest", exact: true }) });
  const guestSelect = guestCard.locator("select");
  await expect(guestSelect).toHaveValue("");
  await expect(guestCard.getByRole("button", { name: /link name/i })).toBeDisabled();
  await expect(guestSelect).toHaveAccessibleName(/roster student to link with unknown guest/i);

  const mayaCard = page.locator(".participant-card").filter({ has: page.getByRole("heading", { name: "Maya iPad", exact: true }) });
  await expect(mayaCard.locator("select option:checked")).toHaveText("Maya Chen");
  await expect(mayaCard.getByRole("button", { name: /link name/i })).toBeEnabled();

  await guestSelect.selectOption({ label: "Uma Patel" });
  await expect(guestCard.getByRole("button", { name: /link name/i })).toBeEnabled();
});
