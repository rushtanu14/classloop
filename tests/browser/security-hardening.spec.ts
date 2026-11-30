import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import type { Session, Student } from "../../src/types";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const teacher = { email: "teacher@hardening.test", password: "hardening-teacher-1", name: "Ms. Hardening" };
const studentAccount = { email: "maya@hardening.test", password: "hardening-student-1", name: "Maya Chen" };
const formulaName = '=HYPERLINK("http://evil.example","Leo")';
const pbkdf2Pattern = /^pbkdf2\$600000\$[0-9a-f]{32}\$[0-9a-f]{64}$/;

function legacyHash(password: string) {
  return createHash("sha256").update(password).digest("hex");
}

function hardeningSession(): Session {
  const maya: Student = { id: "maya-chen", name: "Maya Chen", email: studentAccount.email, avatarColor: "#10b981" };
  const leo: Student = { id: "leo-formula", name: formulaName, email: "leo@hardening.test", avatarColor: "#0ea5e9" };
  return {
    id: "session-hardening",
    ownerEmail: teacher.email,
    title: "Hardening review",
    type: "General classroom",
    date: "2026-05-01",
    status: "published",
    students: [maya, leo],
    transcript: "Ms. Hardening: Today we practiced loops.\nMaya Chen: I liked the loops.",
    notes: "Private teacher note about Leo.",
    recap: "We practiced loops.",
    essentialQuestions: ["What is a loop?"],
    attendance: { [maya.id]: "absent", [leo.id]: "present" },
    resources: [],
    actionItems: [
      {
        id: "action-support",
        title: "Maya Chen support check",
        description: "Teacher-only support check.",
        ownerId: maya.id,
        dueDate: "2026-05-03",
        status: "todo",
        source: "teacher",
      },
    ],
    participationEvents: [
      { id: "event-quiet", studentId: maya.id, type: "quiet", text: "Present but flagged for a private confidence check-in", confidence: 1, approved: true },
      { id: "event-chat", studentId: maya.id, type: "chat", text: "I liked the loops.", confidence: 1, approved: true },
    ],
    followUps: [
      { studentId: maya.id, reminder: "Bring your loop worksheet.", catchUp: "Review the loop slides.", tasks: ["Loop worksheet"], dueDate: "2026-05-03", status: "submitted", score: 80 },
      { studentId: leo.id, reminder: "Finish the loop worksheet.", catchUp: "Review the loop slides.", tasks: ["Loop worksheet"], dueDate: "2026-05-03", status: "todo", score: 70 },
    ],
    submissions: [
      { studentId: maya.id, sessionId: "session-hardening", status: "submitted", note: "Done", attachmentUrl: "javascript:alert(document.domain)", submittedAt: "2026-05-02T12:00:00.000Z" },
    ],
    unmatchedParticipants: [],
    importWarnings: [],
    transcriptAliases: {},
    emailDelivery: { status: "not_sent", recipients: [], skipped: [] },
  } as Session;
}

async function seedWorkspace(page: Page) {
  await page.goto("/manifest.webmanifest");
  await page.evaluate(
    ({ accounts, sessions }) => {
      localStorage.clear();
      sessionStorage.clear();
      localStorage.setItem("classloop:accounts:v1", JSON.stringify(accounts));
      localStorage.setItem("classloop:sessions:v3", JSON.stringify(sessions));
    },
    {
      accounts: [
        { id: "teacher-hardening", role: "teacher", email: teacher.email, name: teacher.name, passwordHash: legacyHash(teacher.password), createdAt: "2026-05-01T00:00:00.000Z" },
        { id: "student-hardening", role: "student", email: studentAccount.email, name: studentAccount.name, passwordHash: legacyHash(studentAccount.password), createdAt: "2026-05-01T00:00:00.000Z" },
      ],
      sessions: [hardeningSession()],
    },
  );
  await page.goto("/#/dashboard");
}

