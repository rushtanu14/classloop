import { strict as assert } from "node:assert";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import vm from "node:vm";
import { assertCronAuthorization } from "../server/backend/api/ops/supabase-keepalive.js";
import { assertIpRateLimit, httpError, readJsonBody, sendApiError } from "../server/backend/api/_shared.js";
import {
  cloudStateReadResponse,
  createCloudStateHandler,
  expectedUpdatedAtFromRequest,
  writeWorkspaceState,
} from "../server/backend/api/cloud-state.js";
import { ensureProfile } from "../server/backend/api/profile.js";
import {
  validateCheckoutPayload,
  validateCloudWorkspaceStatePayload,
  validateEmailRecapPayload,
  validateFeedbackPayload,
  validateProfilePatchPayload,
} from "../server/backend/api/validators.js";
import billingPortalHandler, { billingPortalSessionOptions } from "../server/backend/api/billing/portal.js";
import { applyManualProGrantToRow } from "../server/backend/api/billing/manual-pro.js";
import {
  assertRecapEmailAuthorization,
  emailConfig,
  RECAP_SEND_BUDGET_MS,
  sendRecapEmails,
  studentEmail,
} from "../server/backend/api/email/send-recaps.js";
import integrationsStatusHandler from "../server/backend/api/integrations/status.js";
import { createFeedbackHandler, feedbackEmailConfig } from "../server/backend/api/feedback.js";
import apiDispatcher from "../api/index.js";

process.env.CLASSLOOP_MANUAL_PRO_EMAILS = "owner@classloop.test";
// Most checks below cover the paid-plan rules, so they run with billing on; the billing-off default is checked on its own.
process.env.CLASSLOOP_BILLING = "on";

function assertThrowsStatus(fn, statusCode, messagePattern) {
  assert.throws(
    fn,
    (error) => {
      assert.equal(error.statusCode, statusCode);
      if (messagePattern) assert.match(error.message, messagePattern);
      return true;
    },
  );
}

function loadDesktopEmailContract() {
  const source = fs.readFileSync(new URL("../desktop/main.cjs", import.meta.url), "utf8");
  assert.match(
    source,
    /assertLocalRecapEmailAuthorization\(state, session\)/,
    "Desktop recap delivery must authorize against the server-loaded workspace and session.",
  );
  assert.match(
    source,
    /includeAccessInstructions:\s*body\.includeAccessInstructions/,
    "Desktop recap delivery must forward the validated access-instructions choice.",
  );
  const start = source.indexOf("function isPlainObject");
  const end = source.indexOf("async function handleStateApi");
  assert.ok(start >= 0 && end > start, "Desktop email contract functions should remain available for regression testing.");
  return vm.runInNewContext(
    `${source.slice(start, end)}
    ({
      assertLocalRecapEmailAuthorization,
      emailConfig,
      deliverableStudents,
      readRequestBody,
      skippedStudents,
      studentEmail,
      textForStudentEmail,
      validateEmailRequestPayload,
    });`,
    { Buffer, process, URL },
  );
}

function mockRequest({ method = "POST", headers = {}, body = {} } = {}) {
  return {
    method,
    headers: {
      host: "classloop.test",
      "content-type": "application/json",
      "x-forwarded-for": `203.0.113.${Math.floor(Math.random() * 200) + 1}`,
      ...headers,
    },
    body,
    async *[Symbol.asyncIterator]() {
      if (body === undefined || body === null) return;
      yield Buffer.isBuffer(body) ? body : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
    },
  };
}

function mockResponse() {
  return {
    statusCode: 200,
    headers: {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
      return this;
    },
    end(payload = "") {
      this.body = String(payload);
      return this;
    },
    json() {
      return this.body ? JSON.parse(this.body) : {};
    },
  };
}

const validWorkspaceState = {
  sessions: [],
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
};

const authenticatedOwnerEmail = "teacher@classloop.test";
const validCloudSession = (overrides = {}) => ({
  id: "session-owned",
  ownerEmail: authenticatedOwnerEmail,
  isDemo: false,
  title: "Owned cloud session",
  type: "Math review",
  date: "2026-07-27",
  status: "published",
  students: [],
  transcript: "Class recap transcript.",
  notes: "",
  recap: "Students reviewed the lesson.",
  essentialQuestions: [],
  attendance: {},
  resources: [],
  actionItems: [],
  participationEvents: [],
  followUps: [],
  unmatchedParticipants: [],
  importWarnings: [],
  transcriptAliases: {},
  deliveryLogs: [],
  publishAudit: [],
  submissions: [],
  ...overrides,
});
const validPersonalMeeting = {
  id: "meeting-owned",
  ownerEmail: authenticatedOwnerEmail,
  title: "Owned personal meeting",
  date: "2026-07-27",
  minutes: "Meeting notes.",
  context: "",
  recap: "",
  resources: [],
  questions: [],
  tasks: [],
  createdAt: "2026-07-27T00:00:00.000Z",
  updatedAt: "2026-07-27T00:00:00.000Z",
};
{
  // A freshly added resource row ("https://" placeholder) must not block every cloud save.
  const placeholderResource = { id: "res-new", title: "New resource", url: "https://", type: "link", relatedTopic: "" };
  const accepted = validateCloudWorkspaceStatePayload(
    { ...validWorkspaceState, sessions: [validCloudSession({ resources: [placeholderResource] })] },
    { ownerEmail: authenticatedOwnerEmail },
  );
  assert.equal(accepted.sessions[0].resources[0].url, "https://");
  assertThrowsStatus(
    () =>
      validateCloudWorkspaceStatePayload(
        { ...validWorkspaceState, sessions: [validCloudSession({ resources: [{ ...placeholderResource, url: "javascript:alert(1)" }] })] },
        { ownerEmail: authenticatedOwnerEmail },
      ),
    400,
  );
}
const validClassGroup = {
  id: "class-owned",
  ownerEmail: authenticatedOwnerEmail,
  name: "Period 4",
  description: "",
  defaultSessionType: "Math review",
  students: [],
  createdAt: "2026-07-27T00:00:00.000Z",
  updatedAt: "2026-07-27T00:00:00.000Z",
};
const validRosterTemplate = {
  id: "roster-owned",
  ownerEmail: authenticatedOwnerEmail,
  name: "Period 4 roster",
  sessionType: "Math review",
  students: [],
  createdAt: "2026-07-27T00:00:00.000Z",
  updatedAt: "2026-07-27T00:00:00.000Z",
};
const validAuditLogEntry = {
  id: "audit-owned",
  actorEmail: authenticatedOwnerEmail,
  actorRole: "teacher",
  action: "cloud_upload",
  detail: "Uploaded the owned workspace.",
  createdAt: "2026-07-27T00:00:00.000Z",
};
const ownedWorkspaceState = {
  ...validWorkspaceState,
  sessions: [validCloudSession()],
  personalMeetings: [validPersonalMeeting],
  draft: validCloudSession({ id: "draft-owned", status: "draft" }),
  classGroups: [validClassGroup],
  rosterTemplates: [validRosterTemplate],
  auditLog: [validAuditLogEntry],
};

