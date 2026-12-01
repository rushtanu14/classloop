import type {
  AttendanceStatus,
  ParticipationEvent,
  PublishAuditEntry,
  Session,
  SessionType,
  Student,
  StudentSubmission,
  StudentSubmissionStatus,
  TaskStatus,
} from "../types";
import { createGeneratedSession, isFollowUpOverdue, sampleNotes, sampleRoster, sampleTranscript } from "../data";
import { slugify } from "../transcript";
import { isValidAccountEmail } from "../cloud";
import { csvEscape, normalizeEmail, safeHttpUrl, uniqueText } from "./utils";
import type { AuthRole } from "./types";
import { demoTeacherEmail } from "./auth";

export const templateOptions: SessionType[] = [
  "General classroom",
  "Math review",
  "CS workshop",
  "Club meeting",
  "Study group",
];

export function studentAccessEmails(student: Student) {
  if (Object.prototype.hasOwnProperty.call(student, "linkedAccountEmail")) {
    const linkedEmail = normalizeEmail(student.linkedAccountEmail ?? "");
    return linkedEmail ? [linkedEmail] : [];
  }
  const rosterEmail = normalizeEmail(student.email);
  return rosterEmail ? [rosterEmail] : [];
}

export function studentMatchesEmail(student: Student, email: string) {
  const normalizedEmail = normalizeEmail(email);
  return studentAccessEmails(student).includes(normalizedEmail);
}

export function isTextTranscriptFile(file: File) {
  return /\.(txt|vtt|srt)$/i.test(file.name) || /^text\//i.test(file.type);
}

// Hosted save limits (server/backend/api/validators.js): 300,000 characters and 5,000 segments (one per line) per
// transcript, and 20,000 characters for each line and the text derived from it; 10,000 leaves room for that.
export function transcriptTooLargeMessage(text: string) {
  const lines = text.split(/\n+/).filter((line) => line.trim());
  if (text.length > 300_000 || lines.length > 5_000) {
    return `This transcript is too large to save (${text.length.toLocaleString()} characters, ${lines.length.toLocaleString()} lines). ClassLoop keeps up to 300,000 characters and 5,000 lines per session, so split it into shorter sessions or trim it, then try again.`;
  }
  if (lines.some((line) => line.length > 10_000)) {
    return "One transcript line is longer than 10,000 characters. Add line breaks between speakers or paragraphs, then try again.";
  }
  return "";
}

export function productFeedbackKey(sessionId: string, studentId: string) {
  return `${sessionId}:${studentId}`;
}

export async function sendProductFeedbackToCreator(payload: {
  rating: number;
  note: string;
  role: AuthRole;
  source: "student_followup_popup";
  transcript: string;
  metadata: Record<string, string | number | boolean>;
}) {
  const feedbackEndpoint = (import.meta.env.VITE_CLASSLOOP_PRODUCT_FEEDBACK_URL as string | undefined)?.trim() || "/api/feedback";
  const response = await fetch(feedbackEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    throw new Error(`Feedback request failed with status ${response.status}.`);
  }
}

export function createDemoSession(): Session {
  const session = createGeneratedSession({
    title: "Geometry Review: Similar Triangles + Algebra",
    template: "Math review",
    transcript: sampleTranscript,
    notes: sampleNotes,
    roster: sampleRoster,
    resources: "https://example.com/similar-triangles-review",
  });
  return {
    ...session,
    id: "demo-geometry-review",
    ownerEmail: demoTeacherEmail,
    isDemo: true,
    date: "2026-04-27",
    status: "published",
    submissions: (session.submissions ?? []).map((submission) => ({
      ...submission,
      sessionId: "demo-geometry-review",
    })),
  };
}

export function sessionOwnerEmail(session: Session) {
  return normalizeEmail(session.ownerEmail ?? demoTeacherEmail);
}

export function teacherSessionsFor(sessions: Session[], email: string) {
  const owner = normalizeEmail(email);
  return sessions.filter((session) => sessionOwnerEmail(session) === owner);
}

export function studentSessionsFor(sessions: Session[], email: string) {
  return sessions.filter(
    (session) =>
      session.status === "published" &&
      session.students.some((student) => studentMatchesEmail(student, email)),
  );
}

// Trims what student pages receive to the signed-in student's own records. Hardening only: the full
// sessions still sit in App state and the shared device store, so this is not account separation.
export function studentPortalView(session: Session, email: string): Session {
  const student = session.students.find((item) => studentMatchesEmail(item, email));
  const studentId = student?.id;
  const own = <T extends { studentId: string }>(items: T[] = []) => items.filter((item) => item.studentId === studentId);
  return {
    ...session,
    students: student ? [student] : [],
    transcript: "",
    notes: "",
    capture: undefined,
    structuredTranscript: undefined,
    unmatchedParticipants: [],
    importWarnings: [],
    integrationImports: [],
    transcriptAliases: {},
    emailDelivery: undefined,
    deliveryLogs: [],
    publishAudit: [],
    attendance: studentId && session.attendance[studentId] ? { [studentId]: session.attendance[studentId] } : {},
    actionItems: session.actionItems.filter((item) => !item.ownerId || item.ownerId === studentId),
    participationEvents: own(session.participationEvents),
    followUps: own(session.followUps),
    submissions: own(session.submissions),
  };
}

