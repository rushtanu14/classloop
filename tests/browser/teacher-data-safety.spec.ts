import { createHash } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import type { ClassGroup, Session } from "../../src/types";

// Regression coverage for teacher-flow crashes and silent data loss (remediation batch 1).

const demoTeacherEmail = "teacher@classloop.demo";
const demoTeacherPassword = "classloop-teacher";

const legacyStorageKeys = {
  accounts: "classloop:accounts:v1",
  sessions: "classloop:sessions:v3",
  draft: "classloop:draft:v3",
} as const;

type Role = "teacher" | "student" | "individual";

type SeedAccount = {
  id: string;
  role: Role;
  email: string;
  name: string;
  passwordHash: string;
  createdAt: string;
};

function makeAccount(role: Role, name: string, email: string, password: string): SeedAccount {
  return {
    id: `${role}-${email.replace(/[^a-z0-9]/gi, "-")}`,
    role,
    email,
    name,
    passwordHash: createHash("sha256").update(password).digest("hex"),
    createdAt: new Date().toISOString(),
  };
}

function dateDaysAgo(days: number) {
  const date = new Date();
  date.setUTCHours(12, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

function makeSession(ownerEmail: string, title: string, date: string, status: "draft" | "published"): Session {
  return {
    id: `session-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    ownerEmail,
    title,
    type: "General classroom",
    date,
    status,
    students: [],
    transcript: "Teacher: Review the lesson and complete the follow-up.",
    notes: "",
    recap: `${title} recap`,
    essentialQuestions: ["What should students do next?"],
    attendance: {},
    resources: [],
    actionItems: [],
    participationEvents: [],
    followUps: [],
    submissions: [],
    unmatchedParticipants: [],
    importWarnings: [],
    transcriptAliases: {},
    emailDelivery: { status: "not_sent", recipients: [], skipped: [] },
  };
}

async function seedWorkspace(page: Page, seed: { accounts: SeedAccount[]; sessions?: Session[]; draft?: Session | null }) {
  await page.goto("/manifest.webmanifest");
  await page.evaluate(
    ({ keys, state }) => {
      localStorage.clear();
      sessionStorage.clear();
      localStorage.setItem(keys.accounts, JSON.stringify(state.accounts));
      localStorage.setItem(keys.sessions, JSON.stringify(state.sessions ?? []));
      localStorage.setItem(keys.draft, JSON.stringify(state.draft ?? null));
    },
    { keys: legacyStorageKeys, state: seed },
  );
  await page.goto("/#/dashboard");
}

async function clearWorkspace(page: Page) {
  await page.goto("/manifest.webmanifest");
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await page.goto("/#/dashboard");
}

async function openSignInForm(page: Page) {
  const signInHeading = page.getByText(/Sign in to ClassLoop/i);
  if (await signInHeading.isVisible().catch(() => false)) return;
  await page.waitForSelector(".auth-entry-actions, .auth-mode-link", { timeout: 15_000 });
  const logInButton = page.locator(".auth-entry-actions").getByRole("button", { name: /^log in$/i });
  if (await logInButton.isVisible().catch(() => false)) {
    await logInButton.click();
  } else {
    await page.locator(".auth-mode-link").click();
  }
  await expect(signInHeading).toBeVisible();
}

async function skipAutoWalkthrough(page: Page) {
  const dialog = page.getByRole("dialog", { name: /classloop guided walkthrough/i });
  await dialog.waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.getByRole("button", { name: /skip/i }).click();
    await dialog.waitFor({ state: "hidden", timeout: 5_000 }).catch(() => undefined);
  }
}

async function signIn(page: Page, role: Role, email: string, password: string) {
  await openSignInForm(page);
  if (role === "individual") {
    await page.getByRole("tab", { name: /^individual$/i }).click();
  } else {
    await page.getByRole("tab", { name: /^class$/i }).click();
    await page.getByRole("tab", { name: role === "teacher" ? /^teacher$/i : /^student$/i }).click();
  }
  await page.getByPlaceholder("name@example.com").fill(email);
  await page.getByPlaceholder("Enter password").fill(password);
  await page.locator("form.login-form button[type='submit']").click();
  await skipAutoWalkthrough(page);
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

async function respondToConfirm(page: Page, trigger: () => Promise<void>, expectedMessage: RegExp, response: "accept" | "dismiss") {
  const dialogPromise = page.waitForEvent("dialog");
  const actionPromise = trigger();
  const dialog = await dialogPromise;
  expect(dialog.type()).toBe("confirm");
  expect(dialog.message()).toMatch(expectedMessage);
  if (response === "accept") await dialog.accept();
  else await dialog.dismiss();
  await actionPromise;
}

async function readSecureJson<T>(page: Page, storageKey: string): Promise<T | null> {
  return page.evaluate(async (key) => {
    const stored = localStorage.getItem(key);
    const rawKey = localStorage.getItem("classloop:local-storage-key:v1");
    if (!stored || !rawKey) return null;
    const decodeBase64 = (value: string) => Uint8Array.from(window.atob(value), (character) => character.charCodeAt(0));
    const envelope = JSON.parse(stored) as { encrypted?: boolean; iv?: string; payload?: string };
    if (!envelope.encrypted) return envelope as T;
    if (!envelope.iv || !envelope.payload) return null;
    const cryptoKey = await crypto.subtle.importKey("raw", decodeBase64(rawKey), "AES-GCM", false, ["decrypt"]);
    const decrypted = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: decodeBase64(envelope.iv) },
      cryptoKey,
      decodeBase64(envelope.payload),
    );
    return JSON.parse(new TextDecoder().decode(decrypted)) as T;
  }, storageKey);
}

// Unpublished drafts are stored per teacher, keyed by normalized email.
async function readStoredDraft(page: Page, ownerEmail: string): Promise<Session | null> {
  return (await readSecureJson<Record<string, Session>>(page, "classloop:secure:drafts:v1"))?.[ownerEmail.toLowerCase()] ?? null;
}

async function generateGeometryDraft(page: Page) {
  await page.getByRole("button", { name: /new session/i }).first().click();
  await page.getByLabel(/session template/i).selectOption("CS workshop");
  await page.getByRole("button", { name: /use geometry sample/i }).click();
  await page.getByRole("button", { name: /generate draft/i }).click();
  await expect(page.locator(".review-page")).toBeVisible({ timeout: 20_000 });
}

async function uploadRosterCsv(page: Page, name: string, contents: string) {
  await page.locator('input[accept=".csv,text/csv"]').setInputFiles({
    name,
    mimeType: "text/csv",
    buffer: Buffer.from(contents),
  });
}

test.describe("teacher-flow crash and data-loss regressions", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Workflow regressions run once on the desktop browser project.");
  });

  test("cleared follow-up due dates keep preview, report, and student view rendered", async ({ page }) => {
    test.setTimeout(60_000);
    await clearWorkspace(page);
    await signIn(page, "teacher", demoTeacherEmail, demoTeacherPassword);
    await generateGeometryDraft(page);

    await page.getByRole("tab", { name: /follow-up/i }).click();
    const dueDates = page.locator(".followup-card input[type='date']");
    for (let index = 0; index < (await dueDates.count()); index += 1) {
      await dueDates.nth(index).fill("");
    }

    await page.getByRole("button", { name: /preview and publish/i }).click();
    await expect(page.getByRole("heading", { name: /review the student view/i })).toBeVisible();
    await expect(page.locator(".student-preview-card")).toContainText("Due No date");
    await page.getByLabel(/^due date$/i).fill("");
    await expect(page.getByRole("heading", { name: /review the student view/i })).toBeVisible();

    await page.getByRole("button", { name: /publish to students/i }).click();
    await expect(page.getByText(/follow-through tracker/i)).toBeVisible();
    await expect(page.getByRole("cell", { name: "No date" }).first()).toBeVisible();
    await page.getByRole("dialog", { name: /save this roster/i }).getByRole("button", { name: /not now/i }).click();

    await page.getByRole("button", { name: /view student dashboard/i }).click();
    await expect(page.locator(".student-page")).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: /hit a problem/i })).toHaveCount(0);
  });

  test("personal minutes with a free-text Date line stay readable after sign-in", async ({ page }) => {
    const runId = Date.now().toString(36);
    const email = `free-date-${runId}@classloop.test`;
    const password = `free-date-pass-${runId}`;
    const title = `Free-text date sync ${runId}`;
    await seedWorkspace(page, { accounts: [makeAccount("individual", `Individual ${runId}`, email, password)] });
    await signIn(page, "individual", email, password);

    await page.getByRole("button", { name: /new personal meeting/i }).first().click();
    await page.getByLabel(/meeting title/i).fill(title);
    await page.getByLabel(/paste meeting minutes/i).fill(`Meeting title: ${title}
Date: Friday
Context: Planning the next launch step.
Minutes:
- I need to send the recap by Friday.`);
    await page.getByRole("button", { name: /generate draft/i }).click();
    await expect(page.getByText(/Personal meeting review/i)).toBeVisible();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByText("Friday").first()).toBeVisible();

    await page.waitForTimeout(600);
    await signOut(page);
    await signIn(page, "individual", email, password);
    await expect(page.getByText(/Personal meetings/).first()).toBeVisible();
    await page.getByRole("button", { name: /meeting history/i }).first().click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
  });

  test("essential questions, tasks, roster names, and Zoom names accept typed text", async ({ page }) => {
    test.setTimeout(60_000);
    await clearWorkspace(page);
    await signIn(page, "teacher", demoTeacherEmail, demoTeacherPassword);
    await generateGeometryDraft(page);

    await page.getByRole("tab", { name: /roster & matching/i }).click();
    const firstRow = page.locator(".roster-row").first();
    const nameInput = firstRow.locator(".roster-name-field input");
    await nameInput.fill("");
    await nameInput.pressSequentially("Maya Chen");
    await expect(nameInput).toHaveValue("Maya Chen");
    const aliasesInput = firstRow.locator(".roster-aliases-field input");
    await aliasesInput.pressSequentially("Maya C, Maya iPad");
    await expect(aliasesInput).toHaveValue("Maya C, Maya iPad");

    const rows = page.locator(".roster-row");
    const rowCount = await rows.count();
    await page.getByRole("button", { name: /add student/i }).click();
    await expect(rows).toHaveCount(rowCount + 1);
    const addedName = rows.last().locator(".roster-name-field input");
    await addedName.fill("");
    await expect(rows).toHaveCount(rowCount + 1);
    await addedName.pressSequentially("Sam Park");
    await expect(addedName).toHaveValue("Sam Park");
    await addedName.fill("");
    await addedName.blur();
    await expect(addedName).toHaveValue(`Student ${rowCount + 1}`);

    await page.getByRole("tab", { name: /class recap/i }).click();
    const question = page.getByLabel(/essential question 1/i);
    await question.fill("");
    await question.pressSequentially("Why do ratios matter?");
    await expect(question).toHaveValue("Why do ratios matter?");

    await page.getByRole("button", { name: /preview and publish/i }).click();
    const task = page.getByLabel(/^Task 1 for /);
    await task.fill("");
    await expect(task).toBeVisible();
    await task.pressSequentially("Bring a ruler");
    await expect(task).toHaveValue("Bring a ruler");
  });

  test("CSV re-import keeps participation and follow-ups, and parses headerless and semicolon rosters", async ({ page }) => {
    test.setTimeout(60_000);
    await clearWorkspace(page);
    await signIn(page, "teacher", demoTeacherEmail, demoTeacherPassword);
    await generateGeometryDraft(page);

    await page.getByRole("tab", { name: /follow-up/i }).click();
    const mayaCard = page.locator(".followup-card").filter({ hasText: "Maya Chen" });
    await mayaCard.getByLabel(/personal reminder/i).fill("Keep this reminder through the import.");
    const mayaSignals = page.locator(".signal-row").filter({ hasText: "Maya Chen ·" });
    const mayaSignalCount = await mayaSignals.count();
    expect(mayaSignalCount).toBeGreaterThan(0);

    await page.getByRole("tab", { name: /roster & matching/i }).click();
    await uploadRosterCsv(page, "main-roster.csv", "Name,Email,Aliases\nMaya Chen,maya@classloop.demo,Maya iPad\nAarav Patel,aarav@classloop.demo,\n");
    await expect(page.getByRole("status").filter({ hasText: /Imported 2 students from main-roster.csv/ })).toContainText(
      "Removed 4 students not in the file.",
    );
    await page.getByRole("tab", { name: /follow-up/i }).click();
    await expect(mayaCard.getByLabel(/personal reminder/i)).toHaveValue("Keep this reminder through the import.");
    await expect(mayaSignals).toHaveCount(mayaSignalCount);

    // A name match with a new email keeps the student's data but drops the old account link.
    await page.getByRole("tab", { name: /roster & matching/i }).click();
    const mayaRow = page.locator(".roster-row").first();
    await expect(mayaRow.locator(".roster-name-field input")).toHaveValue("Maya Chen");
    await mayaRow.getByRole("button", { name: "Link", exact: true }).click();
    await expect(mayaRow).toContainText("Linked to maya@classloop.demo");
    await uploadRosterCsv(page, "new-email.csv", "Name,Email\nMaya Chen,maya.new@classloop.demo\nAarav Patel,aarav@classloop.demo\n");
    await expect(page.getByRole("status").filter({ hasText: /Imported 2 students from new-email.csv/ })).toBeVisible();
    await expect(mayaRow.locator(".roster-email-field input")).toHaveValue("maya.new@classloop.demo");
    await expect(mayaRow).not.toContainText("Linked to maya@classloop.demo");
    await expect(mayaRow).toContainText("Student access revoked");
    await page.getByRole("tab", { name: /follow-up/i }).click();
    await expect(mayaCard.getByLabel(/personal reminder/i)).toHaveValue("Keep this reminder through the import.");
    await expect(mayaSignals).toHaveCount(mayaSignalCount);

    // An email match with a corrected name shows the new name on the same student (same id keeps reminder and signals).
    await page.getByRole("tab", { name: /roster & matching/i }).click();
    await uploadRosterCsv(page, "renamed.csv", "Name,Email\nMaya Rivera,maya.new@classloop.demo\nAarav Patel,aarav@classloop.demo\n");
    await expect(page.getByRole("status").filter({ hasText: /Imported 2 students from renamed.csv/ })).toBeVisible();
    await expect(mayaRow.locator(".roster-name-field input")).toHaveValue("Maya Rivera");
    await expect(mayaRow.locator(".roster-aliases-field input")).toHaveValue(/Maya Chen/);
    await page.getByRole("tab", { name: /follow-up/i }).click();
    const renamedCard = page.locator(".followup-card").filter({ hasText: "Maya Rivera" });
    await expect(renamedCard.getByLabel(/personal reminder/i)).toHaveValue("Keep this reminder through the import.");
    await expect(page.locator(".signal-row").filter({ hasText: "Maya Rivera ·" })).toHaveCount(mayaSignalCount);

    await page.getByRole("tab", { name: /roster & matching/i }).click();
    await uploadRosterCsv(
      page,
      "excel-export.csv",
      // Injected or multi-address email cells would add hidden recipients to invites and recap emails, so they are skipped.
      "Alex Kim;alex.one@classloop.test\nAlex Kim;alex.two@classloop.test\n'=Sam Formula;sam@classloop.test\nNo Email Person;\n" +
        "Hidden Copy;kid@classloop.test?bcc=other@evil.test\nTwo Inboxes;kid@classloop.test, other@evil.test\n",
    );
    await expect(page.getByRole("status").filter({ hasText: /Imported 3 students from excel-export.csv/ })).toContainText(
      "Skipped 3 rows without a name and email.",
    );
    const rows = page.locator(".roster-row");
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0).locator(".roster-name-field input")).toHaveValue("Alex Kim");
    await expect(rows.nth(0).locator(".roster-email-field input")).toHaveValue("alex.one@classloop.test");
    await expect(rows.nth(1).locator(".roster-name-field input")).toHaveValue("Alex Kim");
    await expect(rows.nth(2).locator(".roster-name-field input")).toHaveValue("=Sam Formula");

    await rows.nth(1).locator(".roster-email-field input").fill("alex.second@classloop.test");
    await expect(rows.nth(1).locator(".roster-email-field input")).toHaveValue("alex.second@classloop.test");
    await expect(rows.nth(0).locator(".roster-email-field input")).toHaveValue("alex.one@classloop.test");

    await uploadRosterCsv(page, "headerless.csv", "Maya Chen,maya@classloop.test\n");
    await expect(rows).toHaveCount(1);
    await expect(rows.first().locator(".roster-name-field input")).toHaveValue("Maya Chen");
  });

  test("replacing an unpublished draft asks first and keeps it when cancelled", async ({ page }) => {
    test.setTimeout(60_000);
    const runId = Date.now().toString(36);
    const email = `draft-guard-${runId}@classloop.test`;
    const password = `draft-guard-pass-${runId}`;
    const draftTitle = `Unpublished period 1 ${runId}`;
    const olderTitle = `Older published lesson ${runId}`;
    await seedWorkspace(page, {
      accounts: [makeAccount("teacher", `Draft Guard ${runId}`, email, password)],
      sessions: [makeSession(email, olderTitle, dateDaysAgo(5), "published")],
      draft: makeSession(email, draftTitle, dateDaysAgo(2), "draft"),
    });
    await signIn(page, "teacher", email, password);
    await expect(page.getByText("Today in ClassLoop")).toBeVisible();

    const expectDraftRecap = async (recap: string) => {
      await goToRoute(page, "review");
      await page.getByRole("tab", { name: /class recap/i }).click();
      await expect(page.getByLabel(/approved recap/i)).toHaveValue(recap);
    };
    const replacePrompt = new RegExp(`Replace the unpublished draft "${draftTitle}"\\?`);

    await page.locator(".dashboard-recent-list button").filter({ hasText: olderTitle }).click();
    await respondToConfirm(page, () => page.getByRole("button", { name: /edit session/i }).click(), replacePrompt, "dismiss");
    await expect(page.getByRole("heading", { name: olderTitle })).toBeVisible();
    await expectDraftRecap(`${draftTitle} recap`);

    await goToRoute(page, "new-session");
    await page.getByRole("button", { name: /use geometry sample/i }).click();
    await respondToConfirm(page, () => page.getByRole("button", { name: /generate draft/i }).click(), replacePrompt, "dismiss");
    await expect(page.getByRole("button", { name: /generate draft/i })).toBeVisible();
    await expectDraftRecap(`${draftTitle} recap`);

    await goToRoute(page, "new-session");
    await page.getByRole("button", { name: /use geometry sample/i }).click();
    await respondToConfirm(page, () => page.getByRole("button", { name: /generate draft/i }).click(), replacePrompt, "accept");
    await expect(page.locator(".review-page")).toBeVisible({ timeout: 20_000 });
    await page.getByRole("tab", { name: /class recap/i }).click();
    await expect(page.getByLabel(/approved recap/i)).not.toHaveValue(`${draftTitle} recap`);
  });

  test("student check-ins survive republishing a draft opened before the check-in", async ({ page }) => {
    test.setTimeout(90_000);
    const runId = Date.now().toString(36);
    const teacherEmail = `republish-teacher-${runId}@classloop.test`;
    const teacherPassword = `republish-teacher-pass-${runId}`;
    const studentEmail = `republish-student-${runId}@classloop.test`;
    const studentPassword = `republish-student-pass-${runId}`;
    const title = `Republish check-in ${runId}`;
    const note = `Finished the worksheet ${runId}`;
    const session = makeSession(teacherEmail, title, dateDaysAgo(1), "published");
    session.students = [{ id: "sam-rivera", name: "Sam Rivera", email: studentEmail, avatarColor: "#10b981" }];
    session.attendance = { "sam-rivera": "present" };
    session.followUps = [
      {
        studentId: "sam-rivera",
        reminder: "Finish the proportion worksheet.",
        catchUp: "Review the recap before Friday.",
        tasks: ["Proportion worksheet"],
        dueDate: dateDaysAgo(-3),
        status: "todo",
        score: 60,
      },
    ];
    session.submissions = [{ studentId: "sam-rivera", sessionId: session.id, status: "todo", note: "" }];

    await seedWorkspace(page, {
      accounts: [
        makeAccount("teacher", `Republish Teacher ${runId}`, teacherEmail, teacherPassword),
        makeAccount("student", "Sam Rivera", studentEmail, studentPassword),
      ],
      sessions: [session],
    });

    await signIn(page, "teacher", teacherEmail, teacherPassword);
    await page.locator(".dashboard-recent-list button").filter({ hasText: title }).click();
    await page.getByRole("button", { name: /edit session/i }).click();
    await expect(page.locator(".review-page")).toBeVisible();
    await signOut(page);

    await signIn(page, "student", studentEmail, studentPassword);
    await page.getByRole("button", { name: /open detail/i }).first().click();
    await page.getByLabel(/note to teacher/i).fill(note);
    await page.getByRole("button", { name: /complete check-in/i }).click();
    await expect(page.getByRole("button", { name: /completed/i })).toBeVisible();
    await expect
      .poll(async () => (await readStoredDraft(page, teacherEmail))?.submissions?.[0]?.note ?? null)
      .toBe(note);
    await signOut(page);

    await signIn(page, "teacher", teacherEmail, teacherPassword);
    await goToRoute(page, "review");
    await page.getByRole("button", { name: /preview and publish/i }).click();
    await page.getByRole("button", { name: /publish to students/i }).click();
    await expect(page.getByText(/follow-through tracker/i)).toBeVisible();
    await expect
      .poll(async () => {
        const sessions = await readSecureJson<Session[]>(page, "classloop:secure:sessions:v3");
        const submission = sessions?.find((item) => item.id === session.id)?.submissions?.[0];
        return submission ? { status: submission.status, note: submission.note } : null;
      })
      .toEqual({ status: "submitted", note });

    // A "Mark reviewed" made in Publish preview is newer than the saved check-in, so publishing keeps it.
    await page.getByRole("dialog", { name: /save this roster/i }).getByRole("button", { name: /not now/i }).click();
    await goToRoute(page, "review");
    await page.getByRole("button", { name: /preview and publish/i }).click();
    await page.getByRole("button", { name: /mark reviewed/i }).click();
    await expect(page.getByRole("button", { name: /mark reviewed/i })).toBeDisabled();
    await page.getByRole("button", { name: /publish to students/i }).click();
    await expect(page.getByText(/follow-through tracker/i)).toBeVisible();
    await expect
      .poll(async () => {
        const sessions = await readSecureJson<Session[]>(page, "classloop:secure:sessions:v3");
        const submission = sessions?.find((item) => item.id === session.id)?.submissions?.[0];
        return submission ? { status: submission.status, note: submission.note } : null;
      })
      .toEqual({ status: "reviewed", note });
  });

  test("demo sessions never write to or change the stored workspace", async ({ page }) => {
    test.setTimeout(90_000);
    const runId = Date.now().toString(36);
    const email = `demo-guard-${runId}@classloop.test`;
    const password = `demo-guard-pass-${runId}`;
    const title = `Real workspace session ${runId}`;
    await seedWorkspace(page, {
      accounts: [makeAccount("teacher", `Demo Guard ${runId}`, email, password)],
      sessions: [makeSession(email, title, dateDaysAgo(2), "published")],
    });
    await signIn(page, "teacher", email, password);
    await expect(page.locator(".dashboard-recent-list button").filter({ hasText: title })).toHaveCount(1);
    await page.waitForTimeout(600);
    await signOut(page);
    await page.waitForTimeout(600);
    const snapshot = () =>
      page.evaluate(() =>
        Object.keys(localStorage)
          .filter((key) => key.startsWith("classloop:secure:"))
          .sort()
          .map((key) => `${key}=${localStorage.getItem(key)}`),
      );
    const before = await snapshot();
    expect(before.length).toBeGreaterThan(0);

    // Hosted demo: retention and delete-all run against demo data only.
    await page.goto("/?demoOnly=1#/dashboard");
    await page.getByRole("button", { name: /demo teacher side/i }).click();
    await skipAutoWalkthrough(page);
    await page.getByRole("button", { name: /^privacy$/i }).click();
    await page.getByLabel(/keep class session data/i).fill("30");
    await respondToConfirm(page, () => page.getByRole("button", { name: /enforce retention/i }).click(), /Delete 1 session/i, "accept");
    await expect(page.getByRole("status").filter({ hasText: /Deleted 1 expired session/i })).toBeVisible();
    await respondToConfirm(page, () => page.getByRole("button", { name: /delete all class data/i }).click(), /Delete this teacher workspace/i, "accept");
    await page.waitForTimeout(600);
    expect(await snapshot()).toEqual(before);
    await page.getByRole("button", { name: /sign out/i }).click();
    expect(await snapshot()).toEqual(before);

    // Desktop-style demo: privacy changes made by the demo teacher do not outlive the demo.
    await page.goto("/#/dashboard");
    await signIn(page, "teacher", demoTeacherEmail, demoTeacherPassword);
    await page.getByRole("button", { name: /^privacy$/i }).click();
    const auditToggle = page.getByLabel(/keep audit history/i);
    await expect(auditToggle).toBeChecked();
    await auditToggle.uncheck();
    await signOut(page);
    await page.waitForTimeout(600);
    expect(await snapshot()).toEqual(before);

    await signIn(page, "teacher", email, password);
    await expect(page.locator(".dashboard-recent-list button").filter({ hasText: title })).toHaveCount(1);
    await page.getByRole("button", { name: /^privacy$/i }).click();
    await expect(page.getByLabel(/keep audit history/i)).toBeChecked();
  });

  test("a tab another tab has saved over stops writing and asks for a reload", async ({ page, context }) => {
    test.setTimeout(90_000);
    const runId = Date.now().toString(36);
    const email = `two-tabs-${runId}@classloop.test`;
    const password = `two-tabs-pass-${runId}`;
    const firstClass = `Tab B class ${runId}`;
    const staleClass = `Tab A stale class ${runId}`;
    await seedWorkspace(page, { accounts: [makeAccount("teacher", `Two Tabs ${runId}`, email, password)] });
    await signIn(page, "teacher", email, password);
    await expect(page.getByText("Today in ClassLoop")).toBeVisible();

    const otherTab = await context.newPage();
    await otherTab.goto("/#/dashboard");
    await signIn(otherTab, "teacher", email, password);
    await otherTab.getByRole("button", { name: /^classes$/i }).click();
    await otherTab.getByRole("button", { name: /^create class$/i }).first().click();
    await otherTab.locator(".class-group-page .roster-template-settings input").first().fill(firstClass);
    const classNames = async () =>
      ((await readSecureJson<ClassGroup[]>(otherTab, "classloop:secure:class-groups:v1")) ?? []).map((group) => group.name);
    await expect.poll(classNames).toEqual([firstClass]);

    await expect(page.getByRole("alert").filter({ hasText: /changed in another tab/i })).toBeVisible();
    await page.getByRole("button", { name: /^classes$/i }).click();
    await page.getByRole("button", { name: /^create class$/i }).first().click();
    await page.locator(".class-group-page .roster-template-settings input").first().fill(staleClass);
    await page.waitForTimeout(800);
    expect(await classNames()).toEqual([firstClass]);

    // A privacy deletion that could not be saved must not report success.
    await page.getByRole("button", { name: /^privacy$/i }).click();
    await respondToConfirm(page, () => page.getByRole("button", { name: /delete all class data/i }).click(), /Delete this teacher workspace/i, "accept");
    await expect(page.getByText(/Class data was not deleted because this device could not save the change/i)).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: /changed in another tab/i })).toBeVisible();
    expect(await classNames()).toEqual([firstClass]);
  });

  test("a sample-account session hands back the real teacher's unpublished draft", async ({ page }) => {
    test.setTimeout(90_000);
    const runId = Date.now().toString(36);
    const email = `demo-draft-${runId}@classloop.test`;
    const password = `demo-draft-pass-${runId}`;
    const draftTitle = `Unpublished before demo ${runId}`;
    await seedWorkspace(page, {
      accounts: [makeAccount("teacher", `Demo Draft ${runId}`, email, password)],
      draft: makeSession(email, draftTitle, dateDaysAgo(1), "draft"),
    });
    await signIn(page, "teacher", email, password);
    await expect(page.getByText("Today in ClassLoop")).toBeVisible();
    await expect.poll(async () => (await readStoredDraft(page, email))?.title ?? null).toBe(draftTitle);
    await signOut(page);

    await signIn(page, "teacher", demoTeacherEmail, demoTeacherPassword);
    await generateGeometryDraft(page);
    await signOut(page);
    await page.waitForTimeout(800);
    expect((await readStoredDraft(page, email))?.title ?? null).toBe(draftTitle);
    expect(await readStoredDraft(page, demoTeacherEmail)).toBeNull();

    await signIn(page, "teacher", email, password);
    await goToRoute(page, "review");
    await page.getByRole("tab", { name: /class recap/i }).click();
    await expect(page.getByLabel(/approved recap/i)).toHaveValue(`${draftTitle} recap`);
  });

  test("editing a published session keeps unpublished edits out of the student view", async ({ page }) => {
    test.setTimeout(90_000);
    const runId = Date.now().toString(36);
    const email = `edit-again-${runId}@classloop.test`;
    const password = `edit-again-pass-${runId}`;
    const title = `Published lesson ${runId}`;
    const session = makeSession(email, title, dateDaysAgo(1), "published");
    session.students = [{ id: "sam-rivera", name: "Sam Rivera", email: `sam-${runId}@classloop.test`, avatarColor: "#10b981" }];
    session.attendance = { "sam-rivera": "present" };
    session.followUps = [
      {
        studentId: "sam-rivera",
        reminder: "Finish the worksheet.",
        catchUp: "Published catch-up note.",
        tasks: ["Worksheet"],
        dueDate: dateDaysAgo(-3),
        status: "todo",
        score: 60,
      },
    ];
    await seedWorkspace(page, {
      accounts: [makeAccount("teacher", `Edit Again ${runId}`, email, password)],
      sessions: [session],
    });
    await signIn(page, "teacher", email, password);
    const publishedSession = async () =>
      (await readSecureJson<Session[]>(page, "classloop:secure:sessions:v3"))?.find((item) => item.id === session.id);

    // Edits made in Publish preview stay in the draft until Publish.
    await page.locator(".dashboard-recent-list button").filter({ hasText: title }).click();
    await page.getByRole("button", { name: /edit session/i }).click();
    await page.getByRole("button", { name: /preview and publish/i }).click();
    await page.getByRole("textbox", { name: "Catch-up note", exact: true }).fill("Half-finished preview edit");
    await expect
      .poll(async () => (await readStoredDraft(page, email))?.followUps[0]?.catchUp ?? null)
      .toBe("Half-finished preview edit");
    expect((await publishedSession())?.followUps[0]?.catchUp).toBe("Published catch-up note.");

    // Opening Edit session again on the same session reopens those edits instead of discarding them.
    await goToRoute(page, "review");
    await page.getByRole("tab", { name: /class recap/i }).click();
    await page.getByLabel(/approved recap/i).fill(`Edited recap ${runId}`);
    await goToRoute(page, "dashboard");
    await page.locator(".dashboard-recent-list button").filter({ hasText: title }).click();
    await page.getByRole("button", { name: /edit session/i }).click();
    await expect(page.locator(".review-page")).toBeVisible();
    await page.getByRole("tab", { name: /class recap/i }).click();
    await expect(page.getByLabel(/approved recap/i)).toHaveValue(`Edited recap ${runId}`);
    expect((await publishedSession())?.recap).toBe(`${title} recap`);
  });
});
