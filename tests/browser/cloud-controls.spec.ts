import { expect, test, type Page, type Route } from "@playwright/test";

const supabaseProjectRef = "classloop-playwright";
const supabaseAccessToken = "cloud-controls-playwright-access-token";
const supabaseRefreshToken = "cloud-controls-playwright-refresh-token";

type CloudStateCall = {
  method: string;
  authorization: string;
  body: Record<string, unknown> | null;
  expectedUpdatedAt: string | null;
  status: number;
};

type CloudCopy = { state: Record<string, unknown>; updatedAt: string };

type CloudMock = {
  tokenRequests: number;
  cloudStateCalls: CloudStateCall[];
  logoutShouldFail: boolean;
  remote: CloudCopy | null;
};

function remoteWorkspace(
  email: string,
  { classes = [] as string[], sessions = [] as Record<string, unknown>[] } = {},
): Record<string, unknown> {
  return {
    sessions,
    personalMeetings: [],
    draft: null,
    demoLoaded: false,
    classGroups: classes.map((name, index) => classGroup(`remote-cloud-controls-class-${index}`, email, name)),
    rosterTemplates: [],
    privacySettings: {
      retentionDays: 180,
      recordingConsentRequired: true,
      allowStudentExport: true,
      auditLogEnabled: false,
      noTrainingOnStudentData: true,
    },
    auditLog: [],
  };
}

function minimalSession(id: string, ownerEmail: string, title: string) {
  return {
    id,
    ownerEmail,
    isDemo: false,
    title,
    type: "General classroom",
    date: "2026-07-28",
    status: "published",
    students: [],
    transcript: "Ms. Rivera: Today we reviewed loops.",
    notes: "",
    structuredTranscript: {
      title: `${title} transcript`,
      source: "paste",
      generatedAt: "2026-07-28T12:00:00.000Z",
      text: "Ms. Rivera: Today we reviewed loops.",
      segments: [{ id: "transcript-loops", speaker: "Ms. Rivera", text: "Today we reviewed loops." }],
    },
    recap: `${title} recap`,
    essentialQuestions: [],
    attendance: {},
    resources: [],
    actionItems: [],
    participationEvents: [],
    followUps: [],
    unmatchedParticipants: [],
  };
}

