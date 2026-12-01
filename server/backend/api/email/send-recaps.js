import nodemailer from "nodemailer";
import {
  assertIpRateLimit,
  httpError,
  json,
  methodNotAllowed,
  readJsonBody,
  requireUser,
  sendApiError,
} from "../_shared.js";
import { writeWorkspaceState } from "../cloud-state.js";
import { validateCloudWorkspaceStatePayload, validateEmailRecapPayload } from "../validators.js";

const EMAIL_RATE_LIMIT = { endpoint: "email-send-recaps", limit: 30, windowMs: 10 * 60 * 1000 };
const EMAIL_USER_RATE_LIMIT = { endpoint: "email-send-recaps", limit: 10, windowMs: 10 * 60 * 1000 };
const EMAIL_BODY_MAX_BYTES = 20_000;
const MAX_RECIPIENTS_PER_SEND = 100;
const MAX_STORED_TEXT = 500;
const MAX_DELIVERY_LOGS = 500;
// Fail fast on a slow or unreachable SMTP host instead of nodemailer's two-minute defaults.
export const SMTP_TIMEOUTS = Object.freeze({ connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 10_000 });
// These mean the server or account is unusable, so every later student would fail the same way.
const FATAL_SMTP_CODES = new Set(["EAUTH", "ECONNECTION", "ETIMEDOUT", "ESOCKET", "EDNS", "ECONNREFUSED"]);

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

export function assertRecapEmailAuthorization({ user, profile, session }) {
  if (!user?.email || !(user.email_confirmed_at || user.confirmed_at)) {
    throw httpError(403, "Confirm your account email before sending student recaps.");
  }
  if (profile?.role !== "teacher") {
    throw httpError(403, "Only teacher accounts can send student recaps.");
  }
  if (profile?.email_delivery_enabled !== true) {
    throw httpError(403, "Hosted email delivery is not enabled for this workspace.");
  }
  if (normalizeEmail(session?.ownerEmail) !== normalizeEmail(user.email)) {
    throw httpError(403, "Only the authenticated teacher who owns this session can send recap emails.");
  }
}

export function studentEmail(student) {
  if (student && Object.prototype.hasOwnProperty.call(student, "linkedAccountEmail")) {
    return normalizeEmail(student.linkedAccountEmail);
  }
  return normalizeEmail(student?.email);
}

function deliverableStudents(session) {
  return Array.isArray(session.students)
    ? session.students.filter((student) => {
        const email = studentEmail(student);
        return email && !email.endsWith("@classloop.local");
      })
    : [];
}

function skippedStudents(session) {
  return Array.isArray(session.students)
    ? session.students
        .filter((student) => {
          const email = studentEmail(student);
          return !email || email.endsWith("@classloop.local");
        })
        .map((student) => student.name || "Unnamed student")
    : [];
}

export function emailConfig() {
  if (process.env.CLASSLOOP_SMTP_HOST) {
    const senderEmail = process.env.CLASSLOOP_NO_REPLY_EMAIL || process.env.CLASSLOOP_SMTP_FROM || process.env.CLASSLOOP_SMTP_USER;
    const senderName = process.env.CLASSLOOP_NO_REPLY_NAME || "ClassLoop";
    return {
      configured: true,
      provider: process.env.CLASSLOOP_SMTP_PROVIDER || (process.env.CLASSLOOP_NO_REPLY_EMAIL ? "No-reply SMTP" : "SMTP"),
      from: senderName && senderEmail ? `${senderName} <${senderEmail}>` : senderEmail,
      replyTo: process.env.CLASSLOOP_REPLY_TO || undefined,
      transport: {
        host: process.env.CLASSLOOP_SMTP_HOST,
        port: Number(process.env.CLASSLOOP_SMTP_PORT || 587),
        secure: process.env.CLASSLOOP_SMTP_SECURE === "true" || process.env.CLASSLOOP_SMTP_PORT === "465",
        auth: process.env.CLASSLOOP_SMTP_USER
          ? {
              user: process.env.CLASSLOOP_SMTP_USER,
              pass: process.env.CLASSLOOP_SMTP_PASS || "",
            }
          : undefined,
      },
    };
  }

  if (process.env.CLASSLOOP_GMAIL_USER && process.env.CLASSLOOP_GMAIL_APP_PASSWORD) {
    const senderEmail = process.env.CLASSLOOP_NO_REPLY_EMAIL || process.env.CLASSLOOP_GMAIL_FROM || process.env.CLASSLOOP_GMAIL_USER;
    const senderName = process.env.CLASSLOOP_NO_REPLY_NAME || "ClassLoop";
    return {
      configured: true,
      provider: process.env.CLASSLOOP_NO_REPLY_EMAIL ? "No-reply Gmail SMTP" : "Gmail SMTP",
      from: senderName && senderEmail ? `${senderName} <${senderEmail}>` : senderEmail,
      replyTo: process.env.CLASSLOOP_REPLY_TO || undefined,
      transport: {
        host: "smtp.gmail.com",
        port: 465,
        secure: true,
        auth: {
          user: process.env.CLASSLOOP_GMAIL_USER,
          pass: process.env.CLASSLOOP_GMAIL_APP_PASSWORD.replace(/\s+/g, ""),
        },
      },
    };
  }

  return { configured: false, provider: "Not configured" };
}

