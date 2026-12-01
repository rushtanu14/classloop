import { createHash } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import type { Session } from "../../src/types";

// App shell regressions: per-teacher draft slots, the free daily limit, storage reads, demo mode and sign-in notices.

const legacyStorageKeys = {
  accounts: "classloop:accounts:v1",
  sessions: "classloop:sessions:v3",
} as const;

type SeedAccount = {
  id: string;
  role: "teacher" | "student";
  email: string;
  name: string;
  passwordHash: string;
  createdAt: string;
};

function makeTeacher(name: string, email: string, password: string): SeedAccount {
  return {
    id: `teacher-${email.replace(/[^a-z0-9]/gi, "-")}`,
    role: "teacher",
    email,
    name,
    passwordHash: createHash("sha256").update(password).digest("hex"),
    createdAt: new Date().toISOString(),
  };
}

async function seedWorkspace(page: Page, seed: { accounts: SeedAccount[]; sessions?: Session[]; extra?: Record<string, string> }) {
  await page.goto("/manifest.webmanifest");
  await page.evaluate(
    ({ keys, state }) => {
      localStorage.clear();
      sessionStorage.clear();
      localStorage.setItem(keys.accounts, JSON.stringify(state.accounts));
      localStorage.setItem(keys.sessions, JSON.stringify(state.sessions ?? []));
      Object.entries(state.extra ?? {}).forEach(([key, value]) => localStorage.setItem(key, value));
    },
    { keys: legacyStorageKeys, state: seed },
  );
  await page.goto("/#/dashboard");
}

async function signIn(page: Page, email: string, password: string) {
  const signInHeading = page.getByText(/Sign in to ClassLoop/i);
  if (!(await signInHeading.isVisible().catch(() => false))) {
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
  await expect(page.getByText("Today in ClassLoop")).toBeVisible({ timeout: 15_000 });
}

async function signOut(page: Page) {
  await page.getByRole("button", { name: /sign out/i }).click();
  await expect(page.getByRole("heading", { name: /^ClassLoop$/i })).toBeVisible();
}

async function goToRoute(page: Page, route: string) {
  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, `/${route}`);
}

async function generateDraft(page: Page, title: string) {
  await goToRoute(page, "new-session");
  await page.getByRole("button", { name: /use geometry sample/i }).click();
  await page.getByLabel(/session title/i).fill(title);
  await page.getByRole("button", { name: /generate draft/i }).click();
  await expect(page.locator(".review-page")).toBeVisible({ timeout: 20_000 });
}

async function readSecureJson<T>(page: Page, storageKey: string): Promise<T | null> {
  return page.evaluate(async (key) => {
    const stored = localStorage.getItem(key);
    const rawKey = localStorage.getItem("classloop:local-storage-key:v1");
    if (!stored || !rawKey) return null;
    const decodeBase64 = (value: string) => Uint8Array.from(window.atob(value), (character) => character.charCodeAt(0));
    const envelope = JSON.parse(stored) as { encrypted?: boolean; iv?: string; payload?: string };
    if (!envelope.encrypted || !envelope.iv || !envelope.payload) return null;
    const cryptoKey = await crypto.subtle.importKey("raw", decodeBase64(rawKey), "AES-GCM", false, ["decrypt"]);
    const decrypted = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: decodeBase64(envelope.iv) },
      cryptoKey,
      decodeBase64(envelope.payload),
    );
    return JSON.parse(new TextDecoder().decode(decrypted)) as T;
  }, storageKey);
}

