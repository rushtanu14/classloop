import { cloudAuthStateFromSession } from "../src/cloudSync.js";
import {
  __setSupabaseClientForTests,
  buildStripePaymentLinkUrl,
  cloudRequest,
  createCloudAccount,
  ensureCloudAccount,
  getBackendStatus,
  getCloudAuthState,
  getCloudPasswordRecoveryRedirectUrl,
  getCloudPasswordRecoverySession,
  getCloudSession,
  getCloudWorkspaceState,
  isCloudConflictError,
  isSameCloudVersion,
  isStripeBillingPortalUrl,
  memoizeUntilRejected,
  patchCloudWorkspaceState,
  putCloudWorkspaceState,
  rememberSyncedCloudVersion,
  requestCloudPasswordReset,
  requestCloudEmailChange,
  resendCloudConfirmation,
  signIntoCloud,
  signOutCloud,
  syncedCloudVersion,
  updateCloudPassword,
} from "../src/cloud.js";
import { createGeneratedSession, isFollowUpOverdue, readTranscriptFileText } from "../src/data.js";
import { partitionSessionsAndDraftByRetention, partitionSessionsByRetention } from "../src/retention.js";
import { createStructuredTranscriptFromText } from "../src/transcript.js";
import {
  mergeOwnerCloudWorkspaceState,
  parseCloudWorkspaceResponse,
  reassignOwnerEmailInWorkspace,
  toOwnerCloudWorkspaceState,
} from "../src/cloudWorkspace.js";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

function assertEqual<T>(actual: T, expected: T, message: string) {
  if (actual !== expected) {
    throw new Error(`${message}. Expected ${String(expected)}, got ${String(actual)}.`);
  }
}

async function assertRejects(promise: Promise<unknown>, pattern: RegExp, message: string) {
  try {
    await promise;
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    assert(pattern.test(text), `${message}. Got: ${text}`);
    return;
  }
  throw new Error(`${message}. Expected rejection.`);
}

const nowMs = Date.now();
const futureExpiry = Math.floor((nowMs + 60 * 60_000) / 1000);
const pastExpiry = Math.floor((nowMs - 60_000) / 1000);

const signedIn = cloudAuthStateFromSession(
  {
    access_token: "token-live",
    expires_at: futureExpiry,
    user: { email: "teacher@classloop.test" },
  },
  nowMs,
);
assertEqual(signedIn.status, "signed_in", "valid Supabase session should be signed in");
assert(signedIn.status === "signed_in" && signedIn.email === "teacher@classloop.test", "signed-in state should preserve account email");

const expired = cloudAuthStateFromSession(
  {
    access_token: "token-expired",
    expires_at: pastExpiry,
    user: { email: "teacher@classloop.test" },
  },
  nowMs,
);
assertEqual(expired.status, "expired", "expired Supabase session should be detected before sync calls");

assertEqual(
  isStripeBillingPortalUrl("https://billing.stripe.com/p/session/cancel"),
  true,
  "Stripe billing portal URLs should be accepted",
);
assertEqual(
  isStripeBillingPortalUrl("https://billing.stripe.com.attacker.test/p/session/cancel"),
  false,
  "lookalike Stripe hostnames must be rejected",
);
assertEqual(
  isStripeBillingPortalUrl("http://billing.stripe.com/p/session/cancel"),
  false,
  "Stripe billing portal URLs must use HTTPS",
);

const retentionResult = partitionSessionsByRetention(
  [
    { id: "expired", date: "2025-01-01" },
    { id: "kept", date: "2026-07-20" },
    { id: "invalid", date: "not-a-date" },
  ],
  30,
  new Date("2026-07-27T12:00:00.000Z"),
);
assertEqual(retentionResult.expired.length, 1, "retention should identify sessions older than the configured window");
assertEqual(retentionResult.expired[0].id, "expired", "retention should identify the correct expired session");
assertEqual(retentionResult.retained.length, 2, "recent and invalid-date sessions should be retained safely");

const retentionWithDraft = partitionSessionsAndDraftByRetention(
  [{ id: "published", date: "2026-07-20" }],
  { id: "expired-draft", date: "2025-01-01" },
  30,
  new Date("2026-07-27T12:00:00.000Z"),
);
assertEqual(retentionWithDraft.expired.length, 1, "retention should include an expired active draft");
assertEqual(retentionWithDraft.expired[0].id, "expired-draft", "retention should identify the expired draft");