function publishedRoster(sessions: Session[]) {
  return Array.from(
    new Map(
      sessions
        .filter((session) => session.status === "published")
        .flatMap((session) => session.students)
        // Keyed by email: the same name-slug id can belong to different students in different sessions.
        .map((student) => [normalizeEmail(student.email) || student.id, student]),
    ).values(),
  );
}

export function findStudentByEmail(sessions: Session[], email: string) {
  return publishedRoster(sessions).find((student) => studentMatchesEmail(student, email));
}

export function studentById(id: string, roster: Student[] = []) {
  return (
    roster.find((student) => student.id === id) ?? {
      id,
      name: id
        .split("-")
        .filter(Boolean)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(" ") || "Unknown student",
      email: "",
      avatarColor: "#64748b",
    }
  );
}

export const rosterAvatarColors = ["#f59e0b", "#0ea5e9", "#8b5cf6", "#10b981", "#ef4444", "#14b8a6", "#6366f1", "#d946ef"];

export function makeRosterStudent(name: string, email = "", index = 0, aliases: string[] = []): Student {
  const cleanName = name.trim() || `Student ${index + 1}`;
  // Random suffix: rows created in the same millisecond (one CSV import) must not share an id.
  const id = `${slugify(cleanName, `student-${index + 1}`)}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return {
    id,
    name: cleanName,
    email: normalizeEmail(email),
    avatarColor: rosterAvatarColors[index % rosterAvatarColors.length],
    aliases: uniqueText(aliases),
  };
}

export function statusLabel(status: TaskStatus) {
  const labels: Record<TaskStatus, string> = {
    todo: "To do",
    in_progress: "In progress",
    submitted: "Submitted",
    reviewed: "Reviewed",
    complete: "Complete",
    overdue: "Overdue",
  };
  return labels[status];
}

export function participationLabel(type: ParticipationEvent["type"]) {
  const labels: Record<ParticipationEvent["type"], string> = {
    asked_question: "Asked question",
    answered_question: "Answered question",
    chat: "Useful chat",
    quiet: "Quiet flag",
    absent: "Missed session",
  };
  return labels[type];
}

export function attendanceLabel(status: AttendanceStatus) {
  const labels: Record<AttendanceStatus, string> = {
    present: "Present",
    absent: "Absent",
    late: "Late",
  };
  return labels[status];
}

export function completionRate(sessions: Session[]) {
  const followUps = sessions.flatMap((session) => session.followUps);
  if (followUps.length === 0) return 0;
  return Math.round(
    (followUps.filter((followUp) => ["submitted", "reviewed", "complete"].includes(followUp.status)).length /
      followUps.length) *
      100,
  );
}

export function attentionCount(sessions: Session[]) {
  const latest = sessions[0];
  if (!latest) return 0;
  const absent = Object.values(latest.attendance).filter((status) => status === "absent").length;
  const quiet = latest.participationEvents.filter((event) => event.type === "quiet" && event.approved).length;
  const overdue = latest.followUps.filter((followUp) => isFollowUpOverdue(followUp)).length;
  return absent + quiet + overdue;
}

function parseCsvRows(text: string) {
  const rows: string[][] = [];
  let current = "";
  let row: string[] = [];
  let inQuotes = false;
  // Excel in comma-decimal locales exports ";" (or tab) separated files.
  const firstLine = text.split(/\r?\n/, 1)[0];
  const delimiter = firstLine.includes(",") ? "," : firstLine.includes(";") ? ";" : firstLine.includes("\t") ? "\t" : ",";

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (char === '"' && inQuotes && next === '"') {
      current += '"';
      index += 1;
    } else if (char === '"') {
      inQuotes = !inQuotes;
    } else if (char === delimiter && !inQuotes) {
      row.push(current.trim());
      current = "";
    } else if ((char === "\n" || char === "\r") && !inQuotes) {
      if (char === "\r" && next === "\n") index += 1;
      row.push(current.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      current = "";
    } else {
      current += char;
    }
  }

  row.push(current.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

export function rosterStudentsFromCsv(text: string) {
  // Undo the export's formula guard ('=..., '+..., '-..., '@...) so exported rosters round-trip.
  const rows = parseCsvRows(text).map((row) => row.map((cell) => (/^'[=+\-@]/.test(cell) ? cell.slice(1) : cell)));
  if (!rows.length) return { students: [], skipped: 0 };
  const header = rows[0].map((cell) => cell.toLowerCase().replace(/\s+/g, ""));
  const nameHeaders = ["name", "studentname", "student", "fullname", "displayname"];
  const hasHeader = header.some((cell) =>
    [...nameHeaders, "firstname", "first", "lastname", "last", "email", "emailaddress"].includes(cell),
  );
  const dataRows = hasHeader ? rows.slice(1) : rows;
  const nameIndex = hasHeader ? header.findIndex((cell) => nameHeaders.includes(cell)) : -1;
  const firstIndex = hasHeader ? header.findIndex((cell) => cell === "firstname" || cell === "first") : -1;
  const lastIndex = hasHeader ? header.findIndex((cell) => cell === "lastname" || cell === "last") : -1;
  const emailIndex = hasHeader ? header.findIndex((cell) => cell === "email" || cell === "emailaddress") : -1;
  const aliasesIndex = hasHeader ? header.findIndex((cell) => cell === "aliases" || cell === "zoomnames" || cell === "nickname") : -1;

  const students = dataRows
    .map((row, index) => {
      const rawEmail = normalizeEmail(emailIndex >= 0 ? row[emailIndex] ?? "" : row.find((cell) => /@/.test(cell)) ?? "");
      // A cell like "kid@x.org, other@y.org" or "kid@x.org?bcc=..." would add hidden recipients to invites and
      // recap emails; such rows are skipped and counted in the import message.
      const email = isValidAccountEmail(rawEmail) ? rawEmail : "";
      const name =
        nameIndex >= 0
          ? row[nameIndex] ?? ""
          : firstIndex >= 0 || lastIndex >= 0
            ? [row[firstIndex], row[lastIndex]].filter(Boolean).join(" ")
            : // No name column: the first two non-email cells, so "Maya Chen,maya@x.org" never folds the email into the name.
              row
                .filter((cell, cellIndex) => cell && cellIndex !== emailIndex && cellIndex !== aliasesIndex && !cell.includes("@"))
                .slice(0, 2)
                .join(" ");
      const aliases = aliasesIndex >= 0 ? (row[aliasesIndex] ?? "").split(/[;,]/).map((item) => item.trim()).filter(Boolean) : [];
      return makeRosterStudent(name, email, index, aliases);
    })
    .filter((student) => student.name.trim() && student.email.includes("@"));
  return { students, skipped: dataRows.length - students.length };
}

// Re-importing a roster keeps existing students (id, color, account link) so participation,
// attendance and follow-ups keyed by id survive. Match by email first, then by name.
export function mergeImportedRoster(current: Student[], imported: Student[]) {
  const unmatched = new Set(current);
  const take = (matches: (student: Student) => boolean) => {
    const found = [...unmatched].find(matches);
    if (found) unmatched.delete(found);
    return found;
  };
  const byEmail = imported.map((row) => take((student) => normalizeEmail(student.email) === row.email));
  const students = imported.map((row, index) => {
    const existing = byEmail[index] ?? take((student) => student.name.trim().toLowerCase() === row.name.toLowerCase());
    return existing
      ? {
          ...existing,
          name: row.name,
          email: row.email,
          // The old name stays an alias so older transcripts still match and MCP redaction still hides it.
          aliases: uniqueText([
            ...(existing.aliases ?? []),
            ...(row.aliases ?? []),
            ...(existing.name.trim().toLowerCase() !== row.name.trim().toLowerCase() ? [existing.name] : []),
          ]),
          // Same rule as the email input: a new email drops the old account link, so the old account loses access.
          ...(existing.linkedAccountEmail && normalizeEmail(existing.linkedAccountEmail) !== row.email
            ? { linkedAccountEmail: "" }
            : {}),
        }
      : row;
  });
  return { students, removed: unmatched.size };
}

export function csvImportMessage(fileName: string, imported: number, skipped: number, removed: number) {
  const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
  return [
    `Imported ${plural(imported, "student")} from ${fileName}.`,
    skipped ? `Skipped ${plural(skipped, "row")} without a name and email.` : "",
    removed ? `Removed ${plural(removed, "student")} not in the file.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

export function rosterToCsv(students: Student[]) {
  return [
    ["Name", "Email", "Aliases"].map(csvEscape).join(","),
    ...students.map((student) =>
      [student.name, student.email, uniqueText(student.aliases ?? []).join("; ")].map(csvEscape).join(","),
    ),
  ].join("\n");
}

export function downloadTextFile(filename: string, contents: string, type = "text/plain") {
  const blob = new Blob([contents], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  // The macOS app (WKWebView) fetches the blob only after an async download decision, so keep it alive briefly.
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
    link.remove();
  }, 60_000);
}

