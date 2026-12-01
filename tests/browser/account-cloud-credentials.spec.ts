import { expect, test, type Page } from "@playwright/test";

type SeedAccount = {
  email: string;
  password: string;
  cloudLinked?: boolean;
  cloudVerificationPending?: boolean;
  pendingCloudEmail?: string;
  className?: string;
};

type CloudCall = { kind: "token" | "update"; body: Record<string, unknown> };

const teacherName = "Credentials Teacher";

async function seedTeacher(page: Page, account: SeedAccount) {
  await page.goto("/#/dashboard");
  await page.evaluate(async ({ email, password, className, ...flags }) => {
    localStorage.clear();
    sessionStorage.clear();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(password));
    const passwordHash = Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    const timestamp = "2026-07-28T12:00:00.000Z";
    localStorage.setItem(
      "classloop:accounts:v1",
      JSON.stringify([
        { id: "teacher-credentials", role: "teacher", email, name: "Credentials Teacher", passwordHash, createdAt: timestamp, ...flags },
      ]),
    );
    if (className) {
      localStorage.setItem(
        "classloop:class-groups:v1",
        JSON.stringify([
          {
            id: "credentials-class",
            ownerEmail: email,
            name: className,
            description: "",
            defaultSessionType: "General classroom",
            students: [],
            createdAt: timestamp,
            updatedAt: timestamp,
          },
        ]),
      );
    }
  }, account);
  await page.reload();
}

async function signIn(page: Page, email: string, password: string) {
  const heading = page.getByText(/Sign in to ClassLoop/i);
  if (!(await heading.isVisible().catch(() => false))) {
    await page.waitForSelector(".auth-entry-actions, .auth-mode-link", { timeout: 15_000 });
    const logIn = page.locator(".auth-entry-actions").getByRole("button", { name: /^log in$/i });
    if (await logIn.isVisible().catch(() => false)) await logIn.click();
    else await page.locator(".auth-mode-link").click();
  }
  await page.getByRole("tab", { name: /^class$/i }).click();
  await page.getByRole("tab", { name: /^teacher$/i }).click();
  await page.getByPlaceholder("name@example.com").fill(email);
  await page.getByPlaceholder("Enter password").fill(password);
  await page.locator("form.login-form button[type='submit']").click();
}

// Supabase auth that only accepts each email's current cloud password, like the real service.
async function mockCloudPasswords(
  page: Page,
  passwords: Record<string, string>,
  { failUpdate = false, rejectEmailChange = false } = {},
) {
  const calls: CloudCall[] = [];
  let signedInEmail = "";
  const userFor = (email: string) => ({
    id: "00000000-0000-4000-8000-000000000555",
    aud: "authenticated",
    role: "authenticated",
    email,
    email_confirmed_at: "2026-07-28T12:00:00.000Z",
    confirmed_at: "2026-07-28T12:00:00.000Z",
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: { role: "teacher", name: teacherName },
    identities: [],
    created_at: "2026-07-28T12:00:00.000Z",
    updated_at: "2026-07-28T12:00:00.000Z",
  });
  await page.route("**/auth/v1/token**", async (route) => {
    const body = route.request().postDataJSON() as { email: string; password: string };
    calls.push({ kind: "token", body });
    if (passwords[body.email] !== body.password) {
      await route.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({ code: "invalid_credentials", msg: "Invalid login credentials" }),
      });
      return;
    }
    signedInEmail = body.email;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        access_token: `credentials-token-${body.email}`,
        token_type: "bearer",
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        refresh_token: "credentials-refresh-token",
        user: userFor(body.email),
      }),
    });
  });
  await page.route("**/auth/v1/user**", async (route) => {
    const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    calls.push({ kind: "update", body });
    if (failUpdate) {
      await route.fulfill({
        status: 422,
        contentType: "application/json",
        body: JSON.stringify({ code: "same_password", msg: "New password should be different." }),
      });
      return;
    }
    if (rejectEmailChange && typeof body.email === "string") {
      await route.fulfill({
        status: 422,
        contentType: "application/json",
        body: JSON.stringify({ code: "email_exists", msg: "A user with this email address has already been registered" }),
      });
      return;
    }
    if (typeof body.password === "string") passwords[signedInEmail] = body.password;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(userFor(signedInEmail)) });
  });
  await page.route("**/auth/v1/logout**", (route) => route.fulfill({ status: 204, body: "" }));
  await page.route("**/api/profile", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        email: signedInEmail,
        role: "teacher",
        billingProfile: { tier: "free", status: "not_configured" },
        noTrainingOnStudentData: true,
      }),
    }),
  );
  return calls;
}

async function changePassword(page: Page, currentPassword: string, newPassword: string) {
  await page.getByRole("button", { name: teacherName }).click();
  const profile = page.locator(".profile-menu");
  await profile.getByPlaceholder(/Required to change email or password/i).fill(currentPassword);
  await profile.getByLabel(/^New password$/i).fill(newPassword);
  await profile.getByLabel(/^Confirm new password$/i).fill(newPassword);
  await profile.getByRole("button", { name: /save settings/i }).click();
  return profile;
}