const localWorkspace = {
  accounts: [{ passwordHash: "must-never-sync" }],
  billingProfile: { tier: "pro", customerId: "cus_server_owned" },
  sessions: [
    { id: "teacher-a-session", ownerEmail: "Teacher-A@ClassLoop.test" },
    { id: "teacher-b-session", ownerEmail: "teacher-b@classloop.test" },
    { id: "unowned-session" },
  ],
  personalMeetings: [
    { id: "teacher-a-meeting", ownerEmail: "teacher-a@classloop.test" },
    { id: "teacher-b-meeting", ownerEmail: "teacher-b@classloop.test" },
  ],
  draft: { id: "teacher-a-draft", ownerEmail: "teacher-a@classloop.test" } as {
    id: string;
    ownerEmail: string;
  } | null,
  demoLoaded: false,
  classGroups: [
    { id: "teacher-a-class", ownerEmail: "teacher-a@classloop.test" },
    { id: "teacher-b-class", ownerEmail: "teacher-b@classloop.test" },
  ],
  rosterTemplates: [
    { id: "teacher-a-roster", ownerEmail: "teacher-a@classloop.test" },
    { id: "teacher-b-roster", ownerEmail: "teacher-b@classloop.test" },
  ],
  privacySettings: { retentionDays: 365 },
  auditLog: [
    { id: "teacher-a-audit", actorEmail: "teacher-a@classloop.test" },
    { id: "teacher-b-audit", actorEmail: "teacher-b@classloop.test" },
  ],
};
const cloudWorkspace = toOwnerCloudWorkspaceState(localWorkspace, "teacher-a@classloop.test");
assertEqual("accounts" in cloudWorkspace, false, "cloud workspace DTO must remove local accounts");
assertEqual("billingProfile" in cloudWorkspace, false, "cloud workspace DTO must remove billing entitlements");
assertEqual(cloudWorkspace.sessions.length, 1, "cloud upload must include only the authenticated owner's sessions");
assertEqual(cloudWorkspace.sessions[0].id, "teacher-a-session", "cloud upload should preserve the current owner's session");
assertEqual(cloudWorkspace.personalMeetings.length, 1, "cloud upload must not include another owner's personal meetings");
assertEqual(cloudWorkspace.classGroups.length, 1, "cloud upload must not include another owner's classes");
assertEqual(cloudWorkspace.rosterTemplates.length, 1, "cloud upload must not include another owner's rosters");
assertEqual(cloudWorkspace.auditLog.length, 1, "cloud upload must not include another owner's audit history");

const reassignedWorkspace = reassignOwnerEmailInWorkspace(
  localWorkspace,
  "teacher-a@classloop.test",
  "teacher-a-new@classloop.test",
);
assertEqual(
  reassignedWorkspace.sessions.find((session) => session.id === "teacher-a-session")?.ownerEmail,
  "teacher-a-new@classloop.test",
  "local email changes must migrate owned sessions to the new address",
);
assertEqual(
  reassignedWorkspace.personalMeetings.find((meeting) => meeting.id === "teacher-a-meeting")?.ownerEmail,
  "teacher-a-new@classloop.test",
  "local email changes must migrate personal meetings",
);
assertEqual(
  reassignedWorkspace.draft?.ownerEmail,
  "teacher-a-new@classloop.test",
  "local email changes must migrate the active draft",
);
assertEqual(
  reassignedWorkspace.auditLog.find((entry) => entry.id === "teacher-a-audit")?.actorEmail,
  "teacher-a-new@classloop.test",
  "local email changes must migrate owned audit history",
);
assertEqual(
  reassignedWorkspace.sessions.find((session) => session.id === "teacher-b-session")?.ownerEmail,
  "teacher-b@classloop.test",
  "local email changes must not alter another account's workspace",
);

const mergedWorkspace = mergeOwnerCloudWorkspaceState(
  localWorkspace,
  {
    ...cloudWorkspace,
    sessions: [{ id: "teacher-a-cloud-session", ownerEmail: "teacher-a@classloop.test" }],
    personalMeetings: [{ id: "teacher-a-cloud-meeting", ownerEmail: "teacher-a@classloop.test" }],
    draft: null,
  },
  "teacher-a@classloop.test",
);
assertEqual(
  mergedWorkspace.sessions.some((session) => session.id === "teacher-b-session"),
  true,
  "cloud download must preserve another owner's sessions",
);
assertEqual(
  mergedWorkspace.sessions.some((session) => session.id === "teacher-a-session"),
  false,
  "cloud download should replace only the current owner's previous sessions",
);
assertEqual(
  mergedWorkspace.sessions.some((session) => session.id === "teacher-a-cloud-session"),
  true,
  "cloud download should merge the current owner's cloud sessions",
);
assertEqual(
  mergedWorkspace.personalMeetings.some((meeting) => meeting.id === "teacher-b-meeting"),
  true,
  "cloud download must preserve another owner's personal meetings",
);
assertEqual(mergedWorkspace.draft, null, "cloud download should clear only the current owner's missing cloud draft");