const validFeedback = validateFeedbackPayload({
  rating: 5,
  note: "Useful follow-up",
  role: "student",
  source: "student_followup_popup",
  transcript: "Student said hello.",
  metadata: { page: "student", score: 5, helpful: true },
});
assert.equal(validFeedback.rating, 5);
assert.equal(validFeedback.metadata.page, "student");

assertThrowsStatus(
  () => validateFeedbackPayload({ rating: 5, role: "student", source: "student_followup_popup", surprise: true }),
  400,
  /unsupported field/i,
);
const confirmedTeacher = {
  id: "teacher-1",
  email: "teacher@classloop.test",
  email_confirmed_at: "2026-07-27T00:00:00.000Z",
};
assert.deepEqual(
  billingPortalSessionOptions(
    {
      stripe_customer_id: "cus_verified",
      subscription_id: "sub_verified",
    },
    "https://classloop.test/",
  ),
  {
    customer: "cus_verified",
    return_url: "https://classloop.test/#/billing",
    flow_data: {
      type: "subscription_cancel",
      subscription_cancel: {
        subscription: "sub_verified",
      },
      after_completion: {
        type: "redirect",
        redirect: {
          return_url: "https://classloop.test/#/billing?billing=subscription-updated",
        },
      },
    },
  },
  "Billing portal sessions should open Stripe's direct cancellation flow for the authenticated subscription.",
);
for (const subscription_status of ["past_due", "unpaid", "incomplete", "paused"]) {
  assert.deepEqual(
    billingPortalSessionOptions(
      { stripe_customer_id: "cus_verified", subscription_id: "sub_verified", subscription_status },
      "https://classloop.test/",
    ),
    { customer: "cus_verified", return_url: "https://classloop.test/#/billing" },
    `A ${subscription_status} subscription opens the portal to update payment, not a cancellation flow.`,
  );
}
assert.ok(
  billingPortalSessionOptions(
    { stripe_customer_id: "cus_verified", subscription_id: "sub_verified", subscription_status: "active" },
    "https://classloop.test/",
  ).flow_data,
  "An active subscription still opens the cancellation flow.",
);
assertThrowsStatus(
  () => billingPortalSessionOptions({ stripe_customer_id: "", subscription_id: "" }, "https://classloop.test"),
  400,
  /Complete Stripe Checkout/i,
);
assertThrowsStatus(
  () => billingPortalSessionOptions(null, "https://classloop.test"),
  400,
  /Complete Stripe Checkout/i,
);
assertThrowsStatus(
  () => billingPortalSessionOptions({ stripe_customer_id: "cus_verified", subscription_id: "" }, "https://classloop.test"),
  400,
  /active Stripe subscription/i,
);
assertThrowsStatus(
  () =>
    billingPortalSessionOptions(
      {
        stripe_customer_id: "manual_pro_owner",
        subscription_id: "manual_pro_owner_grant",
      },
      "https://classloop.test",
    ),
  400,
  /no Stripe subscription/i,
);
const stripeBackedOwnerProfile = {
  email: "owner@classloop.test",
  plan_tier: "pro",
  subscription_status: "active",
  stripe_customer_id: "cus_real_subscription",
  subscription_id: "sub_real_subscription",
  current_period_end: "2026-08-31T00:00:00.000Z",
};
assert.deepEqual(
  applyManualProGrantToRow(stripeBackedOwnerProfile),
  stripeBackedOwnerProfile,
  "A real Stripe subscription must take precedence over the included owner grant.",
);
const cancelingStripeBackedOwnerProfile = {
  ...stripeBackedOwnerProfile,
  subscription_status: "canceling",
};
assert.deepEqual(
  applyManualProGrantToRow(cancelingStripeBackedOwnerProfile),
  cancelingStripeBackedOwnerProfile,
  "A scheduled real Stripe cancellation must remain visible instead of being replaced by the included owner grant.",
);
const ownedPublishedSession = {
  id: "session-1",
  ownerEmail: "teacher@classloop.test",
  status: "published",
};
assert.doesNotThrow(() => assertRecapEmailAuthorization({
  user: confirmedTeacher,
  profile: { role: "teacher", email_delivery_enabled: true },
  session: ownedPublishedSession,
}));
assertThrowsStatus(
  () => assertRecapEmailAuthorization({
    user: confirmedTeacher,
    profile: { role: "teacher", email_delivery_enabled: false },
    session: ownedPublishedSession,
  }),
  403,
  /not enabled/i,
);
assertThrowsStatus(
  () => assertRecapEmailAuthorization({
    user: { ...confirmedTeacher, email: "attacker@classloop.test" },
    profile: { role: "teacher", email_delivery_enabled: true },
    session: ownedPublishedSession,
  }),
  403,
  /authenticated teacher/i,
);
assert.equal(
  studentEmail({
    id: "revoked-student",
    name: "Revoked Student",
    email: "revoked@classloop.test",
    linkedAccountEmail: "",
  }),
  "",
  "An explicitly unlinked student must not fall back to the roster email for delivery.",
);
assertThrowsStatus(
  () => validateFeedbackPayload({ rating: "5", role: "student", source: "student_followup_popup" }),
  400,
  /finite number/i,
);
assertThrowsStatus(
  () => validateFeedbackPayload({ rating: 5, role: "student", source: "student_followup_popup", metadata: { bad: { nested: true } } }),
  400,
  /string, number, or boolean/i,
);

assert.deepEqual(validateProfilePatchPayload({ noTrainingOnStudentData: true }), {
  noTrainingOnStudentData: true,
});
assertThrowsStatus(
  () => validateProfilePatchPayload({ noTrainingOnStudentData: false }),
  400,
  /cannot be disabled/i,
);
assertThrowsStatus(() => validateProfilePatchPayload({ role: "teacher" }), 400, /unsupported field/i);
assertThrowsStatus(() => validateProfilePatchPayload({ plan_tier: "pro" }), 400, /unsupported field/i);

