import { expect, test, type Page, type Route } from "@playwright/test";

const teacherEmail = "filestack-teacher@classloop.test";
const teacherPassword = "filestack-teacher-password";
const accessToken = "filestack-playwright-access-token";

async function fulfillJson(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

// cloudResourceUrls: resource links the teacher's cloud copy still holds; omitted means there is no cloud copy.
async function signInTeacher(page: Page, cloudResourceUrls?: string[]) {
  const timestamp = new Date().toISOString();
  const fakeUser = {
    id: "00000000-0000-4000-8000-000000000678",
    aud: "authenticated",
    role: "authenticated",
    email: teacherEmail,
    email_confirmed_at: timestamp,
    confirmed_at: timestamp,
    last_sign_in_at: timestamp,
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: { role: "teacher", name: "Filestack Teacher", source: "playwright" },
    identities: [],
    created_at: timestamp,
    updated_at: timestamp,
  };
  const session = {
    access_token: accessToken,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    refresh_token: "filestack-playwright-refresh-token",
    user: fakeUser,
  };

  await page.route("**/auth/v1/token**", async (route) => fulfillJson(route, session));
  await page.route("**/auth/v1/user**", async (route) => fulfillJson(route, fakeUser));
  await page.route("**/api/profile", async (route) =>
    fulfillJson(route, {
      email: teacherEmail,
      role: "teacher",
      billingProfile: { tier: "free", status: "not_configured" },
      noTrainingOnStudentData: true,
    }),
  );
  await page.route("**/api/cloud-state**", async (route) => {
    if (route.request().method() !== "GET") return fulfillJson(route, { error: "pro_required" }, 403);
    const state = cloudResourceUrls && {
      sessions: [{ id: "cloud-session", ownerEmail: teacherEmail, resources: cloudResourceUrls.map((url, index) => ({ id: `r${index}`, url })) }],
      draft: null,
    };
    await fulfillJson(route, { state: state ?? null, updatedAt: state ? "2026-08-08T12:00:00.000Z" : null });
  });

  await page.goto("/");
  await page.evaluate(
    async ({ email, password, session }) => {
      localStorage.clear();
      sessionStorage.clear();
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(password));
      const passwordHash = Array.from(new Uint8Array(digest))
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
      localStorage.setItem(
        "classloop:accounts:v1",
        JSON.stringify([
          {
            id: "filestack-teacher-account",
            role: "teacher",
            email,
            name: "Filestack Teacher",
            passwordHash,
            createdAt: new Date().toISOString(),
            theme: "classroom",
          },
        ]),
      );
      localStorage.setItem("sb-classloop-playwright-auth-token", JSON.stringify(session));
    },
    { email: teacherEmail, password: teacherPassword, session },
  );
  await page.reload();
  await page.goto("/#/dashboard");
  await page.waitForSelector(".auth-entry-actions, .auth-mode-link", { timeout: 15_000 });
  const logInButton = page.locator(".auth-entry-actions").getByRole("button", { name: /^log in$/i });
  if (await logInButton.isVisible().catch(() => false)) await logInButton.click();
  else await page.locator(".auth-mode-link").click();
  await page.getByRole("tab", { name: /^class$/i }).click();
  await page.getByRole("tab", { name: /^teacher$/i }).click();
  await page.getByPlaceholder("name@example.com").fill(teacherEmail);
  await page.getByPlaceholder("Enter password").fill(teacherPassword);
  await page.locator("form.login-form button[type='submit']").click();
  const walkthrough = page.getByRole("dialog", { name: /classloop guided walkthrough/i });
  await walkthrough.waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
  if (await walkthrough.isVisible().catch(() => false)) {
    await walkthrough.getByRole("button", { name: /skip/i }).click({ force: true });
  }
}