async function signInAs(page: Page, role: "teacher" | "student", email: string, password: string) {
  const signInHeading = page.getByText(/Sign in to ClassLoop/i);
  if (!(await signInHeading.isVisible().catch(() => false))) {
    await page.waitForSelector(".auth-entry-actions, .auth-mode-link", { timeout: 15_000 });
    const logInButton = page.locator(".auth-entry-actions").getByRole("button", { name: /^log in$/i });
    if (await logInButton.isVisible().catch(() => false)) await logInButton.click();
    else await page.locator(".auth-mode-link").click();
    await expect(signInHeading).toBeVisible();
  }
  await page.getByRole("tab", { name: /^class$/i }).click();
  await page.getByRole("tab", { name: role === "teacher" ? /^teacher$/i : /^student$/i }).click();
  await page.getByPlaceholder("name@example.com").fill(email);
  await page.getByPlaceholder("Enter password").fill(password);
  await page.locator("form.login-form button[type='submit']").click();
  const walkthrough = page.getByRole("dialog", { name: /classloop guided walkthrough/i });
  await walkthrough.waitFor({ state: "visible", timeout: 3_000 }).catch(() => undefined);
  if (await walkthrough.isVisible().catch(() => false)) {
    await walkthrough.getByRole("button", { name: /skip/i }).click({ force: true });
  }
}

async function storedPasswordHashes(page: Page) {
  return page.evaluate(async () => {
    const stored = localStorage.getItem("classloop:secure:accounts:v1");
    const rawKey = localStorage.getItem("classloop:local-storage-key:v1");
    if (!stored || !rawKey) return {};
    const decode = (value: string) => Uint8Array.from(window.atob(value), (character) => character.charCodeAt(0));
    const envelope = JSON.parse(stored) as { encrypted?: boolean; iv?: string; payload?: string };
    if (!envelope.encrypted || !envelope.iv || !envelope.payload) return {};
    const key = await crypto.subtle.importKey("raw", decode(rawKey), "AES-GCM", false, ["decrypt"]);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: decode(envelope.iv) }, key, decode(envelope.payload));
    const accounts = JSON.parse(new TextDecoder().decode(plain)) as Array<{ email: string; passwordHash: string }>;
    return Object.fromEntries(accounts.map((account) => [account.email, account.passwordHash]));
  });
}

// page.route must see every request, including ones a service worker would otherwise answer.
test.use({ serviceWorkers: "block" });

