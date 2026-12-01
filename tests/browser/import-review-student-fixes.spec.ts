import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import type { ClassGroup, RosterTemplate, Session, Student } from "../../src/types";

// Regression coverage for the import, review, publish, student and privacy fixes (remediation phase 2, batch 3).

const legacyStorageKeys = {
  accounts: "classloop:accounts:v1",
  sessions: "classloop:sessions:v3",
  draft: "classloop:draft:v3",
  classGroups: "classloop:class-groups:v1",
  rosterTemplates: "classloop:roster-templates:v1",
} as const;

const absentNote =
  "You were marked absent for this session. Start with the recap, then use the resources and assigned work to catch up.";
const presentNote = "You were marked present. Use the recap and resources to confirm the main takeaways.";

type Role = "teacher" | "student";

function makeAccount(role: Role, name: string, email: string, password: string) {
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

function student(id: string, name: string, email: string, extra: Partial<Student> = {}): Student {
  return { id, name, email, avatarColor: "#0ea5e9", ...extra };
}

function makeSession(ownerEmail: string, id: string, title: string, overrides: Partial<Session> = {}): Session {
  return {
    id,
    ownerEmail,
    title,
    type: "General classroom",
    date: dateDaysAgo(1),
    status: "published",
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
    ...overrides,
  };
}

function followUp(studentId: string, task: string, dueDate: string, status: Session["followUps"][number]["status"], score = 52) {
  return { studentId, reminder: `Reminder for ${task}`, catchUp: `Catch-up for ${task}`, tasks: [task], dueDate, status, score };
}

async function seedWorkspace(
  page: Page,
  seed: {
    accounts: ReturnType<typeof makeAccount>[];
    sessions?: Session[];
    draft?: Session | null;
    classGroups?: ClassGroup[];
    rosterTemplates?: RosterTemplate[];
  },
) {
  await page.goto("/manifest.webmanifest");
  await page.evaluate(
    ({ keys, state }) => {
      localStorage.clear();
      sessionStorage.clear();
      localStorage.setItem(keys.accounts, JSON.stringify(state.accounts));
      localStorage.setItem(keys.sessions, JSON.stringify(state.sessions ?? []));
      localStorage.setItem(keys.draft, JSON.stringify(state.draft ?? null));
      localStorage.setItem(keys.classGroups, JSON.stringify(state.classGroups ?? []));
      localStorage.setItem(keys.rosterTemplates, JSON.stringify(state.rosterTemplates ?? []));
    },
    { keys: legacyStorageKeys, state: seed },
  );
  await page.goto("/#/dashboard");
}

async function signIn(page: Page, role: Role, email: string, password: string) {
  const signInHeading = page.getByText(/Sign in to ClassLoop/i);
  if (!(await signInHeading.isVisible().catch(() => false))) {
    await page.waitForSelector(".auth-entry-actions, .auth-mode-link", { timeout: 15_000 });
    const logInButton = page.locator(".auth-entry-actions").getByRole("button", { name: /^log in$/i });
    if (await logInButton.isVisible().catch(() => false)) await logInButton.click();
    else await page.locator(".auth-mode-link").click();
  }
  await page.getByRole("tab", { name: /^class$/i }).click();
  await page.getByRole("tab", { name: role === "teacher" ? /^teacher$/i : /^student$/i }).click();
  await page.getByPlaceholder("name@example.com").fill(email);
  await page.getByPlaceholder("Enter password").fill(password);
  await page.locator("form.login-form button[type='submit']").click();
  const walkthrough = page.getByRole("dialog", { name: /classloop guided walkthrough/i });
  await walkthrough.waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
  if (await walkthrough.isVisible().catch(() => false)) {
    await walkthrough.getByRole("button", { name: /skip/i }).click();
    await walkthrough.waitFor({ state: "hidden", timeout: 5_000 }).catch(() => undefined);
  }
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
  expect(dialog.message()).toMatch(expectedMessage);
  if (response === "accept") await dialog.accept();
  else await dialog.dismiss();
  await actionPromise;
}

test.describe("import, review, publish, student and privacy fixes", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Workflow regressions run once on the desktop browser project.");
  });

  test("template switches keep a pasted roster, the form survives leaving, and saved class students keep access state", async ({ page }) => {
    test.setTimeout(60_000);
    const runId = Date.now().toString(36);
    const email = `roster-teacher-${runId}@classloop.test`;
    const password = `teacher-pass-${runId}`;
    const now = new Date().toISOString();
    await seedWorkspace(page, {
      accounts: [makeAccount("teacher", `Roster Teacher ${runId}`, email, password)],
      rosterTemplates: [
        {
          id: `tpl-${runId}`,
          ownerEmail: email,
          name: "Math saved roster",
          sessionType: "Math review",
          students: [student("saved-alex", "Saved Alex", "saved.alex@classloop.test")],
          createdAt: now,
          updatedAt: now,
        },
      ],
      classGroups: [
        {
          id: `class-${runId}`,
          ownerEmail: email,
          name: "Period 2",
          defaultSessionType: "General classroom",
          students: [
            student("rev-revoked", "Rev Revoked", "rev@classloop.test", { linkedAccountEmail: "" }),
            student("nia-noemail", "Nia Noemail", ""),
            student("omar-normal", "Omar Normal", "omar@classloop.test"),
          ],
          createdAt: now,
          updatedAt: now,
        },
      ],
    });
    await signIn(page, "teacher", email, password);
    await page.getByRole("button", { name: /new session/i }).first().click();

    // By placeholder: a filled textarea's value becomes part of its label's accessible name.
    const rosterField = page.locator(".summary-input-card").getByPlaceholder("Name, email per line");
    const templateSelect = page.getByLabel(/session template/i);
    await rosterField.fill("Pasted Person, pasted@classloop.test");
    await templateSelect.selectOption("Math review");
    await expect(rosterField).toHaveValue("Pasted Person, pasted@classloop.test");

    // An empty roster is still preloaded from the saved roster for the chosen type.
    await rosterField.fill("");
    await templateSelect.selectOption("General classroom");
    await templateSelect.selectOption("Math review");
    await expect(rosterField).toHaveValue("Saved Alex, saved.alex@classloop.test");

    await templateSelect.selectOption("General classroom");
    await page.getByLabel(/preload class roster/i).selectOption(`class-${runId}`);
    await expect(rosterField).toHaveValue(/Rev Revoked/);
    await page.locator(".summary-input-card").getByLabel(/^Meeting notes$/i).fill("Ratios review. Homework is page 4.");

    // Leaving New session and coming back keeps the template and the linked class.
    await goToRoute(page, "billing");
    await expect(page.getByLabel(/session template/i)).toHaveCount(0);
    await goToRoute(page, "new-session");
    await expect(templateSelect).toHaveValue("General classroom");
    await expect(page.getByLabel(/preload class roster/i)).toHaveValue(`class-${runId}`);

    await page.getByRole("button", { name: /generate draft/i }).click();
    await expect(page.locator(".review-page")).toBeVisible({ timeout: 20_000 });
    await page.getByRole("tab", { name: /roster & matching/i }).click();
    await expect(page.locator(".roster-row")).toHaveCount(3);
    await expect(page.getByRole("button", { name: "Remove Nia Noemail" })).toBeVisible();
    const revokedRow = page.locator(".roster-row").filter({ has: page.getByRole("button", { name: "Remove Rev Revoked" }) });
    await expect(revokedRow).toContainText("Student access revoked");

    // Browser Back from Review returns to the import form instead of replaying Processing.
    await page.goBack();
    await expect.poll(() => page.evaluate(() => window.location.hash)).not.toContain("processing");
  });

  test("bad transcript files keep the pasted text, and attendance edits update generated catch-up notes", async ({ page }) => {
    test.setTimeout(60_000);
    const runId = Date.now().toString(36);
    const email = `upload-teacher-${runId}@classloop.test`;
    const password = `teacher-pass-${runId}`;
    await seedWorkspace(page, { accounts: [makeAccount("teacher", `Upload Teacher ${runId}`, email, password)] });
    await signIn(page, "teacher", email, password);
    await page.getByRole("button", { name: /new session/i }).first().click();

    const transcriptField = page.getByLabel(/paste transcript text/i);
    const pasted = "Teacher: Today we reviewed ratios. Homework is page 4.";
    await transcriptField.fill(pasted);
    const picker = page.locator('input[accept=".txt,.vtt,.srt,text/plain,text/vtt"]');

    await picker.setInputFiles({ name: "empty.txt", mimeType: "text/plain", buffer: Buffer.from("") });
    await expect(page.getByText(/empty\.txt is empty/i)).toBeVisible();
    await expect(transcriptField).toHaveValue(pasted);

    await picker.setInputFiles({
      name: "huge.txt",
      mimeType: "text/plain",
      buffer: Buffer.alloc(2_000_001, "a"),
    });
    await expect(page.getByText(/huge\.txt is larger than 2 MB/i)).toBeVisible();
    await expect(transcriptField).toHaveValue(pasted);

    await picker.setInputFiles({ name: "notes.docx", mimeType: "application/octet-stream", buffer: Buffer.from("PK") });
    await expect(page.getByText(/Upload a \.txt, \.vtt, or \.srt transcript/i)).toBeVisible();
    await expect(page.locator(".upload-zone strong")).toHaveText("Upload a transcript");
    await expect(transcriptField).toHaveValue(pasted);

    const summary = page.locator(".summary-input-card");
    await summary.getByLabel(/^Roster$/i).fill("Maya Chen, maya@classloop.test\nUma Patel, uma@classloop.test");
    await summary.getByLabel(/^Meeting notes$/i).fill("Maya is absent today.");
    await page.getByRole("button", { name: /generate draft/i }).click();
    await expect(page.locator(".review-page")).toBeVisible({ timeout: 20_000 });

    const mayaRow = page.locator(".roster-row").filter({ has: page.getByRole("button", { name: "Remove Maya Chen" }) });
    const umaRow = page.locator(".roster-row").filter({ has: page.getByRole("button", { name: "Remove Uma Patel" }) });
    await page.getByRole("tab", { name: /roster & matching/i }).click();
    await expect(mayaRow.getByLabel("Attendance")).toHaveValue("absent");
    await mayaRow.getByLabel("Attendance").selectOption("present");
    await umaRow.getByLabel("Attendance").selectOption("absent");

    await page.getByRole("tab", { name: /follow-up/i }).click();
    const catchUpFor = (name: string) => page.locator(".followup-card").filter({ hasText: name }).getByLabel("Catch-up note");
    await expect(catchUpFor("Maya Chen")).toHaveValue(presentNote);
    await expect(catchUpFor("Uma Patel")).toHaveValue(absentNote);
    await expect(page.locator(".signal-row").filter({ hasText: /Maya Chen · Absent/i })).toHaveCount(0);

    // Add student clears a search that would hide the new row; removal in Review asks first.
    await page.getByRole("tab", { name: /roster & matching/i }).click();
    await page.getByLabel("Find student").fill("Uma");
    await page.getByRole("button", { name: /add student/i }).click();
    await expect(page.getByLabel("Find student")).toHaveValue("");
    await expect(page.locator(".roster-row")).toHaveCount(3);
    await respondToConfirm(page, () => page.getByRole("button", { name: "Remove Uma Patel" }).click(), /Remove Uma Patel/, "dismiss");
    await expect(umaRow).toHaveCount(1);
    await respondToConfirm(page, () => page.getByRole("button", { name: "Remove Uma Patel" }).click(), /Remove Uma Patel/, "accept");
    await expect(umaRow).toHaveCount(0);
  });

  test("unknown report ids, empty-roster previews and a remounted publish page do not mislead or double-send", async ({ page }) => {
    test.setTimeout(60_000);
    const runId = Date.now().toString(36);
    const email = `publish-teacher-${runId}@classloop.test`;
    const password = `teacher-pass-${runId}`;
    const students = [student("maya-chen", "Maya Chen", `maya-${runId}@classloop.test`), student("uma-patel", "Uma Patel", `uma-${runId}@classloop.test`)];
    const published = makeSession(email, `published-${runId}`, `Ratios ${runId}`, {
      students,
      followUps: students.map((item) => followUp(item.id, "Finish page 4", dateDaysAgo(-3), "todo")),
    });
    let sendRequests = 0;
    await page.route("**/api/integrations/status", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ email: { configured: true, provider: "Gmail SMTP" }, composio: { configured: false, toolkits: [] } }),
      }),
    );
    await page.route("**/api/email/send-recaps", async (route) => {
      sendRequests += 1;
      const body = route.request().postDataJSON() as { recipients: string[] };
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ provider: "Gmail SMTP", sentAt: new Date().toISOString(), recipients: body.recipients, skipped: [], failed: [] }),
      });
    });
    await seedWorkspace(page, {
      accounts: [makeAccount("teacher", `Publish Teacher ${runId}`, email, password)],
      sessions: [published],
      draft: published,
    });
    await signIn(page, "teacher", email, password);

    await goToRoute(page, "report?session=retention-purged-id");
    await expect(page.getByRole("status").filter({ hasText: /That session was not found/i })).toBeVisible();
    await expect(page.getByRole("heading", { name: `Ratios ${runId}` })).toBeVisible();
    await expect(page.getByText("No sessions yet")).toHaveCount(0);

    await goToRoute(page, "publish-preview");
    const sendButton = page.locator(".delivery-card").getByRole("button", { name: /send recap emails|sending|emails sent/i });
    await expect(sendButton).toHaveText(/send recap emails/i);
    await sendButton.click();
    await expect(sendButton).toHaveText(/sending/i);
    await goToRoute(page, "dashboard");
    await goToRoute(page, "publish-preview");
    // The send is still running, so the remounted page must not offer a second send.
    await expect(sendButton).toHaveText(/sending/i);
    await expect(sendButton).toBeDisabled();
    await expect(sendButton).toHaveText(/emails sent/i, { timeout: 10_000 });
    expect(sendRequests).toBe(1);
  });

  test("publish preview with no roster shows an empty state instead of an invented student", async ({ page }) => {
    const runId = Date.now().toString(36);
    const email = `empty-roster-${runId}@classloop.test`;
    const password = `teacher-pass-${runId}`;
    const draft = makeSession(email, `empty-${runId}`, `No roster ${runId}`, { status: "draft" });
    await seedWorkspace(page, { accounts: [makeAccount("teacher", `Empty Roster ${runId}`, email, password)], draft });
    await signIn(page, "teacher", email, password);
    await goToRoute(page, "publish-preview");
    await expect(page.getByText("No students to preview")).toBeVisible();
    await expect(page.locator(".student-preview-frame")).toHaveCount(0);
  });

  test("student dashboard resolves the student per session and only offers open work", async ({ page }) => {
    const runId = Date.now().toString(36);
    const teacherEmail = `owner-${runId}@classloop.test`;
    const mayaEmail = `maya-${runId}@classloop.test`;
    const password = `student-pass-${runId}`;
    const newer = makeSession(teacherEmail, `newer-${runId}`, `Newer class ${runId}`, {
      students: [student("maya-chen-2", "Maya Chen", mayaEmail)],
      followUps: [followUp("maya-chen-2", "Newer open task", dateDaysAgo(-5), "todo")],
    });
    const older = makeSession(teacherEmail, `older-${runId}`, `Older class ${runId}`, {
      date: dateDaysAgo(10),
      students: [student("maya-chen", "Maya Chen", mayaEmail), student("maya-chen-2", "Maya Cruz", `cruz-${runId}@classloop.test`)],
      followUps: [
        followUp("maya-chen", "Older reviewed task", dateDaysAgo(8), "reviewed"),
        followUp("maya-chen-2", "Someone else's task", dateDaysAgo(8), "todo"),
      ],
      submissions: [
        { studentId: "maya-chen", sessionId: `older-${runId}`, status: "reviewed", note: "stuck on #3", submittedAt: new Date().toISOString(), reviewedAt: new Date().toISOString() },
      ],
    });
    await seedWorkspace(page, {
      accounts: [makeAccount("student", "Maya Chen", mayaEmail, password)],
      sessions: [newer, older],
    });
    await signIn(page, "student", mayaEmail, password);

    const tasks = page.locator(".task-list");
    await expect(tasks).toContainText("Older reviewed task");
    await expect(tasks).not.toContainText("Someone else's task");
    await expect(page.locator(".dashboard-pulse-stat").filter({ hasText: "Next due" })).toContainText(`Newer class ${runId}`);

    const markComplete = page.locator(".today-actions").getByRole("button", { name: /mark complete|completed/i });
    await markComplete.click();
    await expect(markComplete).toHaveText(/completed/i);
    await expect(markComplete).toBeDisabled();

    // Re-confirming an already reviewed check-in keeps the review and the student's note.
    await goToRoute(page, `student-session?session=older-${runId}`);
    await expect(page.getByLabel("Note to teacher")).toHaveValue("stuck on #3");
    await page.getByRole("button", { name: /completed!/i }).click();
    await expect(page.locator(".student-session-header")).toBeVisible();
    await goToRoute(page, "student");
    const olderRow = page.locator(".task-row").filter({ hasText: "Older reviewed task" });
    await expect(olderRow).toContainText(/reviewed/i);
  });

  test("analytics keeps same-name learners apart and queues only students below the present baseline", async ({ page }) => {
    const runId = Date.now().toString(36);
    const email = `analytics-${runId}@classloop.test`;
    const password = `teacher-pass-${runId}`;
    const period1 = makeSession(email, `p1-${runId}`, `Period 1 ${runId}`, {
      students: [student("chris-lee", "Chris Lee", `chris.one-${runId}@classloop.test`), student("avery-kim", "Avery Kim", `avery-${runId}@classloop.test`)],
      attendance: { "chris-lee": "present", "avery-kim": "present" },
      followUps: [followUp("chris-lee", "P1 task", dateDaysAgo(-2), "todo", 36), followUp("avery-kim", "P1 task", dateDaysAgo(-2), "todo", 52)],
    });
    const period3 = makeSession(email, `p3-${runId}`, `Period 3 ${runId}`, {
      students: [student("chris-lee", "Chris Lee", `chris.three-${runId}@classloop.test`)],
      attendance: { "chris-lee": "present" },
      followUps: [followUp("chris-lee", "P3 task", dateDaysAgo(-2), "todo", 65)],
    });
    await seedWorkspace(page, {
      accounts: [makeAccount("teacher", `Analytics Teacher ${runId}`, email, password)],
      sessions: [period1, period3],
    });
    await signIn(page, "teacher", email, password);
    await goToRoute(page, "analytics");

    await expect(page.locator(".readiness-row").filter({ hasText: "Chris Lee" })).toHaveCount(2);
    const queue = page.locator(".action-queue");
    await expect(queue.getByText("Chris Lee may need a teacher touchpoint")).toHaveCount(1);
    await expect(queue).not.toContainText("Avery Kim");
  });

  test("export carries draft, classes and rosters, and retention counts an expired draft", async ({ page }) => {
    const runId = Date.now().toString(36);
    const email = `privacy-${runId}@classloop.test`;
    const password = `teacher-pass-${runId}`;
    const now = new Date().toISOString();
    const oldDraft = makeSession(email, `old-draft-${runId}`, `Old draft ${runId}`, { status: "draft", date: dateDaysAgo(400) });
    await seedWorkspace(page, {
      accounts: [makeAccount("teacher", `Privacy Teacher ${runId}`, email, password)],
      draft: oldDraft,
      classGroups: [
        { id: `class-${runId}`, ownerEmail: email, name: "Period 5", defaultSessionType: "General classroom", students: [student("ana", "Ana Ruiz", "ana@classloop.test")], createdAt: now, updatedAt: now },
      ],
      rosterTemplates: [
        { id: `tpl-${runId}`, ownerEmail: email, name: "Club roster", sessionType: "Club meeting", students: [student("ben", "Ben Ito", "ben@classloop.test")], createdAt: now, updatedAt: now },
      ],
    });
    await signIn(page, "teacher", email, password);
    await goToRoute(page, "privacy");

    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: /export workspace data/i }).click();
    const download = await downloadPromise;
    const exported = JSON.parse(await readFile(await download.path(), "utf8")) as {
      draft?: { id: string } | null;
      classGroups?: ClassGroup[];
      rosterTemplates?: RosterTemplate[];
    };
    expect(exported.draft?.id).toBe(`old-draft-${runId}`);
    expect(exported.classGroups?.map((group) => group.name)).toEqual(["Period 5"]);
    expect(exported.rosterTemplates?.map((template) => template.name)).toEqual(["Club roster"]);

    await respondToConfirm(
      page,
      () => page.getByRole("button", { name: /enforce retention/i }).click(),
      /Delete the unpublished draft older than 365 days/,
      "accept",
    );
    const retentionStatus = page.getByRole("status").filter({ hasText: /Deleted 1 expired session/i });
    await expect(retentionStatus).toBeVisible();
    // Playwright builds with Supabase configured, and this local teacher has no cloud session, so the plan is unknown.
    await expect(retentionStatus).toContainText(/cloud copy was not changed because cloud sync is not signed in/i);

    await respondToConfirm(
      page,
      () => page.getByRole("button", { name: /delete all class data/i }).click(),
      /Delete this teacher workspace's sessions/,
      "accept",
    );
    const deleteStatus = page.getByRole("status").filter({ hasText: /deleted on this device/i });
    await expect(deleteStatus).toBeVisible();
    await expect(deleteStatus).toContainText(/cloud copy was not changed because cloud sync is not signed in/i);
  });

  test("retention does not call a published session that is also the open draft an unpublished draft", async ({ page }) => {
    const runId = Date.now().toString(36);
    const email = `retention-${runId}@classloop.test`;
    const password = `teacher-pass-${runId}`;
    const published = makeSession(email, `old-published-${runId}`, `Old published ${runId}`, { date: dateDaysAgo(400) });
    await seedWorkspace(page, {
      accounts: [makeAccount("teacher", `Retention Teacher ${runId}`, email, password)],
      sessions: [published],
      draft: published,
    });
    await signIn(page, "teacher", email, password);
    await goToRoute(page, "privacy");

    await respondToConfirm(
      page,
      () => page.getByRole("button", { name: /enforce retention/i }).click(),
      /^Delete 1 session older than 365 days\? This cannot be undone\.$/,
      "accept",
    );
    await expect(page.getByRole("status").filter({ hasText: /Deleted 1 expired session/i })).toBeVisible();
  });

  test("a student still sees published work when cloud sync cannot be reached at sign-in", async ({ page }) => {
    const runId = Date.now().toString(36);
    const mayaEmail = `offline-maya-${runId}@classloop.test`;
    const password = `student-pass-${runId}`;
    await page.addInitScript(() => {
      (window as Window & { __CLASSLOOP_TEST_AUTO_CLOUD__?: boolean }).__CLASSLOOP_TEST_AUTO_CLOUD__ = true;
    });
    await page.route("**/auth/v1/**", (route) => route.abort("internetdisconnected"));
    const published = makeSession(`owner-${runId}@classloop.test`, `offline-${runId}`, `Offline class ${runId}`, {
      students: [student("maya-chen", "Maya Chen", mayaEmail)],
      followUps: [followUp("maya-chen", "Offline task", dateDaysAgo(-3), "todo")],
    });
    await seedWorkspace(page, { accounts: [makeAccount("student", "Maya Chen", mayaEmail, password)], sessions: [published] });
    await signIn(page, "student", mayaEmail, password);
    // An unreachable cloud says nothing about the account, so it must not be treated as unconfirmed.
    await expect(page.locator(".task-list")).toContainText("Offline task", { timeout: 15_000 });
  });

  test("a cleared check-in link is removed and reopens review, while quick-complete keeps the student's work", async ({ page }) => {
    const runId = Date.now().toString(36);
    const teacherEmail = `owner-${runId}@classloop.test`;
    const mayaEmail = `maya-${runId}@classloop.test`;
    const password = `student-pass-${runId}`;
    const link = "https://docs.example.com/maya-work";
    const now = new Date().toISOString();
    const working = makeSession(teacherEmail, `working-${runId}`, `Working class ${runId}`, {
      students: [student("maya-chen", "Maya Chen", mayaEmail)],
      followUps: [followUp("maya-chen", "Working task", dateDaysAgo(-5), "in_progress")],
      submissions: [{ studentId: "maya-chen", sessionId: `working-${runId}`, status: "working", note: "half done", attachmentUrl: link }],
    });
    const reviewed = makeSession(teacherEmail, `reviewed-${runId}`, `Reviewed class ${runId}`, {
      date: dateDaysAgo(10),
      students: [student("maya-chen", "Maya Chen", mayaEmail)],
      followUps: [followUp("maya-chen", "Reviewed task", dateDaysAgo(8), "reviewed")],
      submissions: [
        { studentId: "maya-chen", sessionId: `reviewed-${runId}`, status: "reviewed", note: "my essay", attachmentUrl: link, submittedAt: now, reviewedAt: now },
      ],
    });
    await seedWorkspace(page, { accounts: [makeAccount("student", "Maya Chen", mayaEmail, password)], sessions: [working, reviewed] });
    await signIn(page, "student", mayaEmail, password);

    // Dashboard quick-complete submits the latest work without dropping the link or note already saved.
    const markComplete = page.locator(".today-actions").getByRole("button", { name: /mark complete|completed/i });
    await markComplete.click();
    await expect(markComplete).toHaveText(/completed/i);
    await goToRoute(page, `student-session?session=working-${runId}`);
    await expect(page.getByLabel("File or link")).toHaveValue(link);
    await expect(page.getByLabel("Note to teacher")).toHaveValue("half done");

    // Removing a wrong link is new work: the link goes and the teacher's review no longer applies.
    await goToRoute(page, `student-session?session=reviewed-${runId}`);
    await expect(page.getByLabel("File or link")).toHaveValue(link);
    await page.getByLabel("File or link").fill("");
    await page.getByRole("button", { name: /completed!|complete check-in/i }).click();
    await goToRoute(page, "student");
    const reviewedRow = page.locator(".task-row").filter({ hasText: "Reviewed task" });
    await expect(reviewedRow).toContainText(/submitted/i);
    await goToRoute(page, `student-session?session=reviewed-${runId}`);
    await expect(page.getByLabel("File or link")).toHaveValue("");
    await expect(page.getByLabel("Note to teacher")).toHaveValue("my essay");
  });

  test("a student's busy audit history never pushes out the teacher's entries", async ({ page }) => {
    const runId = Date.now().toString(36);
    const teacherEmail = `audit-teacher-${runId}@classloop.test`;
    const mayaEmail = `audit-maya-${runId}@classloop.test`;
    const password = `audit-pass-${runId}`;
    const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    const studentEntries = Array.from({ length: 260 }, (_, index) => ({
      id: `audit-student-${index}`,
      actorEmail: mayaEmail,
      actorRole: "student",
      action: "login",
      detail: "Student signed in.",
      createdAt: minutesAgo(index + 1),
    }));
    const teacherEntries = [1, 2, 3].map((index) => ({
      id: `audit-teacher-${index}`,
      actorEmail: teacherEmail,
      actorRole: "teacher",
      action: "export_workspace",
      detail: `Teacher export ${index} ${runId}`,
      createdAt: minutesAgo(600 + index),
    }));
    await seedWorkspace(page, {
      accounts: [makeAccount("teacher", "Audit Teacher", teacherEmail, password), makeAccount("student", "Maya Chen", mayaEmail, password)],
    });
    await page.evaluate((entries) => localStorage.setItem("classloop:audit:v1", JSON.stringify(entries)), [...studentEntries, ...teacherEntries]);
    await page.reload();

    await signIn(page, "student", mayaEmail, password);
    await page.getByRole("button", { name: /sign out/i }).click();
    await signIn(page, "teacher", teacherEmail, password);
    await goToRoute(page, "privacy");
    const auditList = page.locator(".audit-list");
    for (const entry of teacherEntries) await expect(auditList).toContainText(entry.detail);
  });
});