test.describe("app shell storage and sign-in", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Storage regressions run once on the desktop browser project.");
  });

  test("two local teachers on one device keep their own unpublished drafts", async ({ page }) => {
    test.setTimeout(120_000);
    const runId = Date.now().toString(36);
    const first = { email: `first-teacher-${runId}@classloop.test`, password: `first-pass-${runId}` };
    const second = { email: `second-teacher-${runId}@classloop.test`, password: `second-pass-${runId}` };
    await seedWorkspace(page, {
      accounts: [makeTeacher("First Teacher", first.email, first.password), makeTeacher("Second Teacher", second.email, second.password)],
    });
    const dialogs: string[] = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.message());
      void dialog.dismiss();
    });

    await signIn(page, first.email, first.password);
    await generateDraft(page, `First draft ${runId}`);
    await signOut(page);

    await signIn(page, second.email, second.password);
    await expect(page.getByRole("button", { name: /continue draft/i })).toHaveCount(0);
    await generateDraft(page, `Second draft ${runId}`);
    // The other teacher's draft is not in this teacher's slot, so nothing asks to replace it.
    expect(dialogs).toEqual([]);
    await signOut(page);

    await expect
      .poll(async () => {
        const drafts = await readSecureJson<Record<string, Session>>(page, "classloop:secure:drafts:v1");
        return [drafts?.[first.email]?.title ?? null, drafts?.[second.email]?.title ?? null];
      })
      .toEqual([`First draft ${runId}`, `Second draft ${runId}`]);

    await page.reload();
    await signIn(page, first.email, first.password);
    await expect(page.getByRole("button", { name: /continue draft/i })).toBeVisible();
    await expect(page.locator(".main-area")).toContainText(`First draft ${runId}`);
    await expect(page.locator(".main-area")).not.toContainText(`Second draft ${runId}`);
  });

  test("deleting today's session does not give a free account another generation", async ({ page }) => {
    test.setTimeout(90_000);
    const runId = Date.now().toString(36);
    const email = `free-limit-${runId}@classloop.test`;
    const password = `free-limit-pass-${runId}`;
    await seedWorkspace(page, { accounts: [makeTeacher("Free Limit Teacher", email, password)] });
    await signIn(page, email, password);
    await generateDraft(page, `Only free draft ${runId}`);

    await goToRoute(page, "privacy");
    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: /delete all class data/i }).click();
    await expect(page.getByRole("status").filter({ hasText: /class sessions, draft, classes, and saved rosters were deleted/i })).toBeVisible();

    await goToRoute(page, "new-session");
    await page.getByRole("button", { name: /use geometry sample/i }).click();
    await expect(page.getByRole("button", { name: /generate draft/i })).toBeDisabled();
    await expect(page.getByText(/Free accounts can generate 1 session per day/i)).toBeVisible();

    // The generation record is saved, so a reload does not reset it either.
    await expect
      .poll(async () => (await readSecureJson<Record<string, string[]>>(page, "classloop:secure:generation-log:v1"))?.[email]?.length ?? 0)
      .toBe(1);
    await page.reload();
    await signIn(page, email, password);
    await goToRoute(page, "new-session");
    await page.getByRole("button", { name: /use geometry sample/i }).click();
    await expect(page.getByRole("button", { name: /generate draft/i })).toBeDisabled();
  });

  test("a saved workspace with no open draft reloads without a read-failure alert", async ({ page }) => {
    const runId = Date.now().toString(36);
    const email = `reload-${runId}@classloop.test`;
    const password = `reload-pass-${runId}`;
    await seedWorkspace(page, { accounts: [makeTeacher("Reload Teacher", email, password)] });
    await signIn(page, email, password);
    await expect.poll(() => page.evaluate(() => Boolean(localStorage.getItem("classloop:secure:accounts:v1")))).toBe(true);
    await page.waitForTimeout(500);
    await page.reload();
    await page.waitForSelector(".auth-entry-actions, .auth-mode-link", { timeout: 15_000 });
    await expect(page.getByRole("alert").filter({ hasText: /could not be read/i })).toHaveCount(0);
  });

  test("an unreadable stored value is not saved over after sign-in", async ({ page }) => {
    const runId = Date.now().toString(36);
    const email = `unreadable-${runId}@classloop.test`;
    const password = `unreadable-pass-${runId}`;
    const damaged = JSON.stringify({ version: 1, encrypted: true, iv: "AAAAAAAAAAAAAAAA", payload: "AAAAAAAAAAAAAAAAAAAAAA==" });
    await seedWorkspace(page, {
      accounts: [makeTeacher("Unreadable Teacher", email, password)],
      extra: { "classloop:secure:sessions:v3": damaged },
    });
    await expect(page.getByRole("alert").filter({ hasText: /could not be read/i })).toBeVisible();
    await signIn(page, email, password);
    // Signing in writes an audit entry; the damaged sessions value must survive that save.
    await expect.poll(() => page.evaluate(() => Boolean(localStorage.getItem("classloop:secure:audit:v1")))).toBe(true);
    expect(await page.evaluate(() => localStorage.getItem("classloop:secure:sessions:v3"))).toBe(damaged);

    // Starting fresh is an explicit choice.
    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: /start fresh for unreadable data/i }).click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem("classloop:secure:sessions:v3"))).not.toBe(damaged);
  });

  test("a full browser storage quota shows a storage-full notice", async ({ page }) => {
    const runId = Date.now().toString(36);
    const email = `quota-${runId}@classloop.test`;
    const password = `quota-pass-${runId}`;
    await seedWorkspace(page, { accounts: [makeTeacher("Quota Teacher", email, password)] });
    await signIn(page, email, password);
    await page.evaluate(() => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key: string, value: string) {
        if (key.startsWith("classloop:secure:")) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
        return setItem.call(this, key, value);
      };
    });
    await goToRoute(page, "appearance");
    await page.getByRole("button", { name: /Graphite focus/i }).click();
    await expect(page.getByRole("alert").filter({ hasText: /browser storage is full/i })).toBeVisible();
  });

  test("one failed profile request does not downgrade a Pro teacher", async ({ page }) => {
    const runId = Date.now().toString(36);
    const email = `pro-retry-${runId}@classloop.test`;
    const password = `pro-retry-pass-${runId}`;
    await page.addInitScript(() => {
      (window as Window & { __CLASSLOOP_TEST_AUTO_CLOUD__?: boolean }).__CLASSLOOP_TEST_AUTO_CLOUD__ = true;
    });
    const user = {
      id: "00000000-0000-4000-8000-000000000777",
      aud: "authenticated",
      role: "authenticated",
      email,
      email_confirmed_at: "2026-05-19T00:00:00.000Z",
      app_metadata: { provider: "email", providers: ["email"] },
      user_metadata: { role: "teacher", name: "Pro Retry Teacher" },
      identities: [],
      created_at: "2026-05-19T00:00:00.000Z",
      updated_at: "2026-05-19T00:00:00.000Z",
    };
    await page.route("**/auth/v1/token**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          access_token: "pro-retry-token",
          token_type: "bearer",
          expires_in: 3600,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          refresh_token: "pro-retry-refresh",
          user,
        }),
      }),
    );
    await page.route("**/auth/v1/user**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(user) }));
    await page.route("**/auth/v1/logout**", (route) => route.fulfill({ status: 204, body: "" }));
    let profileRequests = 0;
    await page.route("**/api/profile", async (route) => {
      profileRequests += 1;
      if (profileRequests === 1) {
        await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Cold start." }) });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          email,
          role: "teacher",
          billingProfile: { tier: "pro", status: "active", customerId: "cus_retry", currentPeriodEnd: "2099-08-31T00:00:00.000Z" },
          noTrainingOnStudentData: true,
        }),
      });
    });

    await seedWorkspace(page, { accounts: [{ ...makeTeacher("Pro Retry Teacher", email, password), cloudLinked: true } as SeedAccount] });
    await signIn(page, email, password);
    await goToRoute(page, "new-session");
    await expect(page.getByRole("button", { name: /generate draft/i })).toBeVisible();
    await expect.poll(() => profileRequests, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
    await expect(page.getByText(/^Pro only$/)).toHaveCount(0);
  });

  test("the web demo stays sample-only after signing in and reloading", async ({ page }) => {
    await page.goto("/#/features");
    await page.getByRole("button", { name: /^open demo$/i }).first().click();
    await expect(page).toHaveURL(/#\/dashboard\?demoOnly=1/);
    await page.getByRole("button", { name: /demo teacher side/i }).click();
    const walkthrough = page.getByRole("dialog", { name: /classloop guided walkthrough/i });
    await walkthrough.waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
    if (await walkthrough.isVisible().catch(() => false)) await walkthrough.getByRole("button", { name: /skip/i }).click();
    await expect(page.getByText(/You are on a demo account/i)).toBeVisible();
    await expect(page).toHaveURL(/demoOnly=1/);

    await page.reload();
    await expect(page.getByRole("heading", { name: /try classloop as a teacher or student/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /^create account$/i })).toHaveCount(0);
  });

  test("the email confirmation link opens sign-in with a confirmation notice", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => localStorage.clear());
    await page.goto("/#/dashboard?cloud=confirmed");
    await expect(page.getByRole("heading", { name: /sign in to classloop/i })).toBeVisible();
    await expect(page.getByText(/Email confirmed\. Sign in with the same email and password\./i)).toBeVisible();
  });

  test("meeting history switches meetings on a query-only hash change", async ({ page }) => {
    const runId = Date.now().toString(36);
    const email = `meetings-${runId}@classloop.test`;
    const password = `meetings-pass-${runId}`;
    await seedWorkspace(page, { accounts: [{ ...makeTeacher("Meeting Person", email, password), role: "individual" as never }] });
    await page.waitForSelector(".auth-entry-actions, .auth-mode-link", { timeout: 15_000 });
    await page.locator(".auth-entry-actions").getByRole("button", { name: /^log in$/i }).click();
    await page.getByRole("tab", { name: /^individual$/i }).click();
    await page.getByPlaceholder("name@example.com").fill(email);
    await page.getByPlaceholder("Enter password").fill(password);
    await page.locator("form.login-form button[type='submit']").click();

    for (const title of [`First meeting ${runId}`, `Second meeting ${runId}`]) {
      await goToRoute(page, "new-personal-meeting");
      await page.getByLabel(/meeting title/i).fill(title);
      await page.getByLabel(/paste meeting minutes/i).fill("Action item: send the agenda to the team by Friday.");
      await page.getByRole("button", { name: /generate draft/i }).click();
      await expect(page.getByRole("heading", { level: 2, name: title })).toBeVisible();
    }

    await page.locator(".session-row").filter({ hasText: `First meeting ${runId}` }).click();
    await expect(page.getByRole("heading", { level: 2, name: `First meeting ${runId}` })).toBeVisible();
  });

  test("participation never exceeds 100% when an active student is marked absent", async ({ page }) => {
    const runId = Date.now().toString(36);
    const email = `participation-${runId}@classloop.test`;
    const password = `participation-pass-${runId}`;
    const session = {
      id: `session-participation-${runId}`,
      ownerEmail: email,
      title: `Participation check ${runId}`,
      type: "General classroom",
      date: new Date().toISOString().slice(0, 10),
      status: "published",
      students: [
        { id: "ana", name: "Ana Lopez", email: `ana-${runId}@classloop.test`, avatarColor: "#10b981" },
        { id: "ben", name: "Ben Ito", email: `ben-${runId}@classloop.test`, avatarColor: "#0ea5e9" },
      ],
      transcript: "Ana Lopez: I think it is 4.\nBen Ito: [Chat] here",
      notes: "",
      recap: "Recap",
      essentialQuestions: [],
      // Ben spoke in chat, then the teacher marked him absent in review.
      attendance: { ana: "present", ben: "absent" },
      resources: [],
      actionItems: [],
      participationEvents: [
        { id: "e1", studentId: "ana", type: "answered_question", text: "I think it is 4.", confidence: 1, approved: true },
        { id: "e2", studentId: "ben", type: "chat", text: "here", confidence: 1, approved: true },
      ],
      followUps: [],
      submissions: [],
      unmatchedParticipants: [],
      importWarnings: [],
      transcriptAliases: {},
      emailDelivery: { status: "not_sent", recipients: [], skipped: [] },
    } as unknown as Session;
    await seedWorkspace(page, { accounts: [makeTeacher("Participation Teacher", email, password)], sessions: [session] });
    await signIn(page, email, password);
    await goToRoute(page, "analytics");
    await expect(page.locator(".metric-card").filter({ hasText: /latest participation/i })).toContainText("100%");
  });
});