test("teacher explicitly uploads an already-shareable resource through signed Filestack endpoints", async ({ page }) => {
  let sessionAuthorization = "";
  let finalizeAuthorization = "";
  let filestackUploadUrl = "";
  // Finalize (upload + malware scan) is held open so the teacher can edit the draft meanwhile.
  let markFinalizeStarted!: () => void;
  const finalizeStarted = new Promise<void>((resolve) => {
    markFinalizeStarted = resolve;
  });
  let releaseFinalize!: () => void;
  const finalizeReleased = new Promise<void>((resolve) => {
    releaseFinalize = resolve;
  });
  const removeBodies: unknown[] = [];

  await page.route("**/api/file-uploads/remove", async (route) => {
    removeBodies.push(route.request().postDataJSON());
    await fulfillJson(route, { removed: true });
  });

  await page.route("**/api/file-uploads/session", async (route) => {
    sessionAuthorization = route.request().headers().authorization ?? "";
    await fulfillJson(route, {
      apiKey: "filestack-public-test-key",
      policy: "signed-upload-policy",
      signature: "signed-upload-signature",
      expiresAt: "2026-08-06T12:05:00.000Z",
      maxSizeBytes: 10_485_760,
      allowedExtensions: [".pdf", ".txt", ".md"],
      allowedMimeTypes: ["application/pdf", "text/plain", "text/markdown"],
      filenamePrefix: "cl-test-prefix-",
      uploadReceipt: "signed-upload-receipt",
    });
  });
  await page.route("https://www.filestackapi.com/api/store/S3?**", async (route) => {
    filestackUploadUrl = route.request().url();
    await fulfillJson(route, {
      handle: "AbCdEfGhIjKlMnOpQrSt",
      filename: "cl-test-prefix-cell-worksheet.pdf",
      mimetype: "application/pdf",
      size: 2048,
      url: "https://cdn.filestackcontent.com/AbCdEfGhIjKlMnOpQrSt",
    });
  });
  await page.route("**/api/file-uploads/finalize", async (route) => {
    finalizeAuthorization = route.request().headers().authorization ?? "";
    // "Worksheet (1).pdf" is sanitized to the server's safe-name rule instead of failing finalize after upload.
    expect(route.request().postDataJSON()).toEqual({
      handle: "AbCdEfGhIjKlMnOpQrSt",
      uploadReceipt: "signed-upload-receipt",
      originalFilename: "Worksheet -1-.pdf",
    });
    markFinalizeStarted();
    await finalizeReleased;
    await fulfillJson(route, {
      title: "Worksheet 1",
      url: "https://cdn.filestackcontent.com/AbCdEfGhIjKlMnOpQrSt?policy=read-policy&signature=read-signature",
      type: "worksheet",
      relatedTopic: "Teacher-uploaded resource",
      expiresAt: "2031-08-05T12:00:00.000Z",
      scan: {
        verdict: "clean",
        threats: [],
        engine: "ClamAV",
        engineVersion: "ClamAV 1.5.3/27800/Fri Aug 8 12:00:00 2026",
        signatureUpdatedAt: "2026-08-08T12:00:00.000Z",
        scannedAt: "2026-08-08T12:00:02.000Z",
      },
    });
  });

  // The cloud copy links a different file, so it does not keep this one.
  await signInTeacher(page, ["https://cdn.filestackcontent.com/OtherHandle1234567890?policy=p&signature=s"]);
  await page.getByRole("button", { name: /new session/i }).first().click();
  await page.getByRole("button", { name: /use geometry sample/i }).click();
  await page.getByRole("button", { name: /generate draft/i }).click();
  await expect(page.getByText(/edit the draft before publishing/i)).toBeVisible({ timeout: 10_000 });
  await page.getByRole("tab", { name: /follow-up/i }).click();

  await expect(page.getByText(/never upload transcripts, rosters, private notes, or student work/i)).toBeVisible();
  const uploadButton = page.getByRole("button", { name: /upload shareable resource/i });
  await expect(uploadButton).toBeDisabled();
  await page.getByLabel(/file is already intended for students/i).check();
  await expect(uploadButton).toBeEnabled();
  await page.getByLabel(/choose shareable resource file/i).setInputFiles({
    name: "Worksheet (1).pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.7\nClass worksheet"),
  });

  await finalizeStarted;
  const actionDescription = page.locator(".editable-item textarea").first();
  await actionDescription.fill("Edited while the upload was scanned");
  releaseFinalize();

  await expect(page.locator('input[value="Worksheet 1"]')).toBeVisible();
  // The finished upload appends to the current draft instead of restoring the copy from file pick.
  await expect(actionDescription).toHaveValue("Edited while the upload was scanned");
  await expect(page.locator(".filestack-resource-upload .settings-message")).toContainText(
    /no malware was detected by clamav/i,
  );
  expect(sessionAuthorization).toBe(`Bearer ${accessToken}`);
  expect(finalizeAuthorization).toBe(`Bearer ${accessToken}`);
  const uploadUrl = new URL(filestackUploadUrl);
  expect(uploadUrl.searchParams.get("key")).toBe("filestack-public-test-key");
  expect(uploadUrl.searchParams.get("policy")).toBe("signed-upload-policy");
  expect(uploadUrl.searchParams.get("signature")).toBe("signed-upload-signature");
  expect(uploadUrl.searchParams.get("filename")).toBe("cl-test-prefix-Worksheet -1-.pdf");
  expect(uploadUrl.searchParams.get("mimetype")).toBe("application/pdf");
  expect(removeBodies).toEqual([]);

  // Removing the only reference to the uploaded file deletes it from Filestack in the background.
  await page.getByRole("button", { name: /preview and publish/i }).click();

  // Editing the uploaded resource's URL, even replacing it outright, keeps the file: the resource row still exists.
  const urlInput = page.getByLabel("Resource URL for Worksheet 1");
  const uploadedUrl = await urlInput.inputValue();
  expect(uploadedUrl).toContain("/AbCdEfGhIjKlMnOpQrSt?policy=");
  await urlInput.fill(`${uploadedUrl}x`);
  await expect(urlInput).toHaveValue(`${uploadedUrl}x`);
  await urlInput.fill(uploadedUrl);
  await urlInput.fill("https://example.com/other-worksheet.pdf");
  await urlInput.fill(uploadedUrl);
  await expect(urlInput).toHaveValue(uploadedUrl);
  await page.waitForTimeout(300);
  expect(removeBodies).toEqual([]);

  await page.getByRole("button", { name: /^remove worksheet 1$/i }).click();
  await expect.poll(() => removeBodies).toEqual([{ handle: "AbCdEfGhIjKlMnOpQrSt" }]);
});