// The cloud row belongs to one auth user, so records saved before a confirmed email change must survive download.
const afterEmailChange = mergeOwnerCloudWorkspaceState(
  localWorkspace,
  {
    ...cloudWorkspace,
    sessions: [{ id: "saved-under-old-email", ownerEmail: "teacher-a-old@classloop.test" }],
    draft: { id: "old-email-draft", ownerEmail: "teacher-a-old@classloop.test" },
    auditLog: [{ id: "old-email-audit", actorEmail: "teacher-a-old@classloop.test" }],
  },
  "teacher-a@classloop.test",
);
assertEqual(
  afterEmailChange.sessions.find((session) => session.id === "saved-under-old-email")?.ownerEmail,
  "teacher-a@classloop.test",
  "cloud download must re-own sessions saved under the account's previous email instead of dropping them",
);
assertEqual(afterEmailChange.draft?.ownerEmail, "teacher-a@classloop.test", "cloud download must re-own the cloud draft");
assertEqual(
  afterEmailChange.auditLog.find((entry) => entry.id === "old-email-audit")?.actorEmail,
  "teacher-a@classloop.test",
  "cloud download must re-own audit history saved under the previous email",
);
assertEqual(
  afterEmailChange.sessions.some((session) => session.id === "teacher-b-session"),
  true,
  "re-owning cloud records must not touch another local account's records",
);

// Overdue follow-ups come from due dates too, not only from the teacher's manual "overdue" status.
assert(isFollowUpOverdue({ status: "todo", dueDate: "2026-11-20" }, "2026-11-30"), "a past-due todo follow-up is overdue");
assert(isFollowUpOverdue({ status: "in_progress", dueDate: "2026-11-29" }, "2026-11-30"), "a past-due in-progress follow-up is overdue");
assert(!isFollowUpOverdue({ status: "todo", dueDate: "2026-11-30" }, "2026-11-30"), "a follow-up due today is not overdue yet");
assert(!isFollowUpOverdue({ status: "complete", dueDate: "2026-11-01" }, "2026-11-30"), "finished follow-ups are never overdue");
assert(!isFollowUpOverdue({ status: "submitted", dueDate: "2026-11-01" }, "2026-11-30"), "submitted work waits on the teacher, not the student");
assert(!isFollowUpOverdue({ status: "todo", dueDate: "Friday" }, "2026-11-30"), "free-text due dates are not compared");
assert(isFollowUpOverdue({ status: "overdue", dueDate: "" }, "2026-11-30"), "a manual overdue mark still counts");

// Oversized transcript files are refused before they are read into memory.
let oversizedRead = false;
await assertRejects(
  readTranscriptFileText({
    name: "server.log",
    size: 40_000_000,
    text: async () => {
      oversizedRead = true;
      return "";
    },
  }),
  /server\.log is larger than 2 MB/,
  "a 40 MB file should be rejected with a size message",
);
assert(!oversizedRead, "an oversized transcript must not be read");
assertEqual(
  await readTranscriptFileText({ name: "class.vtt", size: 1_000, text: async () => "WEBVTT" }),
  "WEBVTT",
  "normal transcripts still load",
);

const rawCloudResponse = parseCloudWorkspaceResponse<typeof cloudWorkspace>(cloudWorkspace);
assertEqual(rawCloudResponse?.state.sessions?.length, 1, "raw legacy cloud snapshots should remain readable");
const wrappedCloudResponse = parseCloudWorkspaceResponse<typeof cloudWorkspace>({
  state: cloudWorkspace,
  updatedAt: "2026-07-27T12:00:00.000Z",
});
assertEqual(wrappedCloudResponse?.state.sessions?.length, 1, "wrapped cloud snapshots should remain readable");
assertEqual(
  wrappedCloudResponse?.updatedAt,
  "2026-07-27T12:00:00.000Z",
  "wrapped cloud snapshot timestamps should remain available",
);