assert.deepEqual(validateCheckoutPayload({ tier: "pro", uiMode: "embedded" }), { tier: "pro", uiMode: "embedded" });
assertThrowsStatus(() => validateCheckoutPayload({ tier: "free" }), 400, /one of/i);
assertThrowsStatus(() => validateCheckoutPayload({ tier: "pro", price: "price_attacker" }), 400, /unsupported field/i);

{
  // The client posts the published session without its transcript; the email never reads it.
  const { transcript: _transcript, ...recapSession } = validCloudSession({ status: "published" });
  const payload = validateEmailRecapPayload({ session: recapSession, recipients: ["maya@classloop.test"], includeAccessInstructions: true });
  assert.equal(payload.session.id, recapSession.id);
  assert.equal(payload.session.transcript, "");
  assert.deepEqual(payload.recipients, ["maya@classloop.test"]);
  assert.equal(payload.includeAccessInstructions, true);
  assertThrowsStatus(() => validateEmailRecapPayload({ sessionId: "session-1" }), 400, /unsupported field/i);
  assertThrowsStatus(() => validateEmailRecapPayload({ session: recapSession, bcc: ["attacker@classloop.test"] }), 400, /unsupported field/i);
  assertThrowsStatus(() => validateEmailRecapPayload({ session: { ...recapSession, bcc: "attacker@classloop.test" } }), 400, /unsupported field/i);
  assertThrowsStatus(() => validateEmailRecapPayload({ session: recapSession, recipients: ["bad-email"] }), 400, /expected format/i);
  assertThrowsStatus(
    () => validateEmailRecapPayload({
      session: recapSession,
      recipients: Array.from({ length: 101 }, (_, index) => `student${index}@classloop.test`),
    }),
    400,
    /at most 100/i,
  );
}