test("an uploaded file is not deleted when the save that dropped its last reference fails", async ({ page }) => {
  // Counts secure workspace writes and can make them fail like a full browser storage.
  await page.addInitScript(() => {
    const state = window as unknown as { secureWrites: number; failSecureWrites: boolean };
    state.secureWrites = 0;
    state.failSecureWrites = false;
    const originalSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function setItem(key: string, value: string) {
      if (String(key).startsWith("classloop:secure:")) {
        if (state.failSecureWrites) throw new DOMException("Synthetic ClassLoop quota failure", "QuotaExceededError");
        state.secureWrites += 1;
      }
      return originalSetItem.call(this, key, value);
    };
  });
  const removeBodies: unknown[] = [];
  let releaseFinalize!: () => void;
  const finalizeReleased = new Promise<void>((resolve) => {
    releaseFinalize = resolve;
  });
  let markFinalizeStarted!: () => void;
  const finalizeStarted = new Promise<void>((resolve) => {
    markFinalizeStarted = resolve;
  });
  await page.route("**/api/file-uploads/remove", async (route) => {
    removeBodies.push(route.request().postDataJSON());
    await fulfillJson(route, { removed: true });
  });
  await page.route("**/api/file-uploads/session", async (route) =>
    fulfillJson(route, {
      apiKey: "filestack-public-test-key",
      policy: "signed-upload-policy",
      signature: "signed-upload-signature",
      expiresAt: "2026-08-06T12:05:00.000Z",
      maxSizeBytes: 10_485_760,
      allowedExtensions: [".pdf"],
      allowedMimeTypes: ["application/pdf"],
      filenamePrefix: "cl-test-prefix-",
      uploadReceipt: "signed-upload-receipt",
    }),
  );
  await page.route("https://www.filestackapi.com/api/store/S3?**", async (route) =>
    fulfillJson(route, {
      handle: "SaveFailHandle123456",
      filename: "cl-test-prefix-worksheet.pdf",
      mimetype: "application/pdf",
      size: 2048,
      url: "https://cdn.filestackcontent.com/SaveFailHandle123456",
    }),
  );
  await page.route("**/api/file-uploads/finalize", async (route) => {
    markFinalizeStarted();
    await finalizeReleased;
    await fulfillJson(route, {
      title: "Worksheet 1",
      url: "https://cdn.filestackcontent.com/SaveFailHandle123456?policy=read-policy&signature=read-signature",
      type: "worksheet",
      relatedTopic: "Teacher-uploaded resource",
      expiresAt: "2031-08-05T12:00:00.000Z",
      scan: {
        verdict: "clean",
        threats: [],
        engine: "ClamAV",
        engineVersion: "ClamAV 1.5.3/27800/Fri Aug 8 12:00:00 2026",
        signatureUpdatedAt: "2026-08-08T12:00:00.000Z",
        scannedAt: "2026-08-08T12:00:02.000Z",
      },
    });
  });

  await signInTeacher(page);
  await page.getByRole("button", { name: /new session/i }).first().click();
  await page.getByRole("button", { name: /use geometry sample/i }).click();
  await page.getByRole("button", { name: /generate draft/i }).click();
  await expect(page.getByText(/edit the draft before publishing/i)).toBeVisible({ timeout: 10_000 });
  await page.getByRole("tab", { name: /follow-up/i }).click();
  await page.getByLabel(/file is already intended for students/i).check();
  await page.getByLabel(/choose shareable resource file/i).setInputFiles({
    name: "Worksheet.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.7\nClass worksheet"),
  });
  await finalizeStarted;
  const writesBeforeUpload = await page.evaluate(() => (window as unknown as { secureWrites: number }).secureWrites);
  releaseFinalize();
  await expect(page.locator('input[value="Worksheet 1"]')).toBeVisible();
  // The draft holding the uploaded resource is saved before storage starts failing.
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { secureWrites: number }).secureWrites))
    .toBeGreaterThan(writesBeforeUpload);

  await page.getByRole("button", { name: /preview and publish/i }).click();
  await page.evaluate(() => {
    (window as unknown as { failSecureWrites: boolean }).failSecureWrites = true;
  });
  await page.getByRole("button", { name: /^remove worksheet 1$/i }).click();
  await expect(page.getByRole("alert").filter({ hasText: /browser storage is full/i })).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(300);
  // The saved draft still links the file, so it must survive the failed save.
  expect(removeBodies).toEqual([]);

  // Once a later save succeeds without the resource, the file is cleaned up.
  await page.evaluate(() => {
    (window as unknown as { failSecureWrites: boolean }).failSecureWrites = false;
  });
  const otherUrl = page.getByLabel(/^Resource URL for /).first();
  await otherUrl.fill(`${await otherUrl.inputValue()}#saved`);
  await expect.poll(() => removeBodies).toEqual([{ handle: "SaveFailHandle123456" }]);
});