// Workspace size: the structured transcript no longer repeats the segments as one more text copy.
const sizedTranscript = Array.from(
  { length: 600 },
  (_, index) =>
    `[00:${String(Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}] ${
      index % 2 ? "Ms. Rivera" : "Student (Priya Mehta)"
    }: We compared two algorithms for sorting the class library and timed each step carefully.`,
).join("\n");
const sizedSession = createGeneratedSession({
  title: "Sorting algorithms",
  template: "CS workshop",
  transcript: sizedTranscript,
  notes: "",
  roster: "Priya Mehta, priya@classloop.test",
  resources: "",
});
assertEqual(
  sizedSession.structuredTranscript ? "text" in sizedSession.structuredTranscript : true,
  false,
  "generated structured transcripts must not store a third copy of the transcript text",
);
assertEqual(sizedSession.structuredTranscript?.segments.length, 600, "segments must still carry every transcript line");
assert(
  JSON.stringify(sizedSession).length < sizedTranscript.length * 3,
  "a saved session should cost well under three copies of its transcript",
);
assertEqual(
  "text" in createStructuredTranscriptFromText("Rushil: hello there", { source: "paste" }),
  false,
  "pasted transcripts must not keep the duplicated text field",
);

// Cloud schema contract: parser output with very long turns and a long homework line must pass the server validator.
// The validators are plain JS outside tsconfig.test.json, so load them relative to the compiled .test-build file.
const { validateCloudWorkspaceStatePayload } = (await import(
  new URL("../../server/backend/api/validators.js", import.meta.url).href
)) as { validateCloudWorkspaceStatePayload: (state: unknown, options: { ownerEmail: string }) => unknown };
const longTurn = "We worked through the precision problem and ".repeat(220);
const longHomework = `Homework for Thursday: ${"explain each step of your flowchart in full sentences and ".repeat(150)}`;
assert(longTurn.length > 9_000 && longHomework.length > 8_000, "contract fixture should use over-long lines");
validateCloudWorkspaceStatePayload(
  {
    sessions: [
      {
        ...createGeneratedSession({
          title: "Long turns",
          template: "CS workshop",
          transcript: [
            `[00:00:57] Student (Priya Mehta): ${longTurn}`,
            `[00:01:30] Guest Speaker: ${longTurn}`,
            `[00:13:35] Ms. Rivera: ${longHomework}`,
          ].join("\n"),
          notes: "",
          roster: "Priya Mehta, priya@classloop.test",
          resources: "",
        }),
        ownerEmail: "teacher@classloop.test",
      },
    ],
    personalMeetings: [],
    draft: null,
    demoLoaded: false,
    classGroups: [],
    rosterTemplates: [],
    privacySettings: {
      retentionDays: 180,
      recordingConsentRequired: true,
      allowStudentExport: true,
      auditLogEnabled: true,
      noTrainingOnStudentData: true,
    },
    auditLog: [],
  },
  { ownerEmail: "teacher@classloop.test" },
);