function textForStudentEmail(session, student, includeAccessInstructions = false) {
  const followUp = Array.isArray(session.followUps)
    ? session.followUps.find((item) => item.studentId === student.id)
    : null;
  const resources = Array.isArray(session.resources) ? session.resources : [];
  const tasks = followUp?.tasks?.length ? followUp.tasks : ["Review the session recap and complete the assigned work."];

  return [
    `Hi ${student.name || "there"},`,
    "",
    `Your ClassLoop follow-up is ready for ${session.title || "today's class"}.`,
    "",
    "Recap:",
    session.recap || "A session recap is available in ClassLoop.",
    "",
    "Your next steps:",
    ...tasks.map((task) => `- ${task}`),
    followUp?.reminder ? ["", "Reminder:", followUp.reminder].join("\n") : "",
    followUp?.dueDate ? `\nDue: ${followUp.dueDate}` : "",
    resources.length
      ? ["", "Resources:", ...resources.map((resource) => `- ${resource.title || resource.url}: ${resource.url}`)].join("\n")
      : "",
    "",
    "Open ClassLoop with your roster email to see the full student dashboard.",
    includeAccessInstructions
      ? [
          "",
          "Student access:",
          `- Use this roster email: ${studentEmail(student)}`,
          "- Open ClassLoop and choose Student sign in.",
          "- If ClassLoop sends an access email, use the link or code sent to this address.",
        ].join("\n")
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export async function sendRecapEmails(
  session,
  onlyRecipients,
  includeAccessInstructions = false,
  { config = emailConfig(), createTransport = (options) => nodemailer.createTransport(options) } = {},
) {
  if (!config.configured) {
    throw httpError(503, "Email delivery is not available right now.");
  }
  if (!config.from) {
    throw httpError(503, "Email delivery is not available right now.");
  }
  // An explicit empty list must never mean "the whole roster".
  if (Array.isArray(onlyRecipients) && onlyRecipients.length === 0) {
    throw httpError(400, "Choose at least one student to email.");
  }

  const onlyEmails = new Set((Array.isArray(onlyRecipients) ? onlyRecipients : []).map(normalizeEmail).filter(Boolean));
  const students = deliverableStudents(session).filter((student) => !onlyEmails.size || onlyEmails.has(studentEmail(student)));
  if (onlyEmails.size && !students.length) {
    throw httpError(400, "No matching recipients were found for this published session.");
  }
  if (students.length > MAX_RECIPIENTS_PER_SEND) {
    throw httpError(400, `Send recap emails to at most ${MAX_RECIPIENTS_PER_SEND} students at a time.`);
  }

  const transporter = createTransport({ ...config.transport, pool: true, maxConnections: 1, ...SMTP_TIMEOUTS });
  const recipients = [];
  const failed = [];
  try {
    for (const [index, student] of students.entries()) {
      const to = studentEmail(student);
      try {
        await transporter.sendMail({
          from: config.from,
          replyTo: config.replyTo,
          to,
          subject: `ClassLoop recap: ${session.title || "Session follow-up"}`,
          text: textForStudentEmail(session, student, includeAccessInstructions),
        });
        recipients.push(to);
      } catch (error) {
        // Provider text (banners, quota and auth responses) stays in the server log, never in the client or state.
        console.error("ClassLoop recap email failed:", {
          name: error?.name,
          code: error?.code,
          responseCode: error?.responseCode,
        });
        failed.push(`${to}: delivery failed`);
        if (FATAL_SMTP_CODES.has(error?.code)) {
          students.slice(index + 1).forEach((rest) => failed.push(`${studentEmail(rest)}: not attempted`));
          break;
        }
      }
    }
  } finally {
    transporter.close?.();
  }

  if (!recipients.length && failed.length) {
    throw httpError(502, "No emails were sent. Check the email delivery settings and try again.");
  }

  return {
    provider: config.provider,
    sentAt: new Date().toISOString(),
    recipients,
    skipped: skippedStudents(session),
    failed,
  };
}

export function markSessionEmailsSent(session, result) {
  // Recipients accumulate across sends; delivery is complete only when no deliverable student is left.
  const recipients = [...new Set([...(session.emailDelivery?.recipients ?? []), ...result.recipients].map(normalizeEmail))];
  const remaining = deliverableStudents(session).filter((student) => !recipients.includes(studentEmail(student)));
  // Bounded to the workspace schema so recording a send can never fail validation after mail went out.
  const failed = result.failed.slice(0, 500).map((entry) => String(entry).slice(0, MAX_STORED_TEXT));
  return {
    ...session,
    emailDelivery: {
      status: remaining.length ? "not_sent" : "sent",
      provider: result.provider,
      sentAt: result.sentAt,
      recipients,
      skipped: result.skipped,
      failed,
      lastError: failed.length ? failed[0] : undefined,
    },
    deliveryLogs: [
      {
        id: `delivery-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        provider: "email",
        target: "Student recap email",
        status: result.failed.length ? "failed" : "sent",
        message: result.failed.length
          ? `Sent ${result.recipients.length}; failed ${result.failed.length}.`
          : `Sent recap emails to ${result.recipients.length} student${result.recipients.length === 1 ? "" : "s"}.`,
        recipientCount: result.recipients.length,
        createdAt: result.sentAt,
      },
      ...(session.deliveryLogs ?? []),
    ].slice(0, MAX_DELIVERY_LOGS),
  };
}

async function loadWorkspaceState(supabase, userId) {
  const { data, error } = await supabase
    .from("classloop_workspace_state")
    .select("state, updated_at")
    .eq("owner_id", userId)
    .maybeSingle();
  if (error) throw error;
  if (!data?.state) throw httpError(404, "Hosted workspace state was not found.");
  return { state: data.state, updatedAt: data.updated_at };
}

async function loadEmailDeliveryProfile(supabase, userId) {
  const { data, error } = await supabase
    .from("classloop_profiles")
    .select("role,email_delivery_enabled")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw httpError(403, "A ClassLoop teacher profile is required.");
  return data;
}

export async function saveWorkspaceState(supabase, userId, ownerEmail, state, expectedUpdatedAt) {
  const payload = validateCloudWorkspaceStatePayload(state, { ownerEmail });
  return writeWorkspaceState(supabase, userId, payload, expectedUpdatedAt);
}

function withSessionEmailsSent(state, sessionId, result) {
  const sessions = Array.isArray(state.sessions) ? state.sessions : [];
  if (!sessions.some((item) => item.id === sessionId)) return null;
  return {
    ...state,
    sessions: sessions.map((item) => (item.id === sessionId ? markSessionEmailsSent(item, result) : item)),
  };
}

export default async function handler(request, response) {
  try {
    assertIpRateLimit(request, response, EMAIL_RATE_LIMIT);
    if (request.method !== "POST") return methodNotAllowed(response, ["POST"]);

    const { supabase, user } = await requireUser(request, response, { rateLimit: EMAIL_USER_RATE_LIMIT });
    const body = validateEmailRecapPayload(
      await readJsonBody(request, {
        maxBytes: EMAIL_BODY_MAX_BYTES,
        name: "Email recap request",
      }),
    );

    const { state, updatedAt } = await loadWorkspaceState(supabase, user.id);
    const profile = await loadEmailDeliveryProfile(supabase, user.id);
    const sessions = Array.isArray(state.sessions) ? state.sessions : [];
    const session = sessions.find((item) => item.id === body.sessionId);
    if (!session) throw httpError(404, "Published session was not found.");
    if (session.status !== "published") throw httpError(409, "Publish the session before sending recap emails.");
    assertRecapEmailAuthorization({ user, profile, session });

    const result = await sendRecapEmails(session, body.recipients, body.includeAccessInstructions);
    // Return the version written over the copy that was read, so a client that uploaded exactly that copy can stay in step.
    let savedUpdatedAt;
    try {
      try {
        savedUpdatedAt = await saveWorkspaceState(supabase, user.id, user.email, withSessionEmailsSent(state, body.sessionId, result), updatedAt);
      } catch (error) {
        if (error?.statusCode !== 409) throw error;
        // Another device saved while mail was going out: record delivery on that copy instead of restoring ours.
        const fresh = await loadWorkspaceState(supabase, user.id);
        const freshState = withSessionEmailsSent(fresh.state, body.sessionId, result);
        if (freshState) await saveWorkspaceState(supabase, user.id, user.email, freshState, fresh.updatedAt);
      }
    } catch (error) {
      // The emails already went out: answering an error here would make the teacher resend to every student.
      console.error("ClassLoop recap delivery could not be recorded:", { name: error?.name, code: error?.code, statusCode: error?.statusCode });
      return json(response, 200, { ...result, recorded: false });
    }

    return json(response, 200, savedUpdatedAt ? { ...result, updatedAt: savedUpdatedAt, previousUpdatedAt: updatedAt } : result);
  } catch (error) {
    return sendApiError(response, error, "Unable to send student emails.");
  }
}