test.describe("security hardening", () => {
  test("student portal hides teacher-private flags and gets only the student's own records", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Runs once on the desktop browser project.");
    test.setTimeout(60_000);
    const feedbackPayloads: Array<{ metadata: Record<string, unknown> }> = [];
    await page.route("**/api/feedback", async (route) => {
      feedbackPayloads.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, notified: false }) });
    });

    await seedWorkspace(page);
    await signInAs(page, "student", studentAccount.email, studentAccount.password);
    await expect(page.getByRole("heading", { name: /Maya Chen's follow-up dashboard/i })).toBeVisible();
    await expect(page.getByText("Bring your loop worksheet.").first()).toBeVisible();
    await expect(page.getByText("I liked the loops.").first()).toBeVisible();
    for (const privateText of [/Quiet flag/i, /private confidence/i, /Missed session/i, /marked absent/i, /support check/i, /Individual action item/i]) {
      await expect(page.getByText(privateText)).toHaveCount(0);
    }

    await page.getByRole("button", { name: /Rate 5 out of 5/i }).click();
    await expect.poll(() => feedbackPayloads.length).toBe(1);
    expect(feedbackPayloads[0].metadata.transcriptCharacters, "student pages must not receive the raw transcript").toBe(0);

    await page.getByRole("button", { name: /open detail/i }).click();
    await expect(page.getByText(/My participation/i)).toBeVisible();
    await expect(page.getByText("I liked the loops.").first()).toBeVisible();
    await expect(page.getByText(/Quiet flag|private confidence/i)).toHaveCount(0);
  });

  test("legacy password hashes upgrade to PBKDF2, CSV exports neutralise formulas, and unsafe submitted links stay text", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Runs once on the desktop browser project.");
    test.setTimeout(90_000);
    await seedWorkspace(page);
    await signInAs(page, "teacher", teacher.email, teacher.password);
    await expect(page.getByText("Today in ClassLoop")).toBeVisible();
    await expect.poll(async () => (await storedPasswordHashes(page))[teacher.email] ?? "", { timeout: 15_000 }).toMatch(pbkdf2Pattern);
    expect((await storedPasswordHashes(page))[studentAccount.email]).toBe(legacyHash(studentAccount.password));

    await page.getByRole("button", { name: /sign out/i }).click();
    await signInAs(page, "teacher", teacher.email, "wrong-password-123");
    await expect(page.getByText(/Password is incorrect/i)).toBeVisible();
    await page.getByPlaceholder("Enter password").fill(teacher.password);
    await page.locator("form.login-form button[type='submit']").click();
    await expect(page.getByText("Today in ClassLoop")).toBeVisible();

    await page.goto("/#/report?session=session-hardening");
    const csvDownload = page.waitForEvent("download");
    await page.getByRole("button", { name: /^export$/i }).click();
    await page.getByRole("menuitem", { name: /download csv/i }).click();
    const csv = await readFile((await (await csvDownload).path())!, "utf8");
    expect(csv).toContain(`"'=HYPERLINK(""http://evil.example"",""Leo"")"`);
    expect(csv).not.toMatch(/(^|,)=HYPERLINK/m);

    await page.goto("/#/student-session?session=session-hardening");
    await expect(page.getByText(/Submitted link:/i).first()).toBeVisible();
    await expect(page.getByText("javascript:alert(document.domain)").first()).toBeVisible();
    await expect(page.locator('a[href^="javascript:"]')).toHaveCount(0);
  });

  test("production build runs under the vercel.json Content-Security-Policy", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Runs once on the desktop browser project.");
    test.setTimeout(240_000);
    const vercel = JSON.parse(readFileSync(path.join(repoRoot, "vercel.json"), "utf8")) as {
      headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
    };
    const csp = vercel.headers.flatMap((block) => block.headers).find((header) => header.key === "Content-Security-Policy")?.value;
    expect(csp, "vercel.json must set an enforced Content-Security-Policy").toBeTruthy();

    if (!existsSync(path.join(repoRoot, "dist/index.html"))) {
      const build = spawnSync(process.execPath, ["node_modules/vite/bin/vite.js", "build"], { cwd: repoRoot, stdio: "ignore", timeout: 180_000 });
      expect(build.status, "vite build must succeed before the CSP check").toBe(0);
    }
    const port = Number(process.env.CLASSLOOP_PLAYWRIGHT_PORT || 5177) + 1000;
    const origin = `http://127.0.0.1:${port}`;
    let preview: ChildProcess | undefined;
    try {
      preview = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "preview", "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
        cwd: repoRoot,
        stdio: "ignore",
      });
      await expect.poll(() => fetch(origin).then((response) => response.status).catch(() => 0), { timeout: 30_000 }).toBe(200);

      await page.route(`${origin}/**`, async (route) => {
        const response = await route.fetch();
        const isApi = new URL(route.request().url()).pathname.startsWith("/api/");
        await route.fulfill({ response, headers: isApi ? response.headers() : { ...response.headers(), "content-security-policy": csp! } });
      });
      const violations: string[] = [];
      page.on("console", (message) => {
        if (/Content Security Policy|Refused to (load|execute|connect|apply|frame)/i.test(message.text())) violations.push(message.text());
      });
      await page.addInitScript(() => {
        document.addEventListener("securitypolicyviolation", (event) => {
          console.error(`Content Security Policy violation: ${event.violatedDirective} ${event.blockedURI}`);
        });
      });

      await page.goto(`${origin}/`);
      await expect(page.locator("#root")).not.toBeEmpty();
      await page.goto(`${origin}/#/features`);
      await expect(page.locator("#root")).not.toBeEmpty();
      await page.goto(`${origin}/#/dashboard`);
      await signInAs(page, "teacher", "teacher@classloop.demo", "classloop-teacher");
      await expect(page.getByText("Today in ClassLoop")).toBeVisible({ timeout: 15_000 });
      // A teacher's https image backdrop must load under the enforced policy; CSP blocks it before page.route sees it.
      const backdropUrl = "https://backdrop.classloop.test/classroom.png";
      let backdropRequests = 0;
      await page.route(backdropUrl, async (route) => {
        backdropRequests += 1;
        const onePixelPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
        await route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from(onePixelPng, "base64") });
      });
      await page.goto(`${origin}/#/appearance`);
      await page.getByLabel(/image backdrop url/i).fill(backdropUrl);
      await expect(page.locator(".live-theme-preview")).toHaveAttribute("style", /classroom\.png/);
      await expect.poll(() => backdropRequests, { timeout: 10_000 }).toBeGreaterThan(0);
      await page.goto(`${origin}/#/student`);
      await expect(page.getByText(/follow-up dashboard/i).first()).toBeVisible();
      await page.waitForTimeout(500);
      expect(violations, "the production bundle must not trip the CSP").toEqual([]);
    } finally {
      preview?.kill();
    }
  });
});