const backendStatus = getBackendStatus();
assertEqual(backendStatus.supabaseConfigured, false, "test environment should model absent Supabase browser credentials");
assertEqual(backendStatus.stripePaymentLinkConfigured, false, "Stripe Payment Links must require explicit build configuration");
assertEqual(backendStatus.webReady, false, "absent Supabase credentials should keep hosted web readiness false");
try {
  buildStripePaymentLinkUrl({ email: "teacher@classloop.test" });
  throw new Error("missing Stripe Payment Link configuration should reject URL construction");
} catch (error) {
  assert(
    /not configured/i.test(error instanceof Error ? error.message : String(error)),
    "missing Stripe Payment Link configuration should return a clear error",
  );
}
assertEqual(await getCloudSession(), null, "desktop/local app should not require a Supabase session");
assertEqual((await getCloudAuthState()).status, "signed_out", "absent Supabase credentials should be signed out, not crashed");
assertEqual(
  (await signIntoCloud("teacher@classloop.test", "password")).code,
  "not_configured",
  "cloud login should identify absent Supabase credentials",
);
assertEqual(
  (await signIntoCloud("teacher@classloop.test", "password")).ok,
  false,
  "cloud login should fail gracefully when Supabase credentials are absent",
);
assertEqual(
  (await signIntoCloud("bad email@example.com", "password")).code,
  "invalid_email",
  "cloud signin should reject an invalid email before checking Supabase configuration",
);
assertEqual(
  (await createCloudAccount("bad email@example.com", "password")).code,
  "invalid_email",
  "cloud signup should reject an invalid email before checking Supabase configuration",
);
assertEqual(
  (await createCloudAccount("bad()local@example.com", "password")).code,
  "invalid_email",
  "cloud signup should reject invalid unquoted local-part characters",
);
assertEqual(
  (await resendCloudConfirmation("bad email@example.com")).code,
  "invalid_email",
  "confirmation resend should reject an invalid email before checking Supabase configuration",
);
assertEqual(
  (await requestCloudEmailChange("teacher@classloop.test", "password", "bad email@example.com")).code,
  "invalid_email",
  "cloud email changes should reject an invalid new email before checking Supabase configuration",
);
assertEqual(
  (await createCloudAccount("teacher@classloop.test", "password")).code,
  "not_configured",
  "cloud signup should identify absent Supabase credentials",
);
assertEqual(
  (await ensureCloudAccount("teacher@classloop.test", "password")).code,
  "not_configured",
  "automatic cloud provisioning should not block local accounts when Supabase credentials are absent",
);
assertEqual(
  (await createCloudAccount("teacher@classloop.test", "password")).ok,
  false,
  "cloud signup should fail gracefully when Supabase credentials are absent",
);
assertEqual(
  (await requestCloudEmailChange("teacher@classloop.test", "password", "new-teacher@classloop.test")).ok,
  false,
  "cloud email changes should fail gracefully when Supabase credentials are absent",
);
await signOutCloud();
await assertRejects(
  cloudRequest("/api/cloud-state", { method: "PUT", body: "{}" }),
  /Sign in to cloud sync/i,
  "cloud sync writes without credentials should fail before touching the network",
);

const originalFetch = globalThis.fetch;
const testWindow = globalThis as typeof globalThis & {
  window?: {
    localStorage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  };
};
const storage = new Map<string, string>();
Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
      removeItem: (key: string) => {
        storage.delete(key);
      },
    },
  },
});

let getSessionEmail = "teacher@classloop.test";
const resetPasswordRequests: Array<{ email: string; redirectTo?: string }> = [];
const updateUserRequests: Array<{ password?: string }> = [];
let signOutCalledWith: unknown = null;
let failSignOut = false;
let failUpdateUser = false;
let signupIdentityMode: "confirmed_existing" | "new_unconfirmed" = "confirmed_existing";
let signInOffline = false;
let getSessionFails = false;
let signUpCalls = 0;
__setSupabaseClientForTests({
  auth: {
    signInWithPassword: async () => ({
      data: { session: null },
      // Shape of supabase-js AuthRetryableFetchError, which auth-js throws with status 0 when fetch fails.
      error: signInOffline
        ? { __isAuthError: true, name: "AuthRetryableFetchError", status: 0, message: "Failed to fetch" }
        : { code: "invalid_credentials", message: "Invalid login credentials" },
    }),
    getSession: async () =>
      getSessionFails
        ? { data: { session: null }, error: { name: "AuthRetryableFetchError", message: "Failed to fetch" } }
        : {
            data: {
              session: {
                access_token: "mock-access-token",
                expires_at: futureExpiry,
                user: { email: getSessionEmail },
              },
            },
          },
    resetPasswordForEmail: async (email: string, options: { redirectTo?: string }) => {
      resetPasswordRequests.push({ email, redirectTo: options.redirectTo });
      return { data: {}, error: null };
    },
    signUp: async ({ email }: { email: string }) => {
      signUpCalls += 1;
      return {
        data: {
          session: null,
          user: {
            email,
            identities: signupIdentityMode === "confirmed_existing" ? [] : [{ id: "new-email-identity" }],
          },
        },
        error: null,
      };
    },
    updateUser: async (payload: { password?: string }) => {
      updateUserRequests.push(payload);
      if (failUpdateUser) return { data: { user: null }, error: new Error("expired recovery session") };
      return { data: { user: { email: getSessionEmail } }, error: null };
    },
    signOut: async (options?: unknown) => {
      signOutCalledWith = options;
      if (failSignOut) throw new Error("sign out failed");
      return { error: null };
    },
  },
} as never);