const desktopEmailContract = loadDesktopEmailContract();
{
  const revokedStudent = { id: "revoked-student", name: "Revoked Student", email: "revoked@classloop.test", linkedAccountEmail: "" };
  const rosterStudent = { id: "roster-student", name: "Roster Student", email: "Roster@ClassLoop.test" };
  const revokedSession = { students: [revokedStudent, rosterStudent] };
  assert.equal(desktopEmailContract.studentEmail(revokedStudent), "", "Desktop delivery must not fall back to a revoked student's roster email.");
  assert.equal(desktopEmailContract.studentEmail(rosterStudent), "roster@classloop.test");
  assert.deepEqual(desktopEmailContract.deliverableStudents(revokedSession).map((student) => student.id), ["roster-student"]);
  assert.deepEqual(desktopEmailContract.skippedStudents(revokedSession), ["Revoked Student"]);
}
function emitDesktopRequestBody(bytes, maxBytes) {
  const request = new EventEmitter();
  request.headers = {};
  request.destroy = () => undefined;
  const body = desktopEmailContract.readRequestBody(request, maxBytes);
  // One byte per chunk splits every multi-byte character across chunk boundaries.
  for (let index = 0; index < bytes.length; index += 1) request.emit("data", bytes.subarray(index, index + 1));
  request.emit("end");
  return body;
}
const desktopUnicodeText = "José — 你好 🎉 Ünïcödé";
assert.equal(
  JSON.parse(await emitDesktopRequestBody(Buffer.from(JSON.stringify({ text: desktopUnicodeText })), 1_000)).text,
  desktopUnicodeText,
  "Desktop request bodies must decode multi-byte characters split across socket chunks.",
);
await assert.rejects(emitDesktopRequestBody(Buffer.alloc(11, 0x61), 10), (error) => error.statusCode === 413);
const preservedDesktopEmailEnv = Object.fromEntries(
  [
    "CLASSLOOP_SMTP_HOST",
    "CLASSLOOP_GMAIL_USER",
    "CLASSLOOP_GMAIL_APP_PASSWORD",
    "CLASSLOOP_GMAIL_FROM",
  ].map((key) => [key, process.env[key]]),
);
try {
  delete process.env.CLASSLOOP_SMTP_HOST;
  process.env.CLASSLOOP_GMAIL_USER = "sender@classloop.test";
  process.env.CLASSLOOP_GMAIL_APP_PASSWORD = "abcd efgh ijkl mnop";
  process.env.CLASSLOOP_GMAIL_FROM = "sender@classloop.test";
  const desktopGmailConfig = desktopEmailContract.emailConfig();
  assert.equal(desktopGmailConfig.transport.host, "smtp.gmail.com");
  assert.equal(desktopGmailConfig.transport.port, 465);
  assert.equal(desktopGmailConfig.transport.secure, true);
  assert.equal(
    desktopGmailConfig.transport.auth.pass,
    "abcdefghijklmnop",
    "Desktop Gmail delivery must normalize the app password loaded from server-only environment variables.",
  );
} finally {
  for (const [key, value] of Object.entries(preservedDesktopEmailEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}
const desktopEmailPayload = desktopEmailContract.validateEmailRequestPayload({
  session: { id: "session-1", transcript: "ignored: the desktop mails its own data file" },
  recipients: ["MAYA@CLASSLOOP.TEST"],
  includeAccessInstructions: true,
});
assert.equal(desktopEmailPayload.sessionId, "session-1");
assert.deepEqual([...desktopEmailPayload.recipients], ["maya@classloop.test"]);
assert.equal(desktopEmailPayload.includeAccessInstructions, true);
assertThrowsStatus(
  () => desktopEmailContract.validateEmailRequestPayload({
    session: { id: "session-1" },
    ownerEmail: "attacker@classloop.test",
  }),
  400,
  /unsupported field/i,
);

const preservedPublicStatusEmailEnv = Object.fromEntries(
  [
    "CLASSLOOP_SMTP_HOST",
    "CLASSLOOP_GMAIL_USER",
    "CLASSLOOP_GMAIL_APP_PASSWORD",
    "CLASSLOOP_GMAIL_FROM",
    "CLASSLOOP_REPLY_TO",
    "CLASSLOOP_NO_REPLY_EMAIL",
    "CLASSLOOP_NO_REPLY_NAME",
  ].map((key) => [key, process.env[key]]),
);
try {
  delete process.env.CLASSLOOP_SMTP_HOST;
  delete process.env.CLASSLOOP_NO_REPLY_EMAIL;
  delete process.env.CLASSLOOP_NO_REPLY_NAME;
  process.env.CLASSLOOP_GMAIL_USER = "private-sender@classloop.test";
  process.env.CLASSLOOP_GMAIL_APP_PASSWORD = "private-app-password";
  process.env.CLASSLOOP_GMAIL_FROM = "private-from@classloop.test";
  process.env.CLASSLOOP_REPLY_TO = "private-reply@classloop.test";
  const publicStatusResponse = mockResponse();
  await integrationsStatusHandler(
    mockRequest({ method: "GET", headers: { "content-type": "application/json" }, body: undefined }),
    publicStatusResponse,
  );
  assert.equal(publicStatusResponse.statusCode, 200);
  const publicStatus = publicStatusResponse.json();
  const publicEmailStatus = publicStatus.email;
  assert.deepEqual(publicEmailStatus, {
    configured: true,
    provider: "Gmail SMTP",
  });
  assert.equal(JSON.stringify(publicEmailStatus).includes("private-"), false);
  assert.equal("localMcp" in publicStatus, false, "Public status must not expose local MCP diagnostics.");
} finally {
  for (const [key, value] of Object.entries(preservedPublicStatusEmailEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}
assertThrowsStatus(
  () => desktopEmailContract.validateEmailRequestPayload({
    session: { id: "session-1" },
    includeAccessInstructions: "yes",
  }),
  400,
  /must be a boolean/i,
);
const desktopTeacherState = {
  accounts: [{ role: "teacher", email: "teacher@classloop.test" }],
};
assert.doesNotThrow(() =>
  desktopEmailContract.assertLocalRecapEmailAuthorization(desktopTeacherState, ownedPublishedSession),
);
assertThrowsStatus(
  () => desktopEmailContract.assertLocalRecapEmailAuthorization(
    { accounts: [{ role: "student", email: "teacher@classloop.test" }] },
    ownedPublishedSession,
  ),
  403,
  /teacher-owned session/i,
);
const accessEmailText = desktopEmailContract.textForStudentEmail(
  { title: "Class recap", recap: "Review loops.", followUps: [], resources: [] },
  { id: "maya", name: "Maya", email: "maya@classloop.test" },
  true,
);
assert.match(accessEmailText, /Student access:/);
assert.match(accessEmailText, /maya@classloop\.test/);
assert.doesNotMatch(
  desktopEmailContract.textForStudentEmail(
    { title: "Class recap", recap: "Review loops.", followUps: [], resources: [] },
    { id: "maya", name: "Maya", email: "maya@classloop.test" },
    false,
  ),
  /Student access:/,
);

assertThrowsStatus(
  () => validateCloudWorkspaceStatePayload(validWorkspaceState),
  403,
  /authenticated account email/i,
);
assert.deepEqual(
  validateCloudWorkspaceStatePayload(validWorkspaceState, { ownerEmail: authenticatedOwnerEmail }),
  validWorkspaceState,
);
assertThrowsStatus(
  () =>
    validateCloudWorkspaceStatePayload(
      {
        ...validWorkspaceState,
        privacySettings: {
          ...validWorkspaceState.privacySettings,
          noTrainingOnStudentData: false,
        },
      },
      { ownerEmail: authenticatedOwnerEmail },
    ),
  400,
  /no-training protection/i,
);
for (const retentionDays of [29, 2_556]) {
  assertThrowsStatus(
    () =>
      validateCloudWorkspaceStatePayload(
        {
          ...validWorkspaceState,
          privacySettings: {
            ...validWorkspaceState.privacySettings,
            retentionDays,
          },
        },
        { ownerEmail: authenticatedOwnerEmail },
    ),
    400,
    /below the minimum|above the maximum/i,
  );
}
assert.doesNotThrow(() =>
  validateCloudWorkspaceStatePayload(ownedWorkspaceState, { ownerEmail: " Teacher@ClassLoop.test " }),
);
const legacyCaptureWorkspace = {
  ...validWorkspaceState,
  sessions: [
    validCloudSession({
      capture: {
        mode: "in_person",
        sourceLabel: "Legacy in-person class capture",
        capturedAt: "2026-07-27T00:00:00.000Z",
        durationSeconds: 60,
        transcriptSource: "live_transcription",
      },
    }),
  ],
};
assert.equal(
  validateCloudWorkspaceStatePayload(legacyCaptureWorkspace, {
    ownerEmail: authenticatedOwnerEmail,
  }).sessions[0].capture.mode,
  "in_person",
  "Legacy cloud sessions should stay readable without restoring the removed in-person control.",
);
const workspaceWithIntegrationReceipt = validateCloudWorkspaceStatePayload(
  {
    ...validWorkspaceState,
    sessions: [
      validCloudSession({
        integrationImports: [
          {
            id: "clr_1234567890abcdef12345678",
            integrationId: "googledocs",
            providerLabel: "Google Docs",
            sourceLabel: "Period 4 review",
            selectedFields: ["title", "notes"],
            importedAt: "2026-07-29T20:00:00.000Z",
          },
        ],
      }),
    ],
  },
  { ownerEmail: authenticatedOwnerEmail },
);
assert.deepEqual(
  workspaceWithIntegrationReceipt.sessions[0].integrationImports[0].selectedFields,
  ["title", "notes"],
);
assertThrowsStatus(
  () =>
    validateCloudWorkspaceStatePayload(
      {
        ...validWorkspaceState,
        sessions: [
          validCloudSession({
            integrationImports: [
              {
                id: "clr_1234567890abcdef12345678",
                integrationId: "googledocs",
                providerLabel: "Google Docs",
                sourceLabel: "Period 4 review",
                selectedFields: ["notes"],
                importedAt: "2026-07-29T20:00:00.000Z",
                providerRecordId: "must-not-sync",
              },
            ],
          }),
        ],
      },
      { ownerEmail: authenticatedOwnerEmail },
    ),
  400,
  /unsupported field/i,
);
assert.doesNotThrow(() =>
  validateCloudWorkspaceStatePayload(
    {
      ...validWorkspaceState,
      sessions: [
        validCloudSession({
          students: [{
            id: "revoked-student",
            name: "Revoked Student",
            email: "revoked@classloop.test",
            linkedAccountEmail: "",
            avatarColor: "#10b981",
            aliases: [],
          }],
        }),
      ],
    },
    { ownerEmail: authenticatedOwnerEmail },
  ),
);
assert.doesNotThrow(() =>
  validateCloudWorkspaceStatePayload(
    {
      ...validWorkspaceState,
      auditLog: [validAuditLogEntry],
    },
    { ownerEmail: authenticatedOwnerEmail },
  ),
);
assertThrowsStatus(
  () =>
    validateCloudWorkspaceStatePayload(
      {
        ...validWorkspaceState,
        auditLog: [{
          ...validAuditLogEntry,
          id: "audit-foreign",
          actorEmail: "attacker@classloop.test",
        }],
      },
      { ownerEmail: authenticatedOwnerEmail },
    ),
  400,
  /workspace owner/i,
);
[
  { sessions: [validCloudSession({ ownerEmail: "attacker@classloop.test" })] },
  { sessions: [validCloudSession({ ownerEmail: undefined })] },
  { draft: validCloudSession({ id: "draft-foreign", ownerEmail: "attacker@classloop.test" }) },
  { personalMeetings: [{ ...validPersonalMeeting, ownerEmail: "attacker@classloop.test" }] },
  { classGroups: [{ ...validClassGroup, ownerEmail: "attacker@classloop.test" }] },
  { rosterTemplates: [{ ...validRosterTemplate, ownerEmail: "attacker@classloop.test" }] },
  { auditLog: [{ ...validAuditLogEntry, actorEmail: "attacker@classloop.test" }] },
].forEach((override) => {
  assertThrowsStatus(
    () =>
      validateCloudWorkspaceStatePayload(
        { ...ownedWorkspaceState, ...override },
        { ownerEmail: authenticatedOwnerEmail },
      ),
    400,
    /workspace owner/i,
  );
});
assertThrowsStatus(
  () =>
    validateCloudWorkspaceStatePayload({
      ...validWorkspaceState,
      accounts: [{
        id: "teacher",
        role: "teacher",
        email: "teacher@classloop.test",
        name: "Teacher",
        passwordHash: "must-never-sync",
        createdAt: "2026-07-27T00:00:00.000Z",
      }],
      billingProfile: { tier: "pro", status: "active", customerId: "cus_attacker" },
    }, { ownerEmail: authenticatedOwnerEmail }),
  400,
  /must not include local identity or billing fields/i,
);
// Fake classloop_workspace_state table that applies update().eq().eq() and insert() like PostgREST.
function fakeWorkspaceTable(row = null) {
  const table = { row, writes: [] };
  const client = {
    from: (name) => {
      assert.equal(name, "classloop_workspace_state");
      return {
        update: (values) => {
          const filters = {};
          const chain = {
            eq: (column, value) => {
              filters[column] = value;
              return chain;
            },
            select: async () => {
              const matches =
                table.row &&
                table.row.owner_id === filters.owner_id &&
                Date.parse(table.row.updated_at) === Date.parse(filters.updated_at);
              if (!matches) return { data: [], error: null };
              table.row = { ...table.row, ...values };
              table.writes.push({ kind: "update", values, filters });
              return { data: [{ owner_id: table.row.owner_id }], error: null };
            },
          };
          return chain;
        },
        insert: (values) => ({
          select: async () => {
            if (table.row) return { data: null, error: { code: "23505", message: "duplicate key" } };
            table.row = values;
            table.writes.push({ kind: "insert", values });
            return { data: [{ owner_id: values.owner_id }], error: null };
          },
        }),
        delete: () => ({
          eq: async (column, value) => {
            table.writes.push({ kind: "delete", filters: { [column]: value } });
            if (column === "owner_id" && table.row?.owner_id === value) table.row = null;
            return { data: null, error: null };
          },
        }),
      };
    },
  };
  return { table, client };
}

const firstSave = fakeWorkspaceTable();
const firstVersion = await writeWorkspaceState(firstSave.client, "teacher-user-id", validWorkspaceState);
assert.equal(firstSave.table.row.owner_id, "teacher-user-id");
assert.deepEqual(firstSave.table.row.state, validWorkspaceState, "A first upload inserts the cloud copy.");
assert.equal(firstSave.table.row.updated_at, firstVersion, "The stored and returned cloud versions must be the same timestamp.");

const existingCloud = fakeWorkspaceTable({
  owner_id: "teacher-user-id",
  state: ownedWorkspaceState,
  updated_at: "2026-07-27T12:00:00.123+00:00",
});
await assert.rejects(
  writeWorkspaceState(existingCloud.client, "teacher-user-id", validWorkspaceState, null),
  (error) => error.statusCode === 409,
  "A device that never read the cloud copy must not replace an existing one.",
);
await assert.rejects(
  writeWorkspaceState(existingCloud.client, "teacher-user-id", validWorkspaceState, "2026-07-27T11:00:00.000Z"),
  (error) => error.statusCode === 409 && /changed since this device last synced/i.test(error.message),
  "A stale device must get 409 instead of overwriting newer cloud work.",
);
assert.equal(existingCloud.table.row.state, ownedWorkspaceState, "Rejected writes must leave the cloud copy untouched.");
const nextVersion = await writeWorkspaceState(
  existingCloud.client,
  "teacher-user-id",
  validWorkspaceState,
  "2026-07-27T12:00:00.123Z",
);
assert.equal(existingCloud.table.row.updated_at, nextVersion, "A current device's write stores the returned version.");
assert.deepEqual(existingCloud.table.writes[0].filters, {
  owner_id: "teacher-user-id",
  updated_at: "2026-07-27T12:00:00.123Z",
});

assert.equal(expectedUpdatedAtFromRequest({ url: "/api/cloud-state" }), null);
assert.equal(
  expectedUpdatedAtFromRequest({ url: "/api/cloud-state?expectedUpdatedAt=2026-07-27T12%3A00%3A00.123%2B00%3A00" }),
  "2026-07-27T12:00:00.123+00:00",
);
assert.equal(
  expectedUpdatedAtFromRequest({ query: { route: "cloud-state", expectedUpdatedAt: "2026-07-27T12:00:00.123Z" } }),
  "2026-07-27T12:00:00.123Z",
);
assertThrowsStatus(() => expectedUpdatedAtFromRequest({ url: "/api/cloud-state?expectedUpdatedAt=yesterday" }), 400);

const cloudRead = cloudStateReadResponse({
  state: validWorkspaceState,
  updated_at: "2026-07-27T12:00:00.000Z",
});
assert.deepEqual(
  cloudRead,
  { state: validWorkspaceState, updatedAt: "2026-07-27T12:00:00.000Z" },
  "Cloud GET returns the version in the body because the desktop proxies drop custom response headers.",
);
assert.deepEqual(cloudStateReadResponse(null), { state: null, updatedAt: null });

// Multi-device cloud sync is Pro: Free uploads get 403, Pro uploads succeed, and GET stays open for downloads.
function fakeCloudStateSupabase(profileRow) {
  const workspace = fakeWorkspaceTable({
    owner_id: "cloud-user",
    state: validWorkspaceState,
    updated_at: "2026-07-27T12:00:00.000Z",
  });
  return {
    workspace,
    client: {
      from(name) {
        if (name === "classloop_profiles") {
          return {
            select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: profileRow, error: null }) }) }),
          };
        }
        if (name === "classloop_workspace_state") {
          return {
            ...workspace.client.from(name),
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: workspace.table.row, error: null }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table ${name}`);
      },
    },
  };
}
async function callCloudState(profileRow, method, email = authenticatedOwnerEmail) {
  const fake = fakeCloudStateSupabase(profileRow);
  const handler = createCloudStateHandler({
    authenticate: async () => ({ supabase: fake.client, user: { id: "cloud-user", email } }),
  });
  const response = mockResponse();
  const request = mockRequest({ method, body: method === "PUT" ? validWorkspaceState : undefined });
  request.url = "/api/cloud-state?expectedUpdatedAt=2026-07-27T12%3A00%3A00.000Z";
  await handler(request, response);
  return { response, writes: fake.workspace.table.writes, row: fake.workspace.table.row };
}
const freeProfileRow = {
  email: authenticatedOwnerEmail,
  role: "teacher",
  plan_tier: "free",
  subscription_status: "not_configured",
  stripe_customer_id: null,
  subscription_id: null,
};
const proProfileRow = {
  ...freeProfileRow,
  plan_tier: "pro",
  subscription_status: "active",
  stripe_customer_id: "cus_verified",
  subscription_id: "sub_verified",
};
const freeUpload = await callCloudState(freeProfileRow, "PUT");
assert.equal(freeUpload.response.statusCode, 403, "Free accounts cannot upload to cloud sync");
assert.match(freeUpload.response.json().error, /Cloud sync is a Pro feature/);
assert.equal(freeUpload.writes.length, 0, "A rejected Free upload must not touch the cloud copy");
const pastDueUpload = await callCloudState({ ...proProfileRow, subscription_status: "past_due" }, "PUT");
assert.equal(pastDueUpload.response.statusCode, 403, "A past-due subscription does not unlock cloud uploads");
const proUpload = await callCloudState(proProfileRow, "PUT");
assert.equal(proUpload.response.statusCode, 200, "Pro accounts can upload to cloud sync");
assert.equal(proUpload.writes.length, 1);
const manualProUpload = await callCloudState(
  { ...freeProfileRow, email: "owner@classloop.test" },
  "PUT",
  "owner@classloop.test",
);
assert.equal(manualProUpload.response.statusCode, 200, "The server-owned manual-Pro grant unlocks cloud uploads");
const freeDownload = await callCloudState(freeProfileRow, "GET");
assert.equal(freeDownload.response.statusCode, 200, "A Free or downgraded account can still download its cloud copy");
assert.deepEqual(freeDownload.response.json().state, validWorkspaceState);
const freeDelete = await callCloudState(freeProfileRow, "DELETE");
assert.equal(freeDelete.response.statusCode, 200, "A Free account can delete its own cloud copy");
assert.deepEqual(freeDelete.response.json(), { ok: true });
assert.deepEqual(
  freeDelete.writes,
  [{ kind: "delete", filters: { owner_id: "cloud-user" } }],
  "DELETE removes only the signed-in user's row",
);
assert.equal(freeDelete.row, null);
{
  delete process.env.CLASSLOOP_BILLING;
  const freeUploadBillingOff = await callCloudState(freeProfileRow, "PUT");
  assert.equal(freeUploadBillingOff.response.statusCode, 200, "With billing off a Free account can upload its cloud copy");
  assert.equal(freeUploadBillingOff.writes.length, 1);
  const portalResponse = mockResponse();
  await billingPortalHandler(mockRequest({ method: "POST" }), portalResponse);
  assert.equal(portalResponse.statusCode, 404, "With billing off the billing portal is closed");
  assert.match(portalResponse.json().error, /Paid plans are turned off/);
  process.env.CLASSLOOP_BILLING = "on";
}
const patchAttempt = await callCloudState(freeProfileRow, "PATCH");
assert.equal(patchAttempt.response.statusCode, 405);

const deliverySession = validCloudSession({
  students: [
    { id: "maya", name: "Maya", email: "maya@classloop.test", avatarColor: "#10b981", aliases: [] },
    { id: "jordan", name: "Jordan", email: "jordan@classloop.test", avatarColor: "#10b981", aliases: [] },
  ],
});
{
  const smtpConfig = { configured: true, provider: "SMTP", from: "ClassLoop <noreply@classloop.test>", transport: { host: "smtp.classloop.test" } };
  const fakeTransport = (sendImpl) => {
    const transport = { options: null, closed: false, sent: [] };
    return {
      transport,
      createTransport: (options) => {
        transport.options = options;
        return {
          sendMail: async (message) => {
            transport.sent.push(message.to);
            return sendImpl(message);
          },
          close: () => {
            transport.closed = true;
          },
        };
      },
    };
  };
  const quietError = console.error;
  console.error = () => {};
  try {
    // An explicit empty list must never fan out to the whole roster.
    await assert.rejects(
      sendRecapEmails(deliverySession, [], false, { config: smtpConfig, createTransport: fakeTransport(async () => {}).createTransport }),
      (error) => error.statusCode === 400,
    );
    // An omitted list resolving to more than 100 students is refused before connecting.
    const bigSession = validCloudSession({
      students: Array.from({ length: 101 }, (_, index) => ({ id: `s${index}`, name: `S${index}`, email: `s${index}@classloop.test`, avatarColor: "#10b981", aliases: [] })),
    });
    const unused = fakeTransport(async () => {});
    await assert.rejects(sendRecapEmails(bigSession, undefined, false, { config: smtpConfig, createTransport: unused.createTransport }), (error) => error.statusCode === 400);
    assert.equal(unused.transport.options, null);
    // Pooled transport with short timeouts, closed afterwards; provider text never reaches the client.
    const partial = fakeTransport(async (message) => {
      if (message.to === "jordan@classloop.test") throw Object.assign(new Error("550 5.1.1 mailbox banner smtp.internal"), { responseCode: 550 });
    });
    const partialResult = await sendRecapEmails(deliverySession, undefined, false, { config: smtpConfig, createTransport: partial.createTransport });
    assert.deepEqual(partialResult.recipients, ["maya@classloop.test"]);
    assert.deepEqual(partialResult.failed, ["jordan@classloop.test: delivery failed"]);
    assert.equal(partial.transport.options.pool, true);
    assert.equal(partial.transport.options.maxConnections, 1);
    assert.equal(partial.transport.options.socketTimeout, 10_000);
    assert.equal(partial.transport.closed, true);
    // An auth or connection failure stops the loop instead of waiting on every student.
    const authDown = fakeTransport(async () => {
      throw Object.assign(new Error("535 auth banner"), { code: "EAUTH" });
    });
    await assert.rejects(
      sendRecapEmails(deliverySession, undefined, false, { config: smtpConfig, createTransport: authDown.createTransport }),
      (error) => {
        assert.equal(error.statusCode, 502);
        assert.doesNotMatch(error.message, /535|banner|@/);
        return true;
      },
    );
    assert.deepEqual(authDown.transport.sent, ["maya@classloop.test"]);
    assert.equal(authDown.transport.closed, true);
    // A slow provider spends the time budget: no new send starts after it, and the rest come back as not sent.
    let clock = 0;
    const slow = fakeTransport(async () => {
      clock += 30_000;
    });
    const threeStudents = validCloudSession({
      students: ["maya", "jordan", "lena"].map((id) => ({ id, name: id, email: `${id}@classloop.test`, avatarColor: "#10b981", aliases: [] })),
    });
    const budgetResult = await sendRecapEmails(threeStudents, undefined, false, {
      config: smtpConfig,
      createTransport: slow.createTransport,
      now: () => clock,
    });
    assert.deepEqual(slow.transport.sent, ["maya@classloop.test", "jordan@classloop.test"]);
    assert.deepEqual(budgetResult.recipients, ["maya@classloop.test", "jordan@classloop.test"]);
    assert.deepEqual(budgetResult.failed, ["lena@classloop.test: not attempted"]);
    assert.equal(slow.transport.closed, true);
    const vercelFunctions = JSON.parse(fs.readFileSync(new URL("../vercel.json", import.meta.url), "utf8")).functions;
    assert.ok(RECAP_SEND_BUDGET_MS + 15_000 <= vercelFunctions["api/index.js"].maxDuration * 1000, "the send budget must end well before the function is killed");
  } finally {
    console.error = quietError;
  }
}
{
  // Feedback notifications share the recap SMTP settings, including port 465 implying TLS.
  const smtpKeys = ["CLASSLOOP_SMTP_HOST", "CLASSLOOP_SMTP_PORT", "CLASSLOOP_SMTP_SECURE", "CLASSLOOP_SMTP_USER", "CLASSLOOP_SMTP_FROM", "CLASSLOOP_FEEDBACK_NOTIFY_EMAIL", "CLASSLOOP_NO_REPLY_EMAIL"];
  const saved = Object.fromEntries(smtpKeys.map((key) => [key, process.env[key]]));
  try {
    smtpKeys.forEach((key) => delete process.env[key]);
    Object.assign(process.env, {
      CLASSLOOP_SMTP_HOST: "smtp.classloop.test",
      CLASSLOOP_SMTP_PORT: "465",
      CLASSLOOP_SMTP_USER: "sender@classloop.test",
      CLASSLOOP_FEEDBACK_NOTIFY_EMAIL: "support@classloop.test",
    });
    const feedbackConfig = feedbackEmailConfig();
    assert.equal(feedbackConfig.transport.secure, true);
    assert.equal(feedbackConfig.from, emailConfig().from);
    assert.deepEqual(feedbackConfig.transport, { ...emailConfig().transport, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 10_000 });
    delete process.env.CLASSLOOP_FEEDBACK_NOTIFY_EMAIL;
    assert.equal(feedbackEmailConfig(), null);
  } finally {
    smtpKeys.forEach((key) => (saved[key] === undefined ? delete process.env[key] : (process.env[key] = saved[key])));
  }
}

function fakeProfileTable(row) {
  const updates = [];
  return {
    updates,
    client: {
      from: (name) => {
        assert.equal(name, "classloop_profiles");
        return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }),
          update: (values) => {
            updates.push(values);
            return { eq: () => ({ select: () => ({ single: async () => ({ data: { ...row, ...values }, error: null }) }) }) };
          },
        };
      },
    },
  };
}
const unchangedProfile = fakeProfileTable({ email: "teacher@classloop.test", role: "teacher", plan_tier: "free" });
await ensureProfile(unchangedProfile.client, { id: "teacher-1", email: " Teacher@ClassLoop.test " });
assert.equal(unchangedProfile.updates.length, 0, "Normal profile reads must not write.");
const renamedProfile = fakeProfileTable({ email: "old-teacher@classloop.test", role: "teacher", plan_tier: "free" });
const refreshedProfile = await ensureProfile(renamedProfile.client, { id: "teacher-1", email: "new-teacher@classloop.test" });
assert.equal(refreshedProfile.email, "new-teacher@classloop.test", "A confirmed auth email change must refresh the profile email.");
const movedOwnerProfile = fakeProfileTable({
  email: "owner@classloop.test",
  role: "teacher",
  plan_tier: "pro",
  subscription_status: "active",
  stripe_customer_id: "manual_pro_owner_classloop_test",
  subscription_id: "manual_pro_owner_grant",
});
const movedProfile = await ensureProfile(movedOwnerProfile.client, { id: "owner-1", email: "someone-else@classloop.test" });
assert.equal(movedProfile.plan_tier, "free", "The included owner grant must not follow the account to another email.");
{
  // Concurrent first requests: the second insert hits the primary key and must re-read instead of failing.
  const winnerRow = { email: "new@classloop.test", role: "teacher", plan_tier: "free", subscription_status: "not_configured" };
  let selects = 0;
  const racingClient = {
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: selects++ === 0 ? null : winnerRow, error: null }) }) }),
      insert: () => ({ select: () => ({ single: async () => ({ data: null, error: { code: "23505", message: "duplicate key" } }) }) }),
    }),
  };
  assert.deepEqual(await ensureProfile(racingClient, { id: "new-1", email: "new@classloop.test" }), winnerRow);
  assert.equal(selects, 2);
}
assertThrowsStatus(
  () =>
    validateCloudWorkspaceStatePayload(
      { ...validWorkspaceState, entitlementOverride: { tier: "pro" } },
      { ownerEmail: authenticatedOwnerEmail },
    ),
  400,
  /unsupported field/i,
);

const rateResponse = mockResponse();
const rateRequest = mockRequest({ headers: { "x-forwarded-for": "198.51.100.10" } });
const endpoint = `api-security-test-${Date.now()}`;
assertIpRateLimit(rateRequest, rateResponse, { endpoint, limit: 2, windowMs: 60_000 });
assertIpRateLimit(rateRequest, rateResponse, { endpoint, limit: 2, windowMs: 60_000 });
assertThrowsStatus(() => assertIpRateLimit(rateRequest, rateResponse, { endpoint, limit: 2, windowMs: 60_000 }), 429, /too many/i);
assert.ok(rateResponse.headers["retry-after"], "429 responses should include Retry-After.");
assert.ok(rateResponse.headers["ratelimit-remaining"], "rate-limit headers should be emitted.");

const oldCronSecret = process.env.CRON_SECRET;
process.env.CRON_SECRET = "cron-test-secret";
assert.doesNotThrow(() =>
  assertCronAuthorization(mockRequest({ method: "GET", headers: { authorization: "Bearer cron-test-secret" } })),
);
assertThrowsStatus(() => assertCronAuthorization(mockRequest({ method: "GET" })), 401, /unauthorized/i);
if (oldCronSecret === undefined) {
  delete process.env.CRON_SECRET;
} else {
  process.env.CRON_SECRET = oldCronSecret;
}

await assert.rejects(
  readJsonBody(mockRequest({ headers: { "content-type": "text/plain" }, body: "{}" })),
  (error) => {
    assert.equal(error.statusCode, 415);
    assert.match(error.message, /application\/json/i);
    return true;
  },
);

const safeErrorResponse = mockResponse();
sendApiError(safeErrorResponse, new Error("database stack trace with secret"), "Safe fallback.");
assert.equal(safeErrorResponse.statusCode, 500);
assert.deepEqual(safeErrorResponse.json(), { error: "Safe fallback." });

const exposedErrorResponse = mockResponse();
sendApiError(exposedErrorResponse, httpError(400, "Bad input."));
assert.equal(exposedErrorResponse.statusCode, 400);
assert.deepEqual(exposedErrorResponse.json(), { error: "Bad input." });

const originalConsoleError = console.error;
const loggedApiErrors = [];
console.error = (...args) => loggedApiErrors.push(args);
try {
  const thirdPartyErrorResponse = mockResponse();
  sendApiError(
    thirdPartyErrorResponse,
    Object.assign(new Error("No such customer: 'cus_private123'"), { statusCode: 404, type: "StripeInvalidRequestError" }),
    "Unable to open billing.",
  );
  assert.equal(thirdPartyErrorResponse.statusCode, 500, "Third-party status codes must not be forwarded");
  assert.deepEqual(thirdPartyErrorResponse.json(), { error: "Unable to open billing." }, "Third-party error text must not reach clients");
  assert.equal(loggedApiErrors.length, 1, "Hidden errors must still be logged server-side");
} finally {
  console.error = originalConsoleError;
}

const submissionWorkspace = validateCloudWorkspaceStatePayload(
  {
    ...validWorkspaceState,
    sessions: [
      validCloudSession({
        submissions: [
          { studentId: "maya", sessionId: "session-owned", status: "submitted", note: "", attachmentUrl: "javascript:alert(1)" },
          { studentId: "leo", sessionId: "session-owned", status: "submitted", note: "", attachmentUrl: "Lab notes in my binder" },
          { studentId: "ava", sessionId: "session-owned", status: "submitted", note: "", attachmentUrl: "https://docs.google.com/d/abc" },
        ],
      }),
    ],
  },
  { ownerEmail: authenticatedOwnerEmail },
);
assert.deepEqual(
  submissionWorkspace.sessions[0].submissions.map((submission) => submission.attachmentUrl),
  ["", "", "https://docs.google.com/d/abc"],
  "Submission links must be http(s); older free-text values are blanked instead of failing the whole sync",
);

const preservedFeedbackEnv = {
  SUPABASE_URL: process.env.SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
};
process.env.SUPABASE_URL = "https://classloop-feedback-test.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "feedback-test-service-role";
try {
  const insertedFeedback = [];
  const notifiedFeedback = [];
  let recentFeedbackRows = null;
  const feedbackSupabase = {
    auth: {
      async getUser(token) {
        return token === "teacher-token"
          ? { data: { user: { id: "feedback-teacher", email: authenticatedOwnerEmail } }, error: null }
          : { data: { user: null }, error: new Error("bad token") };
      },
    },
    from(table) {
      assert.equal(table, "classloop_pilot_feedback");
      return {
        async insert(row) {
          insertedFeedback.push(row);
          return { error: null };
        },
        select(column, options) {
          assert.deepEqual(options, { count: "exact", head: true });
          return {
            async gte(field, since) {
              assert.equal(field, "created_at");
              assert.ok(Math.abs(Date.parse(since) - (Date.now() - 3_600_000)) < 60_000, "the shared cap counts the last hour");
              return { count: recentFeedbackRows ?? insertedFeedback.length, error: null };
            },
          };
        },
      };
    },
  };
  const feedbackHandler = createFeedbackHandler({
    getSupabase: () => feedbackSupabase,
    notify: async (feedback) => {
      notifiedFeedback.push(feedback);
      return true;
    },
  });
  const feedbackBody = { rating: 4, note: "Anonymous note", role: "student", source: "student_followup_popup" };
  const anonymousResults = [];
  for (let index = 0; index < 12; index += 1) {
    const response = mockResponse();
    await feedbackHandler(mockRequest({ body: feedbackBody }), response);
    assert.equal(response.statusCode, 200);
    anonymousResults.push(response.json().notified);
  }
  assert.equal(insertedFeedback.length, 12, "Anonymous feedback rows are still saved past the notification cap");
  assert.equal(notifiedFeedback.length, 10, "Anonymous feedback may send only a capped number of notification emails");
  assert.deepEqual(anonymousResults.slice(-2), [false, false]);
  const signedInResponse = mockResponse();
  await feedbackHandler(mockRequest({ body: feedbackBody, headers: { authorization: "Bearer teacher-token" } }), signedInResponse);
  assert.equal(signedInResponse.json().notified, true, "Signed-in feedback is not limited by the anonymous email cap");
  assert.equal(insertedFeedback.at(-1).owner_id, "feedback-teacher");
  // Other instances and signed-in posters share one hourly cap, counted in the database.
  recentFeedbackRows = 21;
  const cappedSignedIn = mockResponse();
  await feedbackHandler(mockRequest({ body: feedbackBody, headers: { authorization: "Bearer teacher-token" } }), cappedSignedIn);
  assert.equal(cappedSignedIn.statusCode, 200);
  assert.equal(cappedSignedIn.json().notified, false, "Signed-in feedback past the shared hourly cap sends no email");
  const freshInstance = createFeedbackHandler({ getSupabase: () => feedbackSupabase, notify: async () => true });
  const cappedAnonymous = mockResponse();
  await freshInstance(mockRequest({ body: feedbackBody }), cappedAnonymous);
  assert.equal(cappedAnonymous.json().notified, false, "A cold instance still honors the shared hourly cap");
  assert.equal(insertedFeedback.length, 15, "Rows are still saved past the shared cap");
} finally {
  for (const [key, value] of Object.entries(preservedFeedbackEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

console.log("API security tests passed: rate limits, strict schemas, JSON content types, and safe errors are enforced.");