export function setStudentSubmission(
  session: Session,
  studentId: string,
  status: StudentSubmissionStatus,
  // undefined keeps the stored value; an empty string clears it (a student removing a wrong link).
  note?: string,
  attachmentUrl?: string,
): Session {
  const now = new Date().toISOString();
  const currentSubmissions = session.submissions ?? [];
  const existing = currentSubmissions.find((submission) => submission.studentId === studentId);
  const nextSubmission: StudentSubmission = {
    studentId,
    sessionId: session.id,
    status,
    note: note ?? existing?.note ?? "",
    // Rendered as an href for the teacher, so only http(s) links are kept.
    attachmentUrl: attachmentUrl === undefined ? existing?.attachmentUrl : safeHttpUrl(attachmentUrl) || undefined,
    submittedAt: status === "submitted" ? now : existing?.submittedAt,
    // New work after a review is not reviewed yet.
    reviewedAt: status === "reviewed" ? now : status === "submitted" ? undefined : existing?.reviewedAt,
  };
  const nextStatus: TaskStatus = status === "working" ? "in_progress" : status === "todo" ? "todo" : status;
  return {
    ...session,
    submissions: existing
      ? currentSubmissions.map((submission) =>
          submission.studentId === studentId ? { ...submission, ...nextSubmission } : submission,
        )
      : [...currentSubmissions, nextSubmission],
    followUps: session.followUps.map((followUp) =>
      followUp.studentId === studentId
        ? {
            ...followUp,
            status: nextStatus,
            score: status === "reviewed" ? 100 : status === "submitted" ? Math.max(followUp.score, 90) : followUp.score,
          }
        : followUp,
    ),
  };
}