const passwordReset = await requestCloudPasswordReset(" Teacher@ClassLoop.test ");
assertEqual(passwordReset.ok, true, "cloud password reset should return a generic success for valid email");
assertEqual(
  passwordReset.code,
  "password_reset_requested",
  "cloud password reset should use a non-secret request status",
);
assertEqual(
  passwordReset.message,
  "If a ClassLoop cloud account exists for that email, a password reset email will be sent.",
  "cloud password reset should not reveal whether the account exists",
);
assertEqual(resetPasswordRequests[0]?.email, "teacher@classloop.test", "cloud password reset should normalize the email");
assertEqual(
  resetPasswordRequests[0]?.redirectTo,
  getCloudPasswordRecoveryRedirectUrl(),
  "cloud password reset should use the ClassLoop recovery redirect",
);
assertEqual(
  (await requestCloudPasswordReset("bad email@example.com")).code,
  "invalid_email",
  "cloud password reset should reject malformed emails before Supabase calls",
);
const shortPasswordUpdate = await updateCloudPassword("short");
assertEqual(shortPasswordUpdate.ok, false, "cloud password update should reject short passwords");
assertEqual(
  updateUserRequests.length,
  0,
  "cloud password update should reject short passwords before calling Supabase",
);
const passwordUpdate = await updateCloudPassword("new-cloud-password");
assertEqual(passwordUpdate.ok, true, "cloud password update should succeed for a recovery session");
assertEqual(
  passwordUpdate.message,
  "Cloud password updated. Sign in with the new password.",
  "cloud password update should return a safe success message",
);
assertEqual(
  updateUserRequests[0]?.password,
  "new-cloud-password",
  "cloud password update should pass only the new password to Supabase",
);
failUpdateUser = true;
const failedPasswordUpdate = await updateCloudPassword("another-cloud-password");
assertEqual(failedPasswordUpdate.ok, false, "cloud password update should handle Supabase failures safely");
assertEqual(
  failedPasswordUpdate.message,
  "Unable to update the cloud password. Request a fresh reset link and try again.",
  "cloud password update should not expose Supabase error details",
);
const existingSignup = await createCloudAccount("existing@classloop.test", "classloop-password");
assertEqual(
  existingSignup.code,
  "email_confirmation_required",
  "duplicate-safe signup responses should not reveal whether an account already exists",
);
signupIdentityMode = "new_unconfirmed";
const newUnconfirmedSignup = await createCloudAccount("new-unconfirmed@classloop.test", "classloop-password");
assertEqual(
  newUnconfirmedSignup.code,
  "email_confirmation_required",
  "no-session signup with a non-empty identities array should remain an unconfirmed new signup",
);
assertEqual(
  existingSignup.message,
  newUnconfirmedSignup.message,
  "new and duplicate no-session signups should use the same account-enumeration-safe message",
);

let fetchCalls = 0;
globalThis.fetch = async () => {
  fetchCalls += 1;
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
};
await assertRejects(
  cloudRequest("/api/cloud-state", { method: "GET" }, "other@classloop.test"),
  /does not match this ClassLoop login/i,
  "cloud requests should fail closed when the Supabase session email is not the active local account",
);
assertEqual(fetchCalls, 0, "cloud request email mismatch must fail before sending the API request");
await cloudRequest("/api/cloud-state", { method: "GET" }, "teacher@classloop.test");
assertEqual(fetchCalls, 1, "cloud request should continue when the session email matches the expected email");

const signUpsBeforeLinkedLogin = signUpCalls;
const linkedLogin = await ensureCloudAccount("linked@classloop.test", "password-changed-elsewhere", {
  createIfMissing: false,
});
assertEqual(linkedLogin.code, "invalid_credentials", "a linked account with a different cloud password should report it");
assertEqual(signUpCalls, signUpsBeforeLinkedLogin, "a linked account must never sign up a second cloud user");
await ensureCloudAccount("unlinked@classloop.test", "local-password");
assertEqual(signUpCalls, signUpsBeforeLinkedLogin + 1, "unlinked local accounts still get a cloud account on first login");

// Offline sign-in is a connection problem, not an unverified account or a wrong password.
signInOffline = true;
const offlineSignIn = await signIntoCloud("teacher@classloop.test", "password");
assertEqual(offlineSignIn.code, "network_error", "a fetch failure during cloud sign-in should report network_error");
assert(/could not reach cloud sync/i.test(offlineSignIn.message), "offline sign-in should say the server could not be reached");
const signUpsBeforeOfflineEnsure = signUpCalls;
assertEqual(
  (await ensureCloudAccount("teacher@classloop.test", "password")).code,
  "network_error",
  "offline provisioning should not fall through to signup",
);
assertEqual(signUpCalls, signUpsBeforeOfflineEnsure, "offline provisioning must not try to create a cloud account");
signInOffline = false;