function classGroup(id: string, ownerEmail: string, name: string) {
  const timestamp = "2026-07-28T12:00:00.000Z";
  return {
    id,
    ownerEmail,
    name,
    description: `${name} browser fixture`,
    defaultSessionType: "General classroom",
    students: [],
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

async function openSignInForm(page: Page) {
  const signInHeading = page.getByText(/Sign in to ClassLoop/i);
  if (await signInHeading.isVisible().catch(() => false)) return;

  await page.waitForSelector(".auth-entry-actions, .auth-mode-link", { timeout: 15_000 });
  const loginButton = page.locator(".auth-entry-actions").getByRole("button", { name: /^log in$/i });
  if (await loginButton.isVisible().catch(() => false)) {
    await loginButton.click();
  } else {
    await page.locator(".auth-mode-link").click();
  }
  await expect(signInHeading).toBeVisible();
}

async function chooseTeacherRole(page: Page) {
  await page.getByRole("tab", { name: /^class$/i }).click();
  await page.getByRole("tab", { name: /^teacher$/i }).click();
  await expect(page.getByPlaceholder("name@example.com")).toBeVisible();
}

async function resetAndSeedLocalTeacher(
  page: Page,
  {
    email,
    password,
    localClassName,
    localSessions = [],
  }: {
    email: string;
    password: string;
    localClassName?: string;
    localSessions?: Record<string, unknown>[];
  },
) {
  await page.goto("/#/dashboard");
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await page.reload();
  await openSignInForm(page);

  await page.evaluate(
    async ({ email: accountEmail, password: accountPassword, localClassName: className, localSessions: sessions }) => {
      const passwordBytes = new TextEncoder().encode(accountPassword);
      const digest = await crypto.subtle.digest("SHA-256", passwordBytes);
      const passwordHash = Array.from(new Uint8Array(digest))
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
      const timestamp = "2026-07-28T12:00:00.000Z";

      localStorage.setItem(
        "classloop:accounts:v1",
        JSON.stringify([
          {
            id: "teacher-cloud-controls",
            role: "teacher",
            email: accountEmail,
            name: "Cloud Controls Teacher",
            passwordHash,
            createdAt: timestamp,
            theme: "classroom",
          },
        ]),
      );
      if (className) {
        localStorage.setItem(
          "classloop:class-groups:v1",
          JSON.stringify([
            {
              id: "local-cloud-controls-class",
              ownerEmail: accountEmail,
              name: className,
              description: `${className} browser fixture`,
              defaultSessionType: "General classroom",
              students: [],
              createdAt: timestamp,
              updatedAt: timestamp,
            },
          ]),
        );
      }
      if (sessions.length) localStorage.setItem("classloop:sessions:v3", JSON.stringify(sessions));
      localStorage.setItem(
        "classloop:privacy:v1",
        JSON.stringify({
          retentionDays: 180,
          recordingConsentRequired: true,
          allowStudentExport: true,
          auditLogEnabled: false,
          noTrainingOnStudentData: true,
        }),
      );
    },
    { email, password, localClassName, localSessions },
  );

  await page.reload();
  await openSignInForm(page);
  await chooseTeacherRole(page);
  await page.getByPlaceholder("name@example.com").fill(email);
  await page.getByPlaceholder("Enter password").fill(password);
  await page.locator("form.login-form button[type='submit']").click();
  await expect(page.getByText("Today in ClassLoop")).toBeVisible({ timeout: 15_000 });
}

async function openPlanOptions(page: Page) {
  await page.getByRole("button", { name: /^plan options$/i }).click();
  await expect(page.getByRole("heading", { level: 2, name: /^Plan options\.$/i })).toBeVisible();
}

function cloudControls(page: Page) {
  return page.locator("details.settings-options-panel").filter({
    hasText: "Upload this device or pull the latest cloud copy.",
  });
}

async function openCloudControls(page: Page) {
  const controls = cloudControls(page);
  const isOpen = await controls.evaluate((element) => (element as HTMLDetailsElement).open);
  if (!isOpen) {
    await controls.locator("summary").click();
  }
  return controls;
}

async function supabaseSessionStorageKeys(page: Page) {
  return page.evaluate((projectRef) => {
    const prefix = `sb-${projectRef}-auth-token`;
    const matchingKeys = (storage: Storage) =>
      Object.keys(storage).filter((key) => key === prefix || key.startsWith(`${prefix}-`));
    return {
      local: matchingKeys(localStorage),
      session: matchingKeys(sessionStorage),
    };
  }, supabaseProjectRef);
}

async function handleNextConfirm(page: Page, action: "accept" | "dismiss") {
  return new Promise<string>((resolve, reject) => {
    page.once("dialog", (dialog) => {
      const message = dialog.message();
      const response = action === "accept" ? dialog.accept() : dialog.dismiss();
      void response.then(() => resolve(message), reject);
    });
  });
}

async function fulfillJson(route: Route, body: unknown, status = 200) {
  await route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

// Mirrors server/backend/api/cloud-state.js: GET returns { state, updatedAt }; PUT is Pro-only (403 for Free) and a
// compare-and-swap on ?expectedUpdatedAt that answers 409 when the cloud copy moved on (or exists when no version was sent).
async function mockCloudBackend(
  page: Page,
  email: string,
  remote: CloudCopy | null,
  { plan = "pro" }: { plan?: "free" | "pro" } = {},
): Promise<CloudMock> {
  const mock: CloudMock = {
    tokenRequests: 0,
    cloudStateCalls: [],
    logoutShouldFail: false,
    remote,
  };
  let writes = 0;
  const fakeUser = {
    id: "00000000-0000-4000-8000-000000000789",
    aud: "authenticated",
    role: "authenticated",
    email,
    email_confirmed_at: "2026-07-28T12:00:00.000Z",
    confirmed_at: "2026-07-28T12:00:00.000Z",
    last_sign_in_at: "2026-07-28T12:00:00.000Z",
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: {
      product: "ClassLoop",
      plan: "free",
      role: "teacher",
      name: "Cloud Controls Teacher",
      source: "playwright",
    },
    identities: [],
    created_at: "2026-07-28T12:00:00.000Z",
    updated_at: "2026-07-28T12:00:00.000Z",
  };
  const session = {
    access_token: supabaseAccessToken,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    refresh_token: supabaseRefreshToken,
    user: fakeUser,
  };

  await page.route("**/auth/v1/token**", async (route) => {
    mock.tokenRequests += 1;
    await fulfillJson(route, session);
  });
  await page.route("**/auth/v1/user**", async (route) => {
    await fulfillJson(route, fakeUser);
  });
  await page.route("**/auth/v1/logout**", async (route) => {
    if (mock.logoutShouldFail) {
      await fulfillJson(route, { error: "logout_unavailable", message: "Logout unavailable" }, 503);
      return;
    }
    await route.fulfill({ status: 204, body: "" });
  });
  await page.route("**/api/profile", async (route) => {
    await fulfillJson(route, {
      email,
      role: "teacher",
      billingProfile:
        plan === "pro"
          ? { tier: "pro", status: "active", customerId: "cus_cloud_controls" }
          : { tier: "free", status: "not_configured" },
      noTrainingOnStudentData: true,
    });
  });
  await page.route("**/api/integrations/status", async (route) => {
    await fulfillJson(route, {});
  });
  await page.route("**/api/cloud-state**", async (route) => {
    const request = route.request();
    const method = request.method();
    const expectedUpdatedAt = new URL(request.url()).searchParams.get("expectedUpdatedAt");
    const call: CloudStateCall = {
      method,
      authorization: request.headers().authorization ?? "",
      body:
        method === "PUT"
          ? (JSON.parse(request.postData() ?? "{}") as Record<string, unknown>)
          : null,
      expectedUpdatedAt,
      status: 200,
    };
    mock.cloudStateCalls.push(call);

    if (method === "GET") {
      await fulfillJson(route, { state: mock.remote?.state ?? null, updatedAt: mock.remote?.updatedAt ?? null });
      return;
    }

    // Like the server, DELETE has no Pro check.
    if (method === "DELETE") {
      mock.remote = null;
      await fulfillJson(route, { ok: true });
      return;
    }

    if (plan !== "pro") {
      call.status = 403;
      await fulfillJson(route, { error: "Cloud sync is a Pro feature." }, 403);
      return;
    }
    const stale = mock.remote
      ? !expectedUpdatedAt || Date.parse(expectedUpdatedAt) !== Date.parse(mock.remote.updatedAt)
      : Boolean(expectedUpdatedAt);
    if (stale) {
      call.status = 409;
      await fulfillJson(route, { error: "The cloud copy changed since this device last synced." }, 409);
      return;
    }
    writes += 1;
    const updatedAt = new Date(Date.UTC(2026, 6, 29, 9, writes)).toISOString();
    mock.remote = { state: call.body ?? {}, updatedAt };
    await fulfillJson(route, { ok: true, updatedAt });
  });

  return mock;
}

test.describe("Cloud workspace controls", () => {
  test.beforeEach(async ({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Cloud-control state coverage only needs one browser project.");
  });

  test("same-email local teacher can upload, confirm a destructive download, and disconnect the cloud session", async ({
    page,
  }) => {
    const runId = Date.now().toString(36);
    const email = `cloud-controls-${runId}@classloop.test`;
    const password = `cloud-controls-password-${runId}`;
    const localClassName = `Local class ${runId}`;
    const remoteClassName = `Cloud class ${runId}`;
    await page.addInitScript(() => {
      (window as Window & { __CLASSLOOP_TEST_AUTO_CLOUD__?: boolean }).__CLASSLOOP_TEST_AUTO_CLOUD__ = true;
    });
    const cloud = await mockCloudBackend(page, email, {
      state: remoteWorkspace(email, { classes: [`Earlier cloud class ${runId}`] }),
      updatedAt: "2026-07-28T18:30:00.000+00:00",
    });

    await resetAndSeedLocalTeacher(page, {
      email,
      password,
      localClassName,
      localSessions: [minimalSession("legacy-text-session", email, `Legacy transcript ${runId}`)],
    });
    await openPlanOptions(page);
    await expect(page.getByText(`Connected as ${email}`)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByLabel("Cloud email", { exact: true })).toHaveCount(0);
    await expect(page.getByLabel("Cloud password", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^sign in$/i })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^create account$/i })).toHaveCount(0);
    expect(cloud.tokenRequests).toBe(1);

    await expect
      .poll(async () => {
        const keys = await supabaseSessionStorageKeys(page);
        return keys.local.length + keys.session.length;
      })
      .toBeGreaterThan(0);

    // This device never synced, so the cloud copy wins unless the teacher explicitly replaces it.
    let controls = await openCloudControls(page);
    const overwriteConfirm = handleNextConfirm(page, "accept");
    await controls.getByRole("button", { name: /Upload this device/i }).click();
    await expect(overwriteConfirm).resolves.toMatch(/may have changes this device has not downloaded/i);
    await expect(page.getByText("Uploaded this account's workspace to cloud sync.")).toBeVisible();
    await expect.poll(() => cloud.cloudStateCalls.filter((call) => call.method === "PUT").length).toBe(2);

    const [rejectedUpload, upload] = cloud.cloudStateCalls.filter((call) => call.method === "PUT");
    expect(rejectedUpload).toMatchObject({ status: 409, expectedUpdatedAt: null });
    expect(upload).toMatchObject({ status: 200, expectedUpdatedAt: "2026-07-28T18:30:00.000+00:00" });
    expect(upload?.authorization).toBe(`Bearer ${supabaseAccessToken}`);
    expect(upload?.body).not.toHaveProperty("accounts");
    expect(upload?.body).not.toHaveProperty("billingProfile");
    expect(upload?.body?.classGroups).toEqual([
      expect.objectContaining({
        ownerEmail: email,
        name: localClassName,
      }),
    ]);
    const uploadedSessions = upload?.body?.sessions as Array<{ structuredTranscript?: Record<string, unknown> }>;
    expect(uploadedSessions).toHaveLength(1);
    expect(uploadedSessions[0].structuredTranscript?.segments).toHaveLength(1);
    expect(uploadedSessions[0].structuredTranscript).not.toHaveProperty("text");

    // Another device uploads newer work.
    cloud.remote = {
      state: remoteWorkspace(email, { classes: [remoteClassName] }),
      updatedAt: "2026-07-28T19:00:00.000Z",
    };

    const dismissedConfirm = handleNextConfirm(page, "dismiss");
    await controls.getByRole("button", { name: /Download cloud copy/i }).click();
    await expect(dismissedConfirm).resolves.toMatch(
      /Replace this account's local workspace with the cloud copy saved /i,
    );
    await expect(page.getByText("Cloud download canceled. Local work was not changed.")).toBeVisible();
    await expect.poll(() => cloud.cloudStateCalls.filter((call) => call.method === "GET").length).toBe(2);

    await page.getByRole("button", { name: /^classes$/i }).click();
    await expect(page.getByText(localClassName, { exact: true })).toBeVisible();
    await expect(page.getByText(remoteClassName, { exact: true })).toHaveCount(0);

    await openPlanOptions(page);
    await expect(page.getByText(`Connected as ${email}`)).toBeVisible();
    controls = await openCloudControls(page);
    const acceptedConfirm = handleNextConfirm(page, "accept");
    await controls.getByRole("button", { name: /Download cloud copy/i }).click();
    await expect(acceptedConfirm).resolves.toMatch(
      /Replace this account's local workspace with the cloud copy/i,
    );
    await expect(page.getByText("Downloaded this account's cloud workspace to this device.")).toBeVisible();
    await expect.poll(() => cloud.cloudStateCalls.filter((call) => call.method === "GET").length).toBe(3);

    const downloads = cloud.cloudStateCalls.filter((call) => call.method === "GET");
    expect(downloads.every((call) => call.authorization === `Bearer ${supabaseAccessToken}`)).toBe(true);
    await page.getByRole("button", { name: /^classes$/i }).click();
    await expect(page.getByText(remoteClassName, { exact: true })).toBeVisible();
    await expect(page.getByText(localClassName, { exact: true })).toHaveCount(0);

    // After downloading, this device is in step, so its next upload replaces the cloud copy without a prompt.
    await openPlanOptions(page);
    controls = await openCloudControls(page);
    await controls.getByRole("button", { name: /Upload this device/i }).click();
    await expect.poll(() => cloud.cloudStateCalls.filter((call) => call.method === "PUT").length).toBe(3);
    expect(cloud.cloudStateCalls.filter((call) => call.method === "PUT")[2]).toMatchObject({
      status: 200,
      expectedUpdatedAt: "2026-07-28T19:00:00.000Z",
    });

    await page.reload();
    await page.goto("/#/dashboard");
    await openSignInForm(page);
    await chooseTeacherRole(page);
    await page.getByPlaceholder("name@example.com").fill(email);
    await page.getByPlaceholder("Enter password").fill(password);
    await page.locator("form.login-form button[type='submit']").click();
    await expect(page.getByText("Today in ClassLoop")).toBeVisible({ timeout: 15_000 });
    await page.getByRole("button", { name: /^classes$/i }).click();
    await expect(page.getByText(remoteClassName, { exact: true })).toBeVisible();
    await expect(page.getByText(localClassName, { exact: true })).toHaveCount(0);

    await openPlanOptions(page);
    await expect(page.getByText(`Connected as ${email}`)).toBeVisible();
    controls = await openCloudControls(page);
    cloud.logoutShouldFail = true;
    await controls.getByRole("button", { name: /Disconnect cloud sync/i }).click();
    await expect(
      page.getByText(/Cloud sync disconnected on this device.*local cloud credentials were cleared/i),
    ).toBeVisible();
    await expect(page.getByText(`Connected as ${email}`)).toHaveCount(0);
    await expect(controls.getByRole("button", { name: /Upload this device/i })).toBeDisabled();
    await expect(controls.getByRole("button", { name: /Download cloud copy/i })).toBeDisabled();
    await expect(controls.getByRole("button", { name: /Disconnect cloud sync/i })).toBeDisabled();
    await expect(controls.getByRole("button", { name: /Delete cloud copy/i })).toBeDisabled();
    await expect(page.getByLabel("Cloud email", { exact: true })).toHaveCount(0);
    await expect(page.getByLabel("Cloud password", { exact: true })).toHaveCount(0);
    await expect.poll(() => supabaseSessionStorageKeys(page)).toEqual({ local: [], session: [] });
  });

  test("a stale device cannot overwrite newer cloud work, and an empty device asks before uploading", async ({
    page,
  }) => {
    const runId = Date.now().toString(36);
    const email = `cloud-stale-${runId}@classloop.test`;
    const password = `cloud-stale-password-${runId}`;
    const newerClassName = `Newer cloud class ${runId}`;
    await page.addInitScript(() => {
      (window as Window & { __CLASSLOOP_TEST_AUTO_CLOUD__?: boolean }).__CLASSLOOP_TEST_AUTO_CLOUD__ = true;
    });
    const cloud = await mockCloudBackend(page, email, {
      state: remoteWorkspace(email, { classes: [`First cloud class ${runId}`] }),
      updatedAt: "2026-07-28T18:30:00.000Z",
    });
    await resetAndSeedLocalTeacher(page, { email, password });
    await openPlanOptions(page);
    await expect(page.getByText(`Connected as ${email}`)).toBeVisible({ timeout: 15_000 });

    const controls = await openCloudControls(page);
    const emptyConfirm = handleNextConfirm(page, "dismiss");
    await controls.getByRole("button", { name: /Upload this device/i }).click();
    await expect(emptyConfirm).resolves.toMatch(/replaces the cloud copy with an empty workspace/i);
    await expect(page.getByText("Upload canceled. The cloud copy was not changed.")).toBeVisible();
    expect(cloud.cloudStateCalls.filter((call) => call.method === "PUT")).toHaveLength(0);

    // Sync this empty device with the cloud copy, then let another device save newer work.
    await controls.getByRole("button", { name: /Download cloud copy/i }).click();
    await expect(page.getByText("Downloaded this account's cloud workspace to this device.")).toBeVisible();
    const newerCopy = {
      state: remoteWorkspace(email, { classes: [newerClassName] }),
      updatedAt: "2026-07-28T20:00:00.000Z",
    };
    cloud.remote = newerCopy;

    const conflictConfirm = handleNextConfirm(page, "dismiss");
    await controls.getByRole("button", { name: /Upload this device/i }).click();
    await expect(conflictConfirm).resolves.toMatch(/cloud copy saved .* may have changes this device has not downloaded/i);
    await expect(
      page.getByText("Upload canceled. Download the cloud copy first to keep changes from other devices."),
    ).toBeVisible();
    const puts = cloud.cloudStateCalls.filter((call) => call.method === "PUT");
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({ status: 409, expectedUpdatedAt: "2026-07-28T18:30:00.000Z" });
    expect(cloud.remote).toBe(newerCopy);
  });

  test("deleting a session edits the cloud copy instead of replacing it with this device's workspace", async ({
    page,
  }) => {
    const runId = Date.now().toString(36);
    const email = `cloud-delete-${runId}@classloop.test`;
    const password = `cloud-delete-password-${runId}`;
    const localSession = minimalSession("session-delete-me", email, `Delete me ${runId}`);
    const otherDeviceSession = minimalSession("session-other-device", email, `Other device ${runId}`);
    await page.addInitScript(() => {
      (window as Window & { __CLASSLOOP_TEST_AUTO_CLOUD__?: boolean }).__CLASSLOOP_TEST_AUTO_CLOUD__ = true;
    });
    const cloud = await mockCloudBackend(page, email, {
      state: remoteWorkspace(email, {
        classes: [`Other device class ${runId}`],
        sessions: [localSession, otherDeviceSession],
      }),
      updatedAt: "2026-07-28T18:30:00.000+00:00",
    });
    await resetAndSeedLocalTeacher(page, {
      email,
      password,
      localClassName: `Local only class ${runId}`,
      localSessions: [localSession],
    });
    await openPlanOptions(page);
    await expect(page.getByText(`Connected as ${email}`)).toBeVisible({ timeout: 15_000 });

    await page.goto(`/#/report?session=${localSession.id}`);
    await expect(page.getByRole("heading", { name: localSession.title })).toBeVisible();
    const deleteConfirm = handleNextConfirm(page, "accept");
    await page.getByRole("button", { name: /^delete session$/i }).click();
    await expect(deleteConfirm).resolves.toMatch(/Delete "Delete me/);

    await expect.poll(() => cloud.cloudStateCalls.filter((call) => call.method === "PUT").length).toBe(1);
    const write = cloud.cloudStateCalls.find((call) => call.method === "PUT");
    expect(write).toMatchObject({ status: 200, expectedUpdatedAt: "2026-07-28T18:30:00.000+00:00" });
    expect((write?.body?.sessions as Array<{ id: string }>).map((session) => session.id)).toEqual([
      otherDeviceSession.id,
    ]);
    expect(write?.body?.classGroups).toEqual([
      expect.objectContaining({ name: `Other device class ${runId}` }),
    ]);
  });

  test("a Pro teacher's delete still edits the cloud copy while the plan has not loaded", async ({ page }) => {
    const runId = Date.now().toString(36);
    const email = `cloud-delete-unknown-plan-${runId}@classloop.test`;
    const password = `cloud-delete-unknown-plan-password-${runId}`;
    const localSession = minimalSession("session-delete-unknown-plan", email, `Delete unknown plan ${runId}`);
    await page.addInitScript(() => {
      (window as Window & { __CLASSLOOP_TEST_AUTO_CLOUD__?: boolean }).__CLASSLOOP_TEST_AUTO_CLOUD__ = true;
    });
    const cloud = await mockCloudBackend(page, email, {
      state: remoteWorkspace(email, { sessions: [localSession] }),
      updatedAt: "2026-07-28T18:30:00.000+00:00",
    });
    // The profile never loads, so the app's cached plan stays at the Free default; the server still accepts the write.
    await page.route("**/api/profile", (route) => fulfillJson(route, { error: "Profile unavailable." }, 503));
    await resetAndSeedLocalTeacher(page, { email, password, localSessions: [localSession] });
    await openPlanOptions(page);
    await expect(page.getByText(`Connected as ${email}`)).toBeVisible({ timeout: 15_000 });

    await page.goto(`/#/report?session=${localSession.id}`);
    await expect(page.getByRole("heading", { name: localSession.title })).toBeVisible();
    const deleteConfirm = handleNextConfirm(page, "accept");
    await page.getByRole("button", { name: /^delete session$/i }).click();
    await expect(deleteConfirm).resolves.toMatch(/Delete "Delete unknown plan/);

    await expect.poll(() => cloud.cloudStateCalls.filter((call) => call.method === "PUT").length).toBe(1);
    const write = cloud.cloudStateCalls.find((call) => call.method === "PUT");
    expect(write).toMatchObject({ status: 200 });
    expect(write?.body?.sessions).toEqual([]);
    await expect(page.getByText(/cloud copy still holds this data/i)).toHaveCount(0);
  });

  test("a tab another tab saved over cannot upload its older workspace", async ({ page }) => {
    const runId = Date.now().toString(36);
    const email = `cloud-stale-tab-${runId}@classloop.test`;
    const password = `cloud-stale-tab-password-${runId}`;
    await page.addInitScript(() => {
      (window as Window & { __CLASSLOOP_TEST_AUTO_CLOUD__?: boolean }).__CLASSLOOP_TEST_AUTO_CLOUD__ = true;
    });
    const cloud = await mockCloudBackend(page, email, null);
    await resetAndSeedLocalTeacher(page, { email, password, localClassName: `Stale tab class ${runId}` });
    await openPlanOptions(page);
    await expect(page.getByText(`Connected as ${email}`)).toBeVisible({ timeout: 15_000 });

    // What the browser sends this tab when another tab saves the workspace.
    await page.evaluate(() => window.dispatchEvent(new StorageEvent("storage", { key: "classloop:secure:sessions:v3" })));
    const controls = await openCloudControls(page);
    await controls.getByRole("button", { name: /Upload this device/i }).click();
    await expect(page.locator("p.settings-message").filter({ hasText: /This tab stopped saving/ })).toBeVisible();
    await page.waitForTimeout(500);
    expect(cloud.cloudStateCalls.filter((call) => call.method === "PUT")).toEqual([]);
    expect(cloud.remote).toBeNull();
  });

  test("cloud sign-in and requests work on browsers without AbortSignal.timeout", async ({ page }) => {
    const runId = Date.now().toString(36);
    const email = `cloud-old-safari-${runId}@classloop.test`;
    const password = `cloud-old-safari-password-${runId}`;
    const cloudClassName = `Old Safari cloud class ${runId}`;
    await page.addInitScript(() => {
      // Safari before 16 (iOS 15) has no AbortSignal.timeout.
      delete (AbortSignal as { timeout?: unknown }).timeout;
      (window as Window & { __CLASSLOOP_TEST_AUTO_CLOUD__?: boolean }).__CLASSLOOP_TEST_AUTO_CLOUD__ = true;
    });
    await mockCloudBackend(page, email, {
      state: remoteWorkspace(email, { classes: [cloudClassName] }),
      updatedAt: "2026-07-28T18:30:00.000Z",
    });
    await resetAndSeedLocalTeacher(page, { email, password });
    await openPlanOptions(page);
    await expect(page.getByText(`Connected as ${email}`)).toBeVisible({ timeout: 15_000 });

    const controls = await openCloudControls(page);
    await controls.getByRole("button", { name: /Download cloud copy/i }).click();
    await expect(page.getByText("Downloaded this account's cloud workspace to this device.")).toBeVisible();
    await page.getByRole("button", { name: /^classes$/i }).click();
    await expect(page.getByText(cloudClassName, { exact: true })).toBeVisible();
  });

  test("deleting a session removes its uploaded file once the cloud copy no longer links it", async ({ page }) => {
    const runId = Date.now().toString(36);
    const email = `cloud-upload-delete-${runId}@classloop.test`;
    const password = `cloud-upload-delete-password-${runId}`;
    const handle = "RaceHandle1234567890";
    const localSession = {
      ...minimalSession("session-with-upload", email, `Upload delete ${runId}`),
      resources: [
        { id: "uploaded", title: "Worksheet", url: `https://cdn.filestackcontent.com/${handle}`, type: "worksheet", relatedTopic: "Upload" },
      ],
    };
    await page.addInitScript(() => {
      (window as Window & { __CLASSLOOP_TEST_AUTO_CLOUD__?: boolean }).__CLASSLOOP_TEST_AUTO_CLOUD__ = true;
    });
    const cloud = await mockCloudBackend(page, email, {
      state: remoteWorkspace(email, { sessions: [localSession] }),
      updatedAt: "2026-07-28T18:30:00.000+00:00",
    });
    const removeBodies: unknown[] = [];
    await page.route("**/api/file-uploads/remove", async (route) => {
      removeBodies.push(route.request().postDataJSON());
      await fulfillJson(route, { removed: true });
    });
    await resetAndSeedLocalTeacher(page, { email, password, localSessions: [localSession] });
    await openPlanOptions(page);
    await expect(page.getByText(`Connected as ${email}`)).toBeVisible({ timeout: 15_000 });

    await page.goto(`/#/report?session=${localSession.id}`);
    await expect(page.getByRole("heading", { name: localSession.title })).toBeVisible();
    const deleteConfirm = handleNextConfirm(page, "accept");
    await page.getByRole("button", { name: /^delete session$/i }).click();
    await expect(deleteConfirm).resolves.toMatch(/Delete "Upload delete/);

    // The cleanup read can be answered before the delete's cloud patch lands; the file still goes once it has.
    await expect.poll(() => cloud.cloudStateCalls.filter((call) => call.method === "PUT").length).toBe(1);
    await expect.poll(() => removeBodies).toEqual([{ handle }]);
    await page.waitForTimeout(500);
    expect(removeBodies).toEqual([{ handle }]);
  });

  test("enforcing retention also removes expired sessions that exist only in the cloud copy", async ({ page }) => {
    const runId = Date.now().toString(36);
    const email = `cloud-retention-${runId}@classloop.test`;
    const password = `cloud-retention-password-${runId}`;
    const localExpired = minimalSession("session-local-expired", email, `Local expired ${runId}`);
    const cloudOnlyExpired = minimalSession("session-cloud-only-expired", email, `Cloud only expired ${runId}`);
    const recent = { ...minimalSession("session-recent", email, `Recent ${runId}`), date: new Date().toISOString().slice(0, 10) };
    await page.addInitScript(() => {
      (window as Window & { __CLASSLOOP_TEST_AUTO_CLOUD__?: boolean }).__CLASSLOOP_TEST_AUTO_CLOUD__ = true;
    });
    const cloud = await mockCloudBackend(page, email, {
      state: remoteWorkspace(email, { sessions: [localExpired, cloudOnlyExpired, recent] }),
      updatedAt: "2026-07-28T18:30:00.000+00:00",
    });
    await resetAndSeedLocalTeacher(page, { email, password, localSessions: [localExpired] });
    await openPlanOptions(page);
    await expect(page.getByText(`Connected as ${email}`)).toBeVisible({ timeout: 15_000 });

    await page.getByRole("button", { name: /^privacy$/i }).click();
    await page.getByLabel(/keep class session data/i).fill("30");
    const retentionConfirm = handleNextConfirm(page, "accept");
    await page.getByRole("button", { name: /enforce retention/i }).click();
    await expect(retentionConfirm).resolves.toMatch(/Delete 1 session/);

    await expect.poll(() => cloud.cloudStateCalls.filter((call) => call.method === "PUT").length).toBe(1);
    const write = cloud.cloudStateCalls.find((call) => call.method === "PUT");
    expect(write).toMatchObject({ status: 200 });
    expect((write?.body?.sessions as Array<{ id: string }>).map((session) => session.id)).toEqual([recent.id]);
  });

  test("Free accounts can download their cloud copy, but uploads and delete-sync are Pro-only", async ({ page }) => {
    const runId = Date.now().toString(36);
    const email = `cloud-free-${runId}@classloop.test`;
    const password = `cloud-free-password-${runId}`;
    const localSession = minimalSession("session-free-delete", email, `Free delete ${runId}`);
    const cloudClassName = `Free cloud class ${runId}`;
    await page.addInitScript(() => {
      (window as Window & { __CLASSLOOP_TEST_AUTO_CLOUD__?: boolean }).__CLASSLOOP_TEST_AUTO_CLOUD__ = true;
    });
    const cloud = await mockCloudBackend(
      page,
      email,
      { state: remoteWorkspace(email, { classes: [cloudClassName], sessions: [localSession] }), updatedAt: "2026-07-28T18:30:00.000Z" },
      { plan: "free" },
    );
    await resetAndSeedLocalTeacher(page, {
      email,
      password,
      localClassName: `Free local class ${runId}`,
      localSessions: [localSession],
    });
    await openPlanOptions(page);
    await expect(page.getByText(`Connected as ${email}`)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/Cloud sync is a Pro feature/i)).toBeVisible();
    await expect(page.getByRole("button", { name: /^upgrade to pro$/i })).toBeVisible();
    let controls = await openCloudControls(page);
    await expect(controls.getByRole("button", { name: /Upload this device/i })).toBeDisabled();

    // The server refuses a Free account's cloud edit, and the teacher must hear that the cloud copy still has it.
    await page.goto(`/#/report?session=${localSession.id}`);
    await expect(page.getByRole("heading", { name: localSession.title })).toBeVisible();
    const deleteConfirm = handleNextConfirm(page, "accept");
    await page.getByRole("button", { name: /^delete session$/i }).click();
    await expect(deleteConfirm).resolves.toMatch(/Delete "Free delete/);
    const deleteNotice = page.locator(".workspace-recovery-notice").filter({ hasText: "Session deleted on this device" });
    await expect(deleteNotice).toContainText(/cloud copy still holds this data because cloud sync is a Pro feature/i);
    await expect(deleteNotice).toContainText(/Delete cloud copy in Plan options/);
    await expect(deleteNotice).not.toContainText(/support/i);
    await expect(page.getByText(/could not update the cloud copy/i)).toHaveCount(0);
    expect(cloud.cloudStateCalls.filter((call) => call.method === "GET")).toHaveLength(1);

    // A downgraded or Free account can still pull its existing cloud copy.
    await openPlanOptions(page);
    controls = await openCloudControls(page);
    const downloadConfirm = handleNextConfirm(page, "accept");
    await controls.getByRole("button", { name: /Download cloud copy/i }).click();
    await expect(downloadConfirm).resolves.toMatch(/Replace this account's local workspace/i);
    await expect(page.getByText("Downloaded this account's cloud workspace to this device.")).toBeVisible();
    await page.getByRole("button", { name: /^classes$/i }).click();
    await expect(page.getByText(cloudClassName, { exact: true })).toBeVisible();

    // A signed-in Free teacher must hear that cloud deletion needs Pro, not that they should sign in again.
    await page.getByRole("button", { name: /^privacy$/i }).click();
    const clearConfirm = handleNextConfirm(page, "accept");
    await page.getByRole("button", { name: /delete all class data/i }).click();
    await expect(clearConfirm).resolves.toMatch(/Delete this teacher workspace's sessions/);
    const clearStatus = page.getByRole("status").filter({ hasText: /were deleted on this device/i });
    await expect(clearStatus).toContainText(/cloud copy was not changed because cloud sync is a Pro feature/i);
    await expect(clearStatus).not.toContainText(/sign in/i);
    // Each cloud edit is tried once and refused; the cloud copy is never changed.
    const writes = cloud.cloudStateCalls.filter((call) => call.method === "PUT");
    expect(writes.map((call) => call.status)).toEqual([403, 403]);
    expect(cloud.remote?.updatedAt).toBe("2026-07-28T18:30:00.000Z");
    // One read each for the delete, the download and the class-data deletion.
    expect(cloud.cloudStateCalls.filter((call) => call.method === "GET")).toHaveLength(3);
  });

  test("Free accounts can delete their cloud copy after confirming", async ({ page }) => {
    const runId = Date.now().toString(36);
    const email = `cloud-free-erase-${runId}@classloop.test`;
    const password = `cloud-free-erase-password-${runId}`;
    const localClassName = `Free erase local class ${runId}`;
    await page.addInitScript(() => {
      (window as Window & { __CLASSLOOP_TEST_AUTO_CLOUD__?: boolean }).__CLASSLOOP_TEST_AUTO_CLOUD__ = true;
    });
    const cloud = await mockCloudBackend(
      page,
      email,
      { state: remoteWorkspace(email, { classes: [`Free erase cloud class ${runId}`] }), updatedAt: "2026-07-28T18:30:00.000Z" },
      { plan: "free" },
    );
    await resetAndSeedLocalTeacher(page, { email, password, localClassName });
    await openPlanOptions(page);
    await expect(page.getByText(`Connected as ${email}`)).toBeVisible({ timeout: 15_000 });
    const controls = await openCloudControls(page);
    const deleteButton = controls.getByRole("button", { name: /Delete cloud copy/i });

    const cancelConfirm = handleNextConfirm(page, "dismiss");
    await deleteButton.click();
    await expect(cancelConfirm).resolves.toMatch(/cannot be undone/i);
    expect(cloud.cloudStateCalls.filter((call) => call.method === "DELETE")).toEqual([]);

    const deleteConfirm = handleNextConfirm(page, "accept");
    await deleteButton.click();
    await expect(deleteConfirm).resolves.toMatch(/Delete the ClassLoop cloud copy for this account\?.*This device's workspace is kept/);
    await expect(page.getByText("Deleted this account's ClassLoop cloud copy. This device's workspace was not changed.")).toBeVisible();
    expect(cloud.cloudStateCalls.filter((call) => call.method === "DELETE")).toHaveLength(1);
    expect(cloud.cloudStateCalls.filter((call) => call.method === "PUT")).toEqual([]);
    expect(cloud.remote).toBeNull();
    await page.getByRole("button", { name: /^classes$/i }).click();
    await expect(page.getByText(localClassName, { exact: true })).toBeVisible();
  });

  test("disconnected users can only start cloud login from the main sign-in page", async ({ page }) => {
    const runId = Date.now().toString(36);
    const email = `cloud-owner-${runId}@classloop.test`;
    const differentEmail = `different-cloud-${runId}@classloop.test`;
    const password = `cloud-owner-password-${runId}`;
    const cloud = await mockCloudBackend(page, differentEmail, {
      state: remoteWorkspace(differentEmail, { classes: [`Unused cloud class ${runId}`] }),
      updatedAt: "2026-07-28T18:30:00.000Z",
    });

    await resetAndSeedLocalTeacher(page, {
      email,
      password,
      localClassName: `Local owner class ${runId}`,
    });
    await openPlanOptions(page);
    await expect(page.getByLabel("Cloud email", { exact: true })).toHaveCount(0);
    await expect(page.getByLabel("Cloud password", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^sign in$/i })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^create account$/i })).toHaveCount(0);
    await expect(page.getByText(/main ClassLoop sign-in page/i)).toBeVisible();
    expect(cloud.tokenRequests).toBe(0);
    expect(cloud.cloudStateCalls).toEqual([]);
    await expect(supabaseSessionStorageKeys(page)).resolves.toEqual({ local: [], session: [] });

    const controls = await openCloudControls(page);
    await expect(controls.getByRole("button", { name: /Upload this device/i })).toBeDisabled();
    await expect(controls.getByRole("button", { name: /Download cloud copy/i })).toBeDisabled();
    await expect(controls.getByRole("button", { name: /Disconnect cloud sync/i })).toBeDisabled();
    await expect(controls.getByRole("button", { name: /Delete cloud copy/i })).toBeDisabled();
    expect(cloud.cloudStateCalls).toEqual([]);
  });
});