// Latest check-in or review time in ms; 0 for a submission with neither.
export function submissionActivityAt(submission?: StudentSubmission) {
  return Math.max(0, ...[submission?.submittedAt, submission?.reviewedAt].map((value) => Date.parse(value ?? "") || 0));
}

export function makePublishAudit(session: Session): PublishAuditEntry[] {
  const createdAt = new Date().toISOString();
  const entries: PublishAuditEntry[] = [
    {
      sessionId: session.id,
      type: "class_recap",
      message: `Class recap, ${session.actionItems.length} action items, and ${session.resources.length} resources will be published.`,
      createdAt,
    },
  ];

  session.students.forEach((student) => {
    const diff = previewDiffForStudent(session, student);
    entries.push({
      sessionId: session.id,
      studentId: student.id,
      type: "student_followup",
      message: `${student.name}: ${diff.reasons[0]?.label ?? "Shared class baseline"}; ${diff.sharedTaskCount} shared tasks, ${diff.uniqueTaskCount} personalized tasks.`,
      createdAt,
    });
  });

  return entries;
}

export function previewDiffForStudent(session: Session, student: Student) {
  const followUp = session.followUps.find((item) => item.studentId === student.id);
  const personalEvents = session.participationEvents.filter((event) => event.studentId === student.id && event.approved);
  const personalActions = session.actionItems.filter((item) => item.ownerId === student.id);
  const classActions = session.actionItems.filter((item) => !item.ownerId);
  const attendance = session.attendance[student.id] ?? "present";
  const reasons: Array<{ label: string; detail: string }> = [];

  if (attendance === "absent") {
    reasons.push({
      label: "Missed session",
      detail: "The preview emphasizes catch-up notes because this student was marked absent.",
    });
  } else if (attendance === "late") {
    reasons.push({
      label: "Arrived late",
      detail: "The preview keeps the class recap prominent in case they missed the opening context.",
    });
  }

  personalEvents.slice(0, 3).forEach((event) => {
    reasons.push({
      label: participationLabel(event.type),
      detail: event.text,
    });
  });

  personalActions.forEach((item) => {
    reasons.push({
      label: "Individual action item",
      detail: item.title,
    });
  });

  if (followUp?.reminder) {
    reasons.push({
      label: "Personal reminder",
      detail: followUp.reminder,
    });
  }

  const uniqueTaskCount = Math.max(0, (followUp?.tasks.length ?? 0) - classActions.length);

  if (!reasons.length) {
    reasons.push({
      label: "Shared class baseline",
      detail: "No individual attendance or participation differences were detected, so this student gets the shared recap, tasks, and resources.",
    });
  }

  return {
    followUp,
    personalEvents,
    reasons,
    sharedTaskCount: classActions.length,
    uniqueTaskCount,
  };
}

export function unresolvedBlockingImportWarnings(session: Session) {
  return (session.importWarnings ?? []).filter((warning) => warning.severity === "blocking" && !warning.reviewed);
}

export function isFollowUpDone(status?: string) {
  return status === "submitted" || status === "reviewed" || status === "complete";
}