// Offline cloud calls report the connection instead of a raw browser error or a misleading sign-in prompt.
globalThis.fetch = async () => {
  throw new TypeError("Failed to fetch");
};
await assertRejects(
  cloudRequest("/api/cloud-state", { method: "GET" }, "teacher@classloop.test"),
  /^ClassLoop could not reach cloud sync\. Check your connection and try again\.$/,
  "a rejected fetch should become the connection message",
);
globalThis.fetch = async () => {
  throw new DOMException("The operation timed out.", "TimeoutError");
};
await assertRejects(
  cloudRequest("/api/cloud-state", { method: "GET" }, "teacher@classloop.test"),
  /request timed out/i,
  "a stalled request should time out with a retry message",
);
// A timed-out recap send may already have mailed students, so the caller must be able to tell it got no answer.
const unansweredRecapSend = (await cloudRequest("/api/email/send-recaps", { method: "POST" }, "teacher@classloop.test").catch(
  (error: unknown) => error,
)) as { status?: unknown };
assertEqual(unansweredRecapSend.status, 0, "a request that got no answer should carry status 0");
getSessionFails = true;
await assertRejects(
  cloudRequest("/api/cloud-state", { method: "GET" }, "teacher@classloop.test"),
  /could not reach cloud sync/i,
  "a failed token refresh offline should not tell a signed-in teacher to sign in",
);
getSessionFails = false;

// Versioned cloud-state reads and writes travel in the JSON body and query string, which the desktop proxies forward.
const cloudStateRequests: Array<{ url: string; method: string }> = [];
let cloudStateStatus = 200;
globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  assert(init?.signal instanceof AbortSignal, "cloud requests must carry a timeout signal");
  cloudStateRequests.push({ url: String(input), method });
  if (cloudStateStatus === 413) return new Response("Request Entity Too Large", { status: 413 });
  if (cloudStateStatus === 409) {
    return new Response(JSON.stringify({ error: "The cloud copy changed since this device last synced." }), { status: 409 });
  }
  return new Response(
    JSON.stringify(
      method === "GET"
        ? { state: { sessions: [], classGroups: [] }, updatedAt: "2026-11-30T12:00:00.123+00:00" }
        : { ok: true, updatedAt: "2026-11-30T12:05:00.000Z" },
    ),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
};
const cloudSnapshot = await getCloudWorkspaceState<{ sessions: unknown[]; classGroups: unknown[] }>("teacher@classloop.test");
assertEqual(cloudSnapshot?.updatedAt, "2026-11-30T12:00:00.123+00:00", "GET should expose the cloud copy's version");
const writtenVersion = await putCloudWorkspaceState("teacher@classloop.test", { sessions: [] }, cloudSnapshot?.updatedAt);
assertEqual(writtenVersion, "2026-11-30T12:05:00.000Z", "PUT should return the new cloud version");
assertEqual(
  new URL(cloudStateRequests[1].url, "https://classloop.test").searchParams.get("expectedUpdatedAt"),
  "2026-11-30T12:00:00.123+00:00",
  "PUT must send the version it is replacing",
);
await putCloudWorkspaceState("teacher@classloop.test", { sessions: [] });
assertEqual(cloudStateRequests[2].url, "/api/cloud-state", "a first upload sends no version, so the server only inserts");
assert(
  isSameCloudVersion("2026-11-30T12:00:00.123+00:00", "2026-11-30T12:00:00.123Z"),
  "PostgREST and JavaScript timestamps for the same instant are the same version",
);
assert(!isSameCloudVersion(undefined, "2026-11-30T12:00:00.123Z"), "an unknown version never matches a real one");
rememberSyncedCloudVersion("Teacher@ClassLoop.test", writtenVersion);
assertEqual(syncedCloudVersion("teacher@classloop.test"), writtenVersion, "synced versions are kept per owner email");
cloudStateStatus = 409;
try {
  await putCloudWorkspaceState("teacher@classloop.test", { sessions: [] }, writtenVersion);
  throw new Error("a stale cloud write should be rejected");
} catch (error) {
  assert(isCloudConflictError(error), "a 409 from cloud-state should surface as a conflict the UI can offer to resolve");
}
// A patch that loses a version race re-reads the newer copy and applies itself there, once.
{
  const cloudStateFetch = globalThis.fetch;
  const versions = ["2026-11-30T13:00:00.000Z", "2026-11-30T13:01:00.000Z"];
  const remoteClasses = [["first"], ["first", "from-other-device"]];
  const puts: Array<string | null> = [];
  let reads = 0;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "GET") {
      const index = Math.min(reads++, 1);
      return new Response(JSON.stringify({ state: { classGroups: remoteClasses[index] }, updatedAt: versions[index] }), { status: 200 });
    }
    puts.push(new URL(String(input), "https://classloop.test").searchParams.get("expectedUpdatedAt"));
    return puts.length === 1
      ? new Response(JSON.stringify({ error: "The cloud copy changed since this device last synced." }), { status: 409 })
      : new Response(JSON.stringify({ ok: true, updatedAt: "2026-11-30T13:02:00.000Z" }), { status: 200 });
  };
  const seen: unknown[] = [];
  const patched = await patchCloudWorkspaceState<{ classGroups: string[] }>("teacher@classloop.test", (remote) => {
    seen.push(remote?.classGroups);
    return { classGroups: [...(remote?.classGroups ?? []), "patched"] };
  });
  assertEqual(JSON.stringify(puts), JSON.stringify(versions), "the retry must write over the version it re-read");
  assertEqual(JSON.stringify(seen[1]), JSON.stringify(remoteClasses[1]), "the retry must patch the newer cloud copy");
  assertEqual(patched?.readVersion, versions[1], "the result names the version the successful write replaced");
  assertEqual(patched?.updatedAt, "2026-11-30T13:02:00.000Z", "the result names the version written");
  puts.length = 0;
  reads = 0;
  globalThis.fetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "GET") return new Response(JSON.stringify({ state: {}, updatedAt: versions[0] }), { status: 200 });
    puts.push("put");
    return new Response(JSON.stringify({ error: "Conflict." }), { status: 409 });
  };
  try {
    await patchCloudWorkspaceState("teacher@classloop.test", () => ({}));
    throw new Error("a second conflict should be reported");
  } catch (error) {
    assert(isCloudConflictError(error), "two conflicts in a row surface as a conflict");
  }
  assertEqual(puts.length, 2, "a patch retries a conflict only once");
  globalThis.fetch = cloudStateFetch;
}