async function signOut(page: Page) {
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /sign out/i }).click();
  await expect(page.getByText(/Sign in to ClassLoop|Log in/i).first()).toBeVisible();
}

test.describe("Cloud-linked account credentials", () => {
  test.beforeEach(async ({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Account credential coverage only needs one browser project.");
  });

  test("changing the password updates the cloud password before the local one", async ({ page }) => {
    const email = `linked-password-${Date.now().toString(36)}@classloop.test`;
    const passwords = { [email]: "linked-current-pass" };
    const calls = await mockCloudPasswords(page, passwords);
    await seedTeacher(page, { email, password: "linked-current-pass", cloudLinked: true });
    await signIn(page, email, "linked-current-pass");
    await expect(page.getByText("Today in ClassLoop")).toBeVisible({ timeout: 15_000 });

    const profile = await changePassword(page, "linked-current-pass", "linked-new-pass");
    await expect(profile).toContainText(/Password updated on this device.*cloud password was updated too/i);
    expect(calls.map((call) => call.kind)).toEqual(["token", "update"]);
    expect(calls[1].body).toMatchObject({ password: "linked-new-pass" });
    expect(passwords[email]).toBe("linked-new-pass");

    await signOut(page);
    await signIn(page, email, "linked-new-pass");
    await expect(page.getByText("Today in ClassLoop")).toBeVisible({ timeout: 15_000 });
  });

  test("a linked account whose cloud password differs signs in locally without a second cloud sign-up", async ({ page }) => {
    const email = `linked-mismatch-${Date.now().toString(36)}@classloop.test`;
    await page.addInitScript(() => {
      (window as Window & { __CLASSLOOP_TEST_AUTO_CLOUD__?: boolean }).__CLASSLOOP_TEST_AUTO_CLOUD__ = true;
    });
    const calls = await mockCloudPasswords(page, { [email]: "mismatch-cloud-pass" });
    const signups: unknown[] = [];
    await page.route("**/auth/v1/signup**", async (route) => {
      signups.push(route.request().postDataJSON());
      // An unconfirmed sign-up (no session) is what would mark the login pending.
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ id: "00000000-0000-4000-8000-000000000556", aud: "authenticated", email, identities: [] }),
      });
    });
    await seedTeacher(page, { email, password: "mismatch-local-pass", cloudLinked: true });
    await signIn(page, email, "mismatch-local-pass");

    await expect(page.getByText("Today in ClassLoop")).toBeVisible({ timeout: 15_000 });
    await expect(page.locator(".workspace-recovery-notice")).toContainText(/Cloud sync not connected/i);
    expect(calls.map((call) => call.kind)).toEqual(["token"]);
    expect(signups).toHaveLength(0);
    await expect(page.getByText(/Check your email inbox for the ClassLoop confirmation link/i)).toHaveCount(0);

    // Upgrade to Pro must not sign up again either, or it waits for a confirmation email that never comes.
    await page.getByRole("button", { name: /^plan options$/i }).click();
    await page.getByRole("button", { name: /^upgrade to pro$/i }).click();
    await expect(page.getByText(/could not sign in to cloud sync with this device's password/i)).toBeVisible();
    await expect(page.getByText(/Confirm your email before checkout continues/i)).toHaveCount(0);
    expect(signups).toHaveLength(0);
  });

  test("a failed cloud password update leaves the local password unchanged", async ({ page }) => {
    const email = `linked-failure-${Date.now().toString(36)}@classloop.test`;
    await mockCloudPasswords(page, { [email]: "failure-current-pass" }, { failUpdate: true });
    await seedTeacher(page, { email, password: "failure-current-pass", cloudLinked: true });
    await signIn(page, email, "failure-current-pass");
    await expect(page.getByText("Today in ClassLoop")).toBeVisible({ timeout: 15_000 });

    const profile = await changePassword(page, "failure-current-pass", "failure-new-pass");
    await expect(profile).toContainText(/could not update your cloud password, so nothing was changed/i);

    await signOut(page);
    await signIn(page, email, "failure-new-pass");
    await expect(page.getByText(/Password is incorrect/i)).toBeVisible();
    await signIn(page, email, "failure-current-pass");
    await expect(page.getByText("Today in ClassLoop")).toBeVisible({ timeout: 15_000 });
  });

  test("a failed email change after the cloud password changed still saves the new local password", async ({ page }) => {
    const email = `linked-combined-${Date.now().toString(36)}@classloop.test`;
    const passwords = { [email]: "combined-current-pass" };
    await mockCloudPasswords(page, passwords, { rejectEmailChange: true });
    await seedTeacher(page, { email, password: "combined-current-pass", cloudLinked: true });
    await signIn(page, email, "combined-current-pass");
    await expect(page.getByText("Today in ClassLoop")).toBeVisible({ timeout: 15_000 });

    await page.getByRole("button", { name: teacherName }).click();
    const profile = page.locator(".profile-menu");
    await profile.getByLabel(/^Email$/i).fill(`taken-${email}`);
    await profile.getByPlaceholder(/Required to change email or password/i).fill("combined-current-pass");
    await profile.getByLabel(/^New password$/i).fill("combined-new-pass");
    await profile.getByLabel(/^Confirm new password$/i).fill("combined-new-pass");
    await profile.getByRole("button", { name: /save settings/i }).click();
    await expect(profile).toContainText(/already connected.*email was not changed.*new password is saved/i);
    expect(passwords[email]).toBe("combined-new-pass");

    // The local login follows the cloud password, so the two never drift apart.
    await signOut(page);
    await signIn(page, email, "combined-current-pass");
    await expect(page.getByText(/Password is incorrect/i)).toBeVisible();
    await signIn(page, email, "combined-new-pass");
    await expect(page.getByText("Today in ClassLoop")).toBeVisible({ timeout: 15_000 });
    await expect(page.locator(".workspace-recovery-notice")).toHaveCount(0);
  });

  test("a confirmed email change keeps the workspace only for the matching password", async ({ page }) => {
    const runId = Date.now().toString(36);
    const oldEmail = `moved-old-${runId}@classloop.test`;
    const newEmail = `moved-new-${runId}@classloop.test`;
    const className = `Moved class ${runId}`;
    const passwords = { [newEmail]: "moved-cloud-pass" };
    await mockCloudPasswords(page, passwords);

    // Someone else holds the new address in the cloud with a different password: no workspace for them.
    passwords[newEmail] = "someone-else-pass";
    await seedTeacher(page, {
      email: oldEmail,
      password: "moved-cloud-pass",
      cloudLinked: true,
      cloudVerificationPending: true,
      pendingCloudEmail: newEmail,
      className,
    });
    await signIn(page, newEmail, "someone-else-pass");
    await expect(page.getByText("Today in ClassLoop")).toBeVisible({ timeout: 15_000 });
    await page.getByRole("button", { name: /^classes$/i }).click();
    await expect(page.getByText(className, { exact: true })).toHaveCount(0);

    // The owner confirms the change and signs in with the new address and their password.
    passwords[newEmail] = "moved-cloud-pass";
    await seedTeacher(page, {
      email: oldEmail,
      password: "moved-cloud-pass",
      cloudLinked: true,
      cloudVerificationPending: true,
      pendingCloudEmail: newEmail,
      className,
    });
    await signIn(page, newEmail, "moved-cloud-pass");
    await expect(page.getByText("Today in ClassLoop")).toBeVisible({ timeout: 15_000 });
    await page.getByRole("button", { name: /^classes$/i }).click();
    await expect(page.getByText(className, { exact: true })).toBeVisible();
  });

  test("an account that never confirmed its sign-up email can fix a typo in it", async ({ page }) => {
    const runId = Date.now().toString(36);
    const typoEmail = `teacher-${runId}@shcool.test`;
    const fixedEmail = `teacher-${runId}@school.test`;
    const className = `Typo class ${runId}`;
    // No cloud user owns either address with a confirmed email, so no cloud password matches.
    const calls = await mockCloudPasswords(page, {});
    const signups: Array<{ email?: string }> = [];
    await page.route("**/auth/v1/signup**", async (route) => {
      signups.push(route.request().postDataJSON() as { email?: string });
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ id: "00000000-0000-4000-8000-000000000557", aud: "authenticated", email: fixedEmail, identities: [] }),
      });
    });
    await seedTeacher(page, {
      email: typoEmail,
      password: "typo-pass-123",
      cloudVerificationPending: true,
      pendingCloudEmail: typoEmail,
      className,
    });
    await signIn(page, typoEmail, "typo-pass-123");
    await expect(page.getByText("Today in ClassLoop")).toBeVisible({ timeout: 15_000 });

    await page.getByRole("button", { name: teacherName }).click();
    const profile = page.locator(".profile-menu");
    await profile.getByLabel(/^Email$/i).fill(fixedEmail);
    await profile.getByPlaceholder(/Required to change email or password/i).fill("typo-pass-123");
    await profile.getByRole("button", { name: /save settings/i }).click();
    await expect(profile).toContainText(`Email changed to ${fixedEmail}. Confirm it from the email ClassLoop sent there`);
    // The cloud account starts at the corrected address; the typo address gets no more confirmation emails.
    expect(signups.map((signup) => signup.email)).toEqual([fixedEmail]);
    expect(calls.filter((call) => call.kind === "update")).toEqual([]);

    await signOut(page);
    await signIn(page, fixedEmail, "typo-pass-123");
    await expect(page.getByText("Today in ClassLoop")).toBeVisible({ timeout: 15_000 });
    await page.getByRole("button", { name: /^classes$/i }).click();
    await expect(page.getByText(className, { exact: true })).toBeVisible();
  });
});