test("an uploaded file is kept while the teacher's cloud copy still links it", async ({ page }) => {
  const handle = "CloudKeptHandle12345";
  const removeBodies: unknown[] = [];
  await page.route("**/api/file-uploads/remove", async (route) => {
    removeBodies.push(route.request().postDataJSON());
    await fulfillJson(route, { removed: true });
  });
  await page.route("**/api/file-uploads/session", async (route) =>
    fulfillJson(route, {
      apiKey: "filestack-public-test-key",
      policy: "signed-upload-policy",
      signature: "signed-upload-signature",
      expiresAt: "2026-08-06T12:05:00.000Z",
      maxSizeBytes: 10_485_760,
      allowedExtensions: [".pdf"],
      allowedMimeTypes: ["application/pdf"],
      filenamePrefix: "cl-test-prefix-",
      uploadReceipt: "signed-upload-receipt",
    }),
  );
  await page.route("https://www.filestackapi.com/api/store/S3?**", async (route) =>
    fulfillJson(route, { handle, url: `https://cdn.filestackcontent.com/${handle}` }),
  );
  await page.route("**/api/file-uploads/finalize", async (route) =>
    fulfillJson(route, {
      title: "Worksheet 1",
      url: `https://cdn.filestackcontent.com/${handle}?policy=read-policy&signature=read-signature`,
      type: "worksheet",
      relatedTopic: "Teacher-uploaded resource",
      expiresAt: "2031-08-05T12:00:00.000Z",
      scan: {
        verdict: "clean",
        threats: [],
        engine: "ClamAV",
        engineVersion: "ClamAV 1.5.3/27800/Fri Aug 8 12:00:00 2026",
        signatureUpdatedAt: "2026-08-08T12:00:00.000Z",
        scannedAt: "2026-08-08T12:00:02.000Z",
      },
    }),
  );

  // A Free account's cloud copy keeps the session that links the file after it is removed on this device.
  await signInTeacher(page, [`https://cdn.filestackcontent.com/${handle}?policy=old-policy&signature=old-signature`]);
  await page.getByRole("button", { name: /new session/i }).first().click();
  await page.getByRole("button", { name: /use geometry sample/i }).click();
  await page.getByRole("button", { name: /generate draft/i }).click();
  await expect(page.getByText(/edit the draft before publishing/i)).toBeVisible({ timeout: 10_000 });
  await page.getByRole("tab", { name: /follow-up/i }).click();
  await page.getByLabel(/file is already intended for students/i).check();
  await page.getByLabel(/choose shareable resource file/i).setInputFiles({
    name: "Worksheet.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.7\nClass worksheet"),
  });
  await expect(page.locator('input[value="Worksheet 1"]')).toBeVisible();
  await page.getByRole("button", { name: /preview and publish/i }).click();

  // Whichever comes first: the cloud read that should keep the file, or a removal that skipped it.
  const decided = Promise.race(
    ["/api/cloud-state", "/api/file-uploads/remove"].map((path) =>
      page.waitForRequest((request) => request.url().includes(path), { timeout: 10_000 }),
    ),
  ).catch(() => undefined);
  await page.getByRole("button", { name: /^remove worksheet 1$/i }).click();
  await decided;
  await page.waitForTimeout(500);
  expect(removeBodies).toEqual([]);
});