cloudStateStatus = 413;
await assertRejects(
  putCloudWorkspaceState("teacher@classloop.test", { sessions: [] }, writtenVersion),
  /too large to save\. Export or delete old sessions/,
  "a non-JSON 413 should become the export-or-delete notice",
);

storage.set("classloop:cloud-offline-queue:v1", JSON.stringify([{ body: "legacy-sensitive-data" }]));
failSignOut = true;
await assertRejects(signOutCloud(), /sign out failed/i, "signOutCloud should surface local Supabase sign-out failures");
assertEqual(
  testWindow.window?.localStorage.getItem("classloop:cloud-offline-queue:v1"),
  null,
  "signOutCloud should clear the legacy queue even when Supabase sign-out fails",
);
assertEqual(
  JSON.stringify(signOutCalledWith),
  JSON.stringify({ scope: "local" }),
  "signOutCloud should clear the local Supabase session only",
);

// Password recovery waits for a slow exchange instead of giving up after 2 seconds.
const recoveryWindow = (globalThis as unknown as { window: Record<string, unknown> }).window;
recoveryWindow.location = { href: "https://classloop.test/?cloud=recovery&code=pkce-code#/" };
const recoverySession = { access_token: "recovery-token", user: { email: "teacher@classloop.test" } };
__setSupabaseClientForTests({
  auth: {
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
    exchangeCodeForSession: () =>
      new Promise((resolve) => setTimeout(() => resolve({ data: { session: recoverySession }, error: null }), 2_500)),
  },
} as never);
assertEqual(
  (await getCloudPasswordRecoverySession())?.access_token,
  "recovery-token",
  "a recovery exchange that settles after 2.5 s should still open the reset form",
);
delete recoveryWindow.location;

globalThis.fetch = originalFetch;
__setSupabaseClientForTests(null);

// A failed Supabase chunk import must not stick: the next sign-in or sync call retries it.
let supabaseImports = 0;
const importOnce = memoizeUntilRejected(async () => {
  supabaseImports += 1;
  if (supabaseImports === 1) throw new Error("Failed to fetch dynamically imported module");
  return "supabase-module";
});
await assertRejects(importOnce(), /dynamically imported module/, "the first, failing import should reject");
assertEqual(await importOnce(), "supabase-module", "the next call should retry the failed import");
assertEqual(await importOnce(), "supabase-module", "a loaded module should stay cached");
assertEqual(supabaseImports, 2, "only the failed import should be retried");
