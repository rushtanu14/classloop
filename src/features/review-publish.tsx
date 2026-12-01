import type {
  ActionItem,
  AttendanceStatus,
  DeliveryLog,
  ImportQualityWarning,
  ParticipationEvent,
  ParticipationType,
  Resource,
  Session,
  Student,
  StudentFollowUp,
  TaskStatus,
  UnmatchedParticipant,
} from "../types";
import { absentCatchUpNote, absentCatchUpTask, extractTranscriptSpeakers, presentCatchUpNote } from "../data";
import { type Dispatch, type SetStateAction, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  CircleAlert,
  ClipboardCheck,
  Eye,
  FileText,
  GraduationCap,
  Link2,
  Link as LinkIcon,
  ListChecks,
  Mail,
  Save,
  Send,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  UserPlus,
  Users,
} from "lucide-react";
import { FilestackResourceUpload } from "../components/FilestackResourceUpload";
import { type FreeLearningResource, FreeResourceSearch } from "../components/FreeResourceSearch";
import { cloudRequest, getCloudSession } from "../cloud";
import {
  attendanceLabel,
  makePublishAudit,
  makeRosterStudent,
  participationLabel,
  previewDiffForStudent,
  rosterAvatarColors,
  studentAccessEmails,
  studentById,
  unresolvedBlockingImportWarnings,
} from "../app/session";
import { formatDate, localDayKey, normalizeEmail, uniqueText } from "../app/utils";
import { Avatar, EmptyState, InlineEmpty, moveTabFocusWithArrows, Panel, StatusPill } from "../app/ui";
import { RosterManager, StructuredTranscriptPanel, StudentVisibleEditor } from "../app/shared-panels";
import { filestackResourceUploadsEnabled } from "../app/persistence";
import { navigate } from "../app/routing";

type IntegrationStatus = {
  email: {
    configured: boolean;
    provider: string;
    reason?: string;
  };
};

type EmailDeliveryResult = {
  provider: string;
  sentAt: string;
  recipients: string[];
  skipped: string[];
  failed: string[];
};

function studentEmailRecipients(session: Session) {
  return session.students
    .map((student) => studentAccessEmails(student)[0] ?? "")
    .filter((email) => email && !email.endsWith("@classloop.local"));
}

function studentsWithoutDeliverableEmail(session: Session) {
  return session.students
    .filter((student) => {
      const email = studentAccessEmails(student)[0] ?? "";
      return !email || email.endsWith("@classloop.local");
    })
    .map((student) => student.name);
}

function undeliveredEmailRecipients(session: Session) {
  const delivered = new Set(session.emailDelivery?.recipients ?? []);
  return studentEmailRecipients(session).filter((email) => !delivered.has(email));
}

function markSessionEmailsSent(session: Session, result: EmailDeliveryResult): Session {
  // Recipients accumulate across sends; delivery is complete only when no deliverable student is left.
  const recipients = uniqueText([...(session.emailDelivery?.recipients ?? []), ...result.recipients].map(normalizeEmail));
  return {
    ...session,
    emailDelivery: {
      status: studentEmailRecipients(session).every((email) => recipients.includes(email)) ? "sent" : "not_sent",
      sentAt: result.sentAt,
      provider: "email",
      recipients,
      skipped: result.skipped,
      failed: result.failed,
    },
    deliveryLogs: [
      makeDeliveryLog({
        provider: "email",
        target: "Student recap email",
        status: result.failed.length ? "failed" : "sent",
        message: result.failed.length
          ? `Sent ${result.recipients.length}; failed ${result.failed.length}.`
          : `Sent recap emails to ${result.recipients.length} student${result.recipients.length === 1 ? "" : "s"}.`,
        recipientCount: result.recipients.length,
        createdAt: result.sentAt,
      }),
      ...(session.deliveryLogs ?? []),
    ].slice(0, 500), // the cloud schema's cap; a longer list would block every later cloud save
  };
}

function makeDeliveryLog({
  provider,
  target,
  status,
  message,
  recipientCount,
  createdAt = new Date().toISOString(),
}: {
  provider: DeliveryLog["provider"];
  target: string;
  status: DeliveryLog["status"];
  message: string;
  recipientCount?: number;
  createdAt?: string;
}): DeliveryLog {
  return {
    id: `delivery-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    provider,
    target,
    status,
    message,
    recipientCount,
    createdAt,
  };
}

async function apiJson<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options?.headers ?? {}),
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `Request failed with status ${response.status}.`);
  }
  return data as T;
}

function blankFollowUpForStudent(student: Student, session: Session): StudentFollowUp {
  const dueDate = session.actionItems[0]?.dueDate ?? localDayKey();
  return {
    studentId: student.id,
    reminder: `Review ${session.title} and complete the assigned follow-up.`,
    catchUp: "You were added to this session roster. Use the recap, resources, and tasks to stay current.",
    tasks: session.actionItems[0]?.title ? [session.actionItems[0].title] : ["Review the session recap"],
    dueDate,
    status: "todo",
    score: 60,
  };
}

function syncSessionRoster(session: Session, students: Student[]): Session {
  // Runs on every keystroke: keep names as typed and never drop a row mid-edit (only Remove deletes).
  const normalizedStudents = students
    .map((student, index) => ({
      ...student,
      email: normalizeEmail(student.email),
      avatarColor: student.avatarColor || rosterAvatarColors[index % rosterAvatarColors.length],
      aliases: uniqueText(student.aliases ?? []),
    }));
  const studentIds = new Set(normalizedStudents.map((student) => student.id));
  const nextAttendance = normalizedStudents.reduce<Record<string, AttendanceStatus>>((acc, student) => {
    acc[student.id] = session.attendance[student.id] ?? "present";
    return acc;
  }, {});
  const nextFollowUps = normalizedStudents.map(
    (student) => session.followUps.find((followUp) => followUp.studentId === student.id) ?? blankFollowUpForStudent(student, session),
  );
  const nextSubmissions = normalizedStudents.map((student) => {
    const existing = (session.submissions ?? []).find((submission) => submission.studentId === student.id);
    return (
      existing ?? {
        studentId: student.id,
        sessionId: session.id,
        status: "todo" as const,
        note: "",
      }
    );
  });
  return {
    ...session,
    students: normalizedStudents,
    attendance: nextAttendance,
    followUps: nextFollowUps,
    submissions: nextSubmissions,
    actionItems: session.actionItems.filter((item) => !item.ownerId || studentIds.has(item.ownerId)),
    participationEvents: session.participationEvents.filter((event) => studentIds.has(event.studentId)),
  };
}

function participationTypeFromText(text: string): ParticipationType {
  if (text.includes("?")) return "asked_question";
  if (/(because|so|should|equals|answer|i think|we can|it is|therefore)/i.test(text)) return "answered_question";
  return "chat";
}

function participantEventsFor(session: Session, participantName: string, studentId: string) {
  const suffix = Date.now().toString(36);
  const existingTexts = new Set(session.participationEvents.map((event) => `${event.studentId}:${event.text}`));
  // Speakers come from the transcript only, matching the import parser; notes are teacher text, not turns.
  return extractTranscriptSpeakers(session.transcript)
    .filter((line) => line.speaker.trim().toLowerCase() === participantName.trim().toLowerCase())
    .slice(0, 3)
    .map((line, index): ParticipationEvent => {
      const type = participationTypeFromText(line.text);
      const text =
        type === "asked_question"
          ? `Asked: ${line.text}`
          : type === "answered_question"
            ? `Contributed: ${line.text}`
            : `Shared: ${line.text}`;
      return {
        id: `p-${studentId}-linked-${index}-${suffix}`,
        studentId,
        type,
        text,
        confidence: 0.84,
        approved: !existingTexts.has(`${studentId}:${text}`),
        sourceLine: line.line,
      };
    })
    .filter((event) => event.approved);
}

function resolveParticipant(session: Session, participant: UnmatchedParticipant, mode: "add" | "link", studentId?: string): Session {
  const students =
    mode === "add"
      ? [
          ...session.students,
          makeRosterStudent(participant.name, "", session.students.length, [participant.name]),
        ]
      : session.students.map((student) =>
          student.id === studentId
            ? { ...student, aliases: uniqueText([...(student.aliases ?? []), participant.name]) }
            : student,
        );
  const targetStudent = mode === "add" ? students[students.length - 1] : students.find((student) => student.id === studentId);
  if (!targetStudent) return session;
  const synced = syncSessionRoster(session, students);
  const nextEvents = participantEventsFor(synced, participant.name, targetStudent.id);
  const currentFollowUp = synced.followUps.find((followUp) => followUp.studentId === targetStudent.id);
  return {
    ...synced,
    participationEvents: [...synced.participationEvents, ...nextEvents],
    followUps: synced.followUps.map((followUp) =>
      followUp.studentId === targetStudent.id
        ? {
            ...followUp,
            catchUp:
              currentFollowUp?.catchUp && currentFollowUp.catchUp !== "You were added to this session roster. Use the recap, resources, and tasks to stay current."
                ? currentFollowUp.catchUp
                : "ClassLoop matched this transcript speaker to the roster and connected their participation to this dashboard.",
            score: Math.max(followUp.score, nextEvents.length ? 72 : followUp.score),
          }
        : followUp,
    ),
    unmatchedParticipants: (synced.unmatchedParticipants ?? []).filter((item) => item.name !== participant.name),
    transcriptAliases: {
      ...(synced.transcriptAliases ?? {}),
      [participant.name]: targetStudent.id,
    },
  };
}

export function ReviewDraft({
  draft,
  setDraft,
  ownerEmail,
  studentAccountEmails,
}: {
  draft: Session | null;
  setDraft: Dispatch<SetStateAction<Session | null>>;
  ownerEmail: string;
  studentAccountEmails: string[];
}) {
  const [saveMessage, setSaveMessage] = useState("");
  const [activeReviewTab, setActiveReviewTab] = useState<"roster" | "recap" | "transcript" | "followup">("roster");

  if (!draft) {
    return (
      <EmptyState
        icon={Sparkles}
        title="No draft yet"
        detail="Import the sample geometry transcript to generate your review page."
        action="Create new session"
        onAction={() => navigate("new-session")}
      />
    );
  }

  // Functional and id-guarded: a late async caller (resource upload) must neither drop edits made meanwhile
  // nor bring back a draft that was published or replaced.
  const update = (changes: Partial<Session>) =>
    setDraft((current) => (current && current.id === draft.id ? { ...current, ...changes } : current));

  const updateAction = (id: string, changes: Partial<ActionItem>) => {
    update({ actionItems: draft.actionItems.map((item) => (item.id === id ? { ...item, ...changes } : item)) });
  };

  const updateResource = (id: string, changes: Partial<Resource>) => {
    update({ resources: draft.resources.map((resource) => (resource.id === id ? { ...resource, ...changes } : resource)) });
  };

  const addFreeResource = (resource: FreeLearningResource) => {
    if (draft.resources.some((existing) => existing.url === resource.url)) return;
    update({
      resources: [
        ...draft.resources,
        {
          id: `res-free-${Date.now().toString(36)}-${resource.id.replace(/[^a-z0-9]+/gi, "-").slice(0, 32)}`,
          title: resource.title,
          url: resource.url,
          type: "link",
          relatedTopic: resource.topic,
        },
      ],
    });
  };

  const addUploadedResource = (resource: Omit<Resource, "id">) => {
    // Runs after the upload and scan finish, so append to the draft as it is now, not as it was at file pick.
    const draftId = draft.id;
    setDraft((current) =>
      !current || current.id !== draftId || current.resources.some((existing) => existing.url === resource.url)
        ? current
        : {
            ...current,
            resources: [...current.resources, { ...resource, id: `res-upload-${Date.now().toString(36)}` }],
          },
    );
  };

  const updateFollowUp = (studentId: string, changes: Partial<StudentFollowUp>) => {
    update({
      followUps: draft.followUps.map((followUp) =>
        followUp.studentId === studentId ? { ...followUp, ...changes } : followUp,
      ),
    });
  };

  const updateParticipation = (id: string, changes: Partial<ParticipationEvent>) => {
    update({
      participationEvents: draft.participationEvents.map((event) => (event.id === id ? { ...event, ...changes } : event)),
    });
  };

  const updateRoster = (students: Student[]) => setDraft(syncSessionRoster(draft, students));

  const updateAttendance = (studentId: string, status: AttendanceStatus) => {
    const changes: Partial<Session> = { attendance: { ...draft.attendance, [studentId]: status } };
    const nowAbsent = status === "absent";
    if (nowAbsent !== (draft.attendance[studentId] === "absent")) {
      // Swap the generated catch-up note and recap task only while the teacher has not rewritten the note.
      const generatedNote = nowAbsent ? presentCatchUpNote : absentCatchUpNote;
      changes.followUps = draft.followUps.map((followUp) =>
        followUp.studentId !== studentId || followUp.catchUp !== generatedNote
          ? followUp
          : {
              ...followUp,
              catchUp: nowAbsent ? absentCatchUpNote : presentCatchUpNote,
              tasks: nowAbsent
                ? uniqueText([absentCatchUpTask, ...followUp.tasks])
                : followUp.tasks.filter((task) => task !== absentCatchUpTask),
            },
      );
      if (!nowAbsent) {
        changes.participationEvents = draft.participationEvents.filter(
          (event) => !(event.type === "absent" && event.id.startsWith(`p-${studentId}-absent-`)),
        );
      }
    }
    update(changes);
  };

  const reviewImportWarning = (warningId: string) => {
    setDraft(markImportWarningReviewed(draft, warningId));
  };

  const resolveUnmatchedParticipant = (participant: UnmatchedParticipant, mode: "add" | "link", studentId?: string) => {
    setDraft(resolveParticipant(draft, participant, mode, studentId));
  };

  const saveDraft = () => {
    setDraft({ ...draft });
    setSaveMessage("Draft saved.");
    window.setTimeout(() => setSaveMessage(""), 1800);
  };

  return (
    <div className="page-stack review-page">
      <section className="review-banner">
        <div>
          <span className="eyebrow">Teacher control center</span>
          <h2>Edit the draft before publishing.</h2>
          <p>
            Student dashboards stay private until you approve the recap, assignments, resources, and participation
            labels.
          </p>
        </div>
        <div className="review-actions">
          <button className="ghost-button" onClick={saveDraft}>
            <Save size={17} />
            {saveMessage || "Save draft"}
          </button>
          <button className="primary-button" onClick={() => navigate("publish-preview")}>
            <Send size={17} />
            Preview and publish
          </button>
        </div>
      </section>

      <Panel title="Teacher review" icon={FileText}>
        <div className="review-tabs" role="tablist" aria-label="Review sections" onKeyDown={moveTabFocusWithArrows}>
          <button
            type="button"
            role="tab"
            id="review-tab-roster"
            aria-controls="review-tabpanel"
            aria-selected={activeReviewTab === "roster"}
            className={activeReviewTab === "roster" ? "ghost-button active" : "ghost-button"}
            onClick={() => setActiveReviewTab("roster")}
          >
            Roster & matching
          </button>
          <button
            type="button"
            role="tab"
            id="review-tab-recap"
            aria-controls="review-tabpanel"
            aria-selected={activeReviewTab === "recap"}
            className={activeReviewTab === "recap" ? "ghost-button active" : "ghost-button"}
            onClick={() => setActiveReviewTab("recap")}
          >
            Class recap
          </button>
          <button
            type="button"
            role="tab"
            id="review-tab-transcript"
            aria-controls="review-tabpanel"
            aria-selected={activeReviewTab === "transcript"}
            className={activeReviewTab === "transcript" ? "ghost-button active" : "ghost-button"}
            onClick={() => setActiveReviewTab("transcript")}
          >
            Transcript
          </button>
          <button
            type="button"
            role="tab"
            id="review-tab-followup"
            aria-controls="review-tabpanel"
            aria-selected={activeReviewTab === "followup"}
            className={activeReviewTab === "followup" ? "ghost-button active" : "ghost-button"}
            onClick={() => setActiveReviewTab("followup")}
          >
            Follow-up
          </button>
        </div>
      </Panel>

      <ImportQualityPanel warnings={draft.importWarnings ?? []} onReview={reviewImportWarning} />

      {activeReviewTab === "roster" && (
        <section className="content-grid align-start" role="tabpanel" id="review-tabpanel" aria-labelledby="review-tab-roster">
          <ParticipantResolutionPanel
            participants={draft.unmatchedParticipants ?? []}
            students={draft.students}
            onResolve={resolveUnmatchedParticipant}
          />
          <RosterManager
            students={draft.students}
            attendance={draft.attendance}
            studentAccountEmails={studentAccountEmails}
            sessionTitle={draft.title}
            onStudentsChange={updateRoster}
            onAttendanceChange={updateAttendance}
          />
        </section>
      )}

      {activeReviewTab === "recap" && (
        <section className="content-grid align-start" role="tabpanel" id="review-tabpanel" aria-labelledby="review-tab-recap">
          <Panel title="Class recap" icon={FileText}>
            <label className="field compact">
              <span>Approved recap</span>
              <textarea value={draft.recap} onChange={(event) => update({ recap: event.target.value })} />
            </label>
            <div className="question-list">
              {draft.essentialQuestions.map((question, index) => (
                <label key={index} className="field compact">
                  <span>Essential question {index + 1}</span>
                  <input
                    value={question}
                    onChange={(event) => {
                      const next = [...draft.essentialQuestions];
                      next[index] = event.target.value;
                      update({ essentialQuestions: next });
                    }}
                  />
                </label>
              ))}
            </div>
          </Panel>
        </section>
      )}

      {activeReviewTab === "transcript" && (
        <section className="content-grid align-start" role="tabpanel" id="review-tabpanel" aria-labelledby="review-tab-transcript">
          <StructuredTranscriptPanel
            transcript={draft.structuredTranscript}
            emptyDetail="Paste or upload a transcript to keep a cleaned, speaker-labeled meeting transcript."
          />
        </section>
      )}

      {activeReviewTab === "followup" && (
        <section className="content-grid align-start" role="tabpanel" id="review-tabpanel" aria-labelledby="review-tab-followup">
          <Panel title="Action items" icon={ListChecks}>
            <div className="editable-stack">
              {draft.actionItems.map((item) => (
                <div key={item.id} className="editable-item">
                  <input
                    aria-label="Action item title"
                    value={item.title}
                    onChange={(event) => updateAction(item.id, { title: event.target.value })}
                  />
                  <textarea
                    aria-label={`Description for ${item.title}`}
                    value={item.description}
                    onChange={(event) => updateAction(item.id, { description: event.target.value })}
                  />
                  <div className="inline-fields">
                    <input
                      type="date"
                      aria-label={`Due date for ${item.title}`}
                      value={item.dueDate}
                      onChange={(event) => updateAction(item.id, { dueDate: event.target.value })}
                    />
                    <select
                      aria-label={`Status for ${item.title}`}
                      value={item.status}
                      onChange={(event) => updateAction(item.id, { status: event.target.value as TaskStatus })}
                    >
                      <option value="todo">To do</option>
                      <option value="in_progress">In progress</option>
                      <option value="complete">Complete</option>
                      <option value="overdue">Overdue</option>
                    </select>
                  </div>
                  <small>{item.source}</small>
                </div>
              ))}
            </div>
          </Panel>

          <Panel title="Resources" icon={LinkIcon}>
            {filestackResourceUploadsEnabled && (
              <FilestackResourceUpload ownerEmail={ownerEmail} onAdd={addUploadedResource} />
            )}
            <FreeResourceSearch
              existingUrls={draft.resources.map((resource) => resource.url)}
              onAdd={addFreeResource}
            />
            <div className="editable-stack">
              {draft.resources.map((resource) => (
                <div key={resource.id} className="editable-item">
                  <input
                    aria-label="Resource title"
                    value={resource.title}
                    onChange={(event) => updateResource(resource.id, { title: event.target.value })}
                  />
                  <input
                    aria-label={`URL for ${resource.title}`}
                    value={resource.url}
                    onChange={(event) => updateResource(resource.id, { url: event.target.value })}
                  />
                  <input
                    aria-label={`Related topic for ${resource.title}`}
                    value={resource.relatedTopic}
                    onChange={(event) => updateResource(resource.id, { relatedTopic: event.target.value })}
                  />
                </div>
              ))}
            </div>
          </Panel>

          <Panel title="Student-specific follow-ups" icon={Users}>
            <div className="followup-grid">
              {draft.followUps.map((followUp) => {
                const student = studentById(followUp.studentId, draft.students);
                return (
                  <article key={followUp.studentId} className="followup-card">
                    <div className="student-line">
                      <Avatar student={student} />
                      <div>
                        <strong>{student.name}</strong>
                        <small>{attendanceLabel(draft.attendance[student.id] ?? "present")}</small>
                      </div>
                      <StatusPill status={followUp.status} />
                    </div>
                    <label className="field compact">
                      <span>Personal reminder</span>
                      <textarea
                        value={followUp.reminder}
                        onChange={(event) => updateFollowUp(followUp.studentId, { reminder: event.target.value })}
                      />
                    </label>
                    <label className="field compact">
                      <span>Catch-up note</span>
                      <textarea
                        value={followUp.catchUp}
                        onChange={(event) => updateFollowUp(followUp.studentId, { catchUp: event.target.value })}
                      />
                    </label>
                    <div className="inline-fields">
                      <input
                        type="date"
                        aria-label={`Due date for ${student.name}`}
                        value={followUp.dueDate}
                        onChange={(event) => updateFollowUp(followUp.studentId, { dueDate: event.target.value })}
                      />
                      <select
                        aria-label={`Status for ${student.name}`}
                        value={followUp.status}
                        onChange={(event) => updateFollowUp(followUp.studentId, { status: event.target.value as TaskStatus })}
                      >
                        <option value="todo">To do</option>
                        <option value="in_progress">In progress</option>
                        <option value="submitted">Submitted</option>
                        <option value="reviewed">Reviewed</option>
                        <option value="complete">Complete</option>
                        <option value="overdue">Overdue</option>
                      </select>
                    </div>
                  </article>
                );
              })}
            </div>
          </Panel>

          <Panel title="Participation signals" icon={SlidersHorizontal}>
            <div className="signal-list">
              {draft.participationEvents.map((event) => (
                <div key={event.id} className="signal-row">
                  <label className="switch">
                    <input
                      type="checkbox"
                      aria-label={`Approve ${participationLabel(event.type).toLowerCase()} signal for ${studentById(event.studentId, draft.students).name}`}
                      checked={event.approved}
                      onChange={(inputEvent) => updateParticipation(event.id, { approved: inputEvent.target.checked })}
                    />
                    <span />
                  </label>
                  <div>
                    <strong>
                      {studentById(event.studentId, draft.students).name} · {participationLabel(event.type)}
                    </strong>
                    <input
                      aria-label={`Signal text for ${studentById(event.studentId, draft.students).name}`}
                      value={event.text}
                      onChange={(inputEvent) => updateParticipation(event.id, { text: inputEvent.target.value })}
                    />
                    <small>
                      {Math.round(event.confidence * 100)}% confidence
                      {event.reviewRequired ? " · review required" : ""}
                    </small>
                    {event.sourceLine && <small>Source: {event.sourceLine}</small>}
                  </div>
                </div>
              ))}
            </div>
          </Panel>
        </section>
      )}
    </div>
  );
}

function ParticipantResolutionPanel({
  participants,
  students,
  onResolve,
}: {
  participants: UnmatchedParticipant[];
  students: Student[];
  onResolve: (participant: UnmatchedParticipant, mode: "add" | "link", studentId?: string) => void;
}) {
  const [selectedLinks, setSelectedLinks] = useState<Record<string, string>>({});

  if (!participants.length) {
    return (
      <Panel title="Transcript speaker matching" icon={Link2}>
        <div className="inline-empty compact-empty">
          <span>
            <CheckCircle2 size={20} />
          </span>
          <div>
            <strong>All transcript speakers match the roster</strong>
            <p>When a Zoom display name does not match a student, ClassLoop will pause here before using it.</p>
          </div>
        </div>
      </Panel>
    );
  }

  return (
    <Panel title="Resolve transcript speakers" icon={Link2}>
      <div className="participant-stack">
        {participants.map((participant) => {
          // No fallback to the first roster student: one click must never link a stranger's lines to someone.
          const preferredStudentId = selectedLinks[participant.name] ?? participant.suggestedStudentId ?? "";
          const selectedStudentId = students.some((student) => student.id === preferredStudentId) ? preferredStudentId : "";
          return (
            <article key={participant.name} className="participant-card">
              <div>
                <span className="eyebrow">Zoom name found</span>
                <h4>{participant.name}</h4>
                <p>
                  Add to roster creates one new student for this speaker only. Link name attaches this Zoom display name to
                  an existing roster student for future sessions.
                </p>
                {participant.lines[0] && <small>{participant.lines[0]}</small>}
              </div>
              <div className="participant-actions">
                <button className="ghost-button" type="button" onClick={() => onResolve(participant, "add")}>
                  <UserPlus size={17} />
                  Add to roster
                </button>
                <div className="link-student-control">
                  <select
                    aria-label={`Roster student to link with ${participant.name}`}
                    value={selectedStudentId}
                    onChange={(event) =>
                      setSelectedLinks((current) => ({ ...current, [participant.name]: event.target.value }))
                    }
                  >
                    <option value="" disabled>
                      Choose a student
                    </option>
                    {students.map((student) => (
                      <option key={student.id} value={student.id}>
                        {student.name}
                      </option>
                    ))}
                  </select>
                  <button
                    className="primary-button"
                    type="button"
                    onClick={() => onResolve(participant, "link", selectedStudentId)}
                    disabled={!selectedStudentId}
                  >
                    <Link2 size={17} />
                    Link name
                  </button>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </Panel>
  );
}

function markImportWarningReviewed(session: Session, warningId: string) {
  return {
    ...session,
    importWarnings: (session.importWarnings ?? []).map((warning) =>
      warning.id === warningId ? { ...warning, reviewed: true } : warning,
    ),
  };
}

function ImportQualityPanel({
  warnings,
  onReview,
}: {
  warnings: ImportQualityWarning[];
  onReview?: (warningId: string) => void;
}) {
  if (!warnings.length) return null;
  const blockingCount = warnings.filter((warning) => warning.severity === "blocking" && !warning.reviewed).length;
  return (
    <Panel title="Import quality review" icon={AlertTriangle}>
      <div className="import-warning-list">
        {blockingCount > 0 && (
          <div className="inline-empty compact-empty import-warning-summary">
            <span>
              <CircleAlert size={20} />
            </span>
            <div>
              <strong>Publish is paused until these warnings are reviewed</strong>
              <p>Use source lines, roster matching, and participation toggles before making student dashboards visible.</p>
            </div>
          </div>
        )}
        {warnings.map((warning) => (
          <article key={warning.id} className={`import-warning-card ${warning.severity}`}>
            <div>
              <span className="eyebrow">{warning.severity === "blocking" ? "Review required" : warning.severity}</span>
              <strong>{warning.title}</strong>
              <p>{warning.message}</p>
              <small>{warning.source}</small>
            </div>
            {onReview && warning.severity === "blocking" && (
              <button className={warning.reviewed ? "ghost-button" : "primary-button"} type="button" onClick={() => onReview(warning.id)}>
                <CheckCircle2 size={17} />
                {warning.reviewed ? "Reviewed" : "Mark reviewed"}
              </button>
            )}
          </article>
        ))}
      </div>
    </Panel>
  );
}

// Session ids with a recap send in progress. Module-level so leaving and reopening the page mid-send
// cannot enable the button and mail every student twice.
const recapEmailSendsInFlight = new Set<string>();

export function PublishPreview({
  draft,
  ownerEmail,
  selectedStudentId,
  setSelectedStudentId,
  setDraft,
  updateSession,
  publishDraft,
}: {
  draft: Session | null;
  ownerEmail: string;
  selectedStudentId: string;
  setSelectedStudentId: (id: string) => void;
  setDraft: React.Dispatch<React.SetStateAction<Session | null>>;
  updateSession: (sessionId: string, updater: (session: Session) => Session) => void;
  publishDraft: (sessionOverride?: Session) => void;
}) {
  const [integrationStatus, setIntegrationStatus] = useState<IntegrationStatus | null>(null);
  const [deliveryMessage, setDeliveryMessage] = useState("");
  const [integrationMessage, setIntegrationMessage] = useState("");
  const [isSendingEmail, setIsSendingEmail] = useState(false);
  const [selectedEmailRecipients, setSelectedEmailRecipients] = useState<string[]>([]);
  const [magicLinksEnabled, setMagicLinksEnabled] = useState(false);
  const loadIntegrationStatus = async () => {
    try {
      // Desktop shells report hosted email as ready only for requests that carry the token a send would carry.
      const cloudSession = await getCloudSession();
      const status =
        cloudSession && normalizeEmail(cloudSession.user.email ?? "") === normalizeEmail(ownerEmail)
          ? await cloudRequest<IntegrationStatus>("/api/integrations/status", {}, ownerEmail)
          : await apiJson<IntegrationStatus>("/api/integrations/status");
      setIntegrationStatus(status);
      setIntegrationMessage("");
    } catch (error) {
      setIntegrationMessage(error instanceof Error ? error.message : "Unable to load integration status.");
    }
  };

  useEffect(() => {
    loadIntegrationStatus();
  }, []);

  useEffect(() => {
    if (!draft) return;
    setSelectedEmailRecipients(undeliveredEmailRecipients(draft));
  }, [draft?.id]);

  if (!draft) {
    return (
      <EmptyState
        icon={Eye}
        title="No draft to preview"
        detail="Generate a draft first, then preview exactly what students will receive."
        action="Back to review"
        onAction={() => navigate("review")}
      />
    );
  }

  const activeStudentId = draft.students.some((student) => student.id === selectedStudentId)
    ? selectedStudentId
    : draft.students[0]?.id ?? selectedStudentId;
  const student = studentById(activeStudentId, draft.students);
  const followUp = draft.followUps.find((item) => item.studentId === activeStudentId);
  const selectedPreviewDiff = previewDiffForStudent(draft, student);
  const delivery = draft.emailDelivery ?? { status: "not_sent" as const, recipients: [], skipped: [] };
  const undeliveredEmails = undeliveredEmailRecipients(draft);
  // Sent only when every deliverable student has it, so subset sends and partial failures can be finished later.
  const emailSent = delivery.recipients.length > 0 && undeliveredEmails.length === 0;
  const isPublished = draft.status === "published";
  const emailRecipientOptions = draft.students
    .map((studentItem) => ({
      student: studentItem,
      email: studentAccessEmails(studentItem)[0] ?? "",
    }))
    .filter((option) => undeliveredEmails.includes(option.email));
  const recipientCount = selectedEmailRecipients.length;
  const sendInFlight = isSendingEmail || recapEmailSendsInFlight.has(draft.id);
  const currentPublishAudit = draft.publishAudit ?? makePublishAudit(draft);
  const blockingImportWarnings = unresolvedBlockingImportWarnings(draft);
  const updateDraft = (updater: (session: Session) => Session) => setDraft(updater(draft));
  const toggleEmailRecipient = (email: string, enabled: boolean) => {
    setSelectedEmailRecipients((current) =>
      enabled ? uniqueText([...current, email]) : current.filter((recipient) => recipient !== email),
    );
  };
  const sendStudentEmails = async () => {
    if (emailSent || recipientCount === 0 || sendInFlight) return;
    if (!isPublished) {
      setDeliveryMessage("Publish the session before sending recap emails.");
      return;
    }
    const sendingSessionId = draft.id;
    recapEmailSendsInFlight.add(sendingSessionId);
    setIsSendingEmail(true);
    setDeliveryMessage("");
    try {
      // Hosted delivery mails the session in this request (the email never uses the transcript), so a send never
      // depends on cloud sync or on the whole workspace fitting in one cloud row. Electron's own SMTP reads its file.
      const { transcript: _transcript, structuredTranscript: _structuredTranscript, ...recapSession } = draft;
      const request = {
        method: "POST",
        body: JSON.stringify({
          session: recapSession,
          recipients: selectedEmailRecipients,
          includeAccessInstructions: magicLinksEnabled,
        }),
      };
      const cloudSession = await getCloudSession();
      const matchingCloudSession =
        cloudSession &&
        normalizeEmail(cloudSession.user.email ?? "") === normalizeEmail(ownerEmail);
      const result = matchingCloudSession
        ? await cloudRequest<EmailDeliveryResult>("/api/email/send-recaps", request, ownerEmail)
        : await apiJson<EmailDeliveryResult>("/api/email/send-recaps", request);
      updateSession(draft.id, (current) => markSessionEmailsSent(current, result));
      setSelectedEmailRecipients((current) => current.filter((email) => !result.recipients.includes(email)));
      setDeliveryMessage(
        `Sent recap emails to ${result.recipients.length} student${result.recipients.length === 1 ? "" : "s"}.${
          result.failed.length ? ` ${result.failed.length} failed and stay selected so you can retry.` : ""
        }`,
      );
    } catch (error) {
      const status = (error as { status?: unknown } | null)?.status;
      // No answer (timeout, dropped connection, gateway timeout): the server may have sent some emails before it stopped.
      if (status === 0 || status === 504 || error instanceof TypeError) {
        setSelectedEmailRecipients([]);
        setDeliveryMessage(
          "ClassLoop lost contact before delivery finished, so some recap emails may already have been sent. Check with students before selecting anyone to send again.",
        );
      } else {
        setDeliveryMessage(error instanceof Error ? error.message : "Unable to send recap emails.");
      }
    } finally {
      recapEmailSendsInFlight.delete(sendingSessionId);
      setIsSendingEmail(false);
    }
  };
  return (
    <div className="page-stack publish-preview-page">
      <section className="review-banner">
        <div>
          <span className="eyebrow">Publish preview</span>
          <h2>Review the student view before anything goes live.</h2>
          <p>
            Pick a student, scan the recap, tasks, resources, and check-in state, then publish when the student-facing
            version looks right.
          </p>
        </div>
        <div className="review-actions publish-actions">
          <button className="ghost-button" onClick={() => navigate("review")}>
            <Settings2 size={17} />
            Edit session
          </button>
          <button className="ghost-button" onClick={() => navigate("dashboard")}>
            <Save size={17} />
            Save and close
          </button>
          <button className="primary-button" onClick={() => publishDraft()} disabled={blockingImportWarnings.length > 0}>
            <Send size={17} />
            {blockingImportWarnings.length ? "Review warnings first" : "Publish to students"}
          </button>
        </div>
      </section>

      <ImportQualityPanel warnings={draft.importWarnings ?? []} onReview={(warningId) => updateDraft((current) => markImportWarningReviewed(current, warningId))} />

      <section className="content-grid two-columns align-start">
        <Panel title="One-click student delivery" icon={Mail}>
          <div className="delivery-card">
            <div>
              <strong>{emailSent ? "Recaps sent" : "Send recap and action items"}</strong>
              <p>
                {emailSent
                  ? `Sent to ${delivery.recipients.length} student${delivery.recipients.length === 1 ? "" : "s"}${delivery.sentAt ? ` on ${formatDate(delivery.sentAt)}` : ""}.`
                  : isPublished
                    ? `${recipientCount} student${recipientCount === 1 ? "" : "s"} ${recipientCount === 1 ? "has" : "have"} deliverable roster or linked account emails.`
                    : "Publish the session first, then send the approved recap and action items."}
              </p>
              {!emailSent && integrationStatus?.email?.configured && (
                <small>{integrationStatus.email.provider} is ready. Sender details stay private on the server.</small>
              )}
              {!emailSent && integrationStatus && !integrationStatus.email?.configured && (
                <small>
                  {integrationStatus.email?.reason ?? "Email delivery is not available right now."} Export or print the
                  recap instead.
                </small>
              )}
              {!emailSent && (
                <div className="integration-checkbox-list" role="group" aria-label="Email recap recipients">
                  {emailRecipientOptions.map(({ student: recipientStudent, email }) => (
                    <label key={recipientStudent.id} className="switch-row">
                      <input
                        type="checkbox"
                        checked={selectedEmailRecipients.includes(email)}
                        onChange={(event) => toggleEmailRecipient(email, event.target.checked)}
                      />
                      <span>
                        <strong>{recipientStudent.name}</strong>
                        <small>{email}</small>
                      </span>
                    </label>
                  ))}
                </div>
              )}
              {!emailSent && (
                <label className="switch-row">
                  <input
                    type="checkbox"
                    checked={magicLinksEnabled}
                    onChange={(event) => setMagicLinksEnabled(event.target.checked)}
                  />
                  <span>
                    <strong>Include student sign-in instructions</strong>
                    <small>
                      Recap emails can include the roster email and sign-in steps. Published follow-ups open in the student
                      portal on devices signed in to this ClassLoop workspace; students cannot see them from their own
                      devices yet.
                    </small>
                  </span>
                </label>
              )}
              {magicLinksEnabled && (
                <div className="magic-link-preview-list" role="group" aria-label="Student access instruction preview">
                  <strong>Access instructions will be added for {recipientCount} recipients.</strong>
                  <small>
                    {integrationStatus?.email?.configured
                      ? "Recap email delivery is available. ClassLoop will include student access instructions when the account supports them."
                      : "Email delivery is not available right now, so this is a preview."}
                  </small>
                </div>
              )}
              {!emailSent && delivery.recipients.length > 0 && (
                <small>
                  Already sent to {delivery.recipients.length} student{delivery.recipients.length === 1 ? "" : "s"}.
                </small>
              )}
              {delivery.skipped.length > 0 && <small>Skipped: {delivery.skipped.join(", ")}</small>}
              {delivery.failed?.length ? <small>Failed: {delivery.failed.join("; ")}</small> : null}
              {studentsWithoutDeliverableEmail(draft).length > 0 && (
                <small>No deliverable email: {studentsWithoutDeliverableEmail(draft).join(", ")}</small>
              )}
              {deliveryMessage && <small>{deliveryMessage}</small>}
              {integrationMessage && <small>{integrationMessage}</small>}
            </div>
            <button
              className="primary-button full"
              type="button"
              onClick={sendStudentEmails}
              disabled={!isPublished || emailSent || recipientCount === 0 || sendInFlight}
            >
              {emailSent ? <CheckCircle2 size={17} /> : <Send size={17} />}
              {emailSent ? "Emails sent" : sendInFlight ? "Sending..." : "Send recap emails"}
            </button>
          </div>
        </Panel>
      </section>

      {(draft.deliveryLogs ?? []).length > 0 && (
        <Panel title="Delivery log" icon={ClipboardCheck}>
          <div className="delivery-log-list">
            {(draft.deliveryLogs ?? []).map((log) => (
              <div key={log.id} className="delivery-log-row">
                <span>{log.provider.replace("_", " ")}</span>
                <strong>{log.target}</strong>
                <small>
                  {log.message} · {formatDate(log.createdAt)}
                </small>
              </div>
            ))}
          </div>
        </Panel>
      )}

      <Panel title="Publish audit" icon={ClipboardCheck}>
        <div className="publish-audit-list">
          {currentPublishAudit.slice(0, 8).map((entry, index) => {
            const auditStudent = entry.studentId ? studentById(entry.studentId, draft.students) : null;
            return (
              <div key={`${entry.type}-${entry.studentId ?? "class"}-${index}`} className="publish-audit-row">
                <span>{auditStudent ? auditStudent.name : "Class-wide"}</span>
                <strong>{entry.type.replace(/_/g, " ")}</strong>
                <small>{entry.message}</small>
              </div>
            );
          })}
        </div>
      </Panel>

      {draft.students.length === 0 ? (
        // studentById would invent a student from a stale id, so say there is no one to preview instead.
        <InlineEmpty
          icon={Users}
          title="No students to preview"
          detail="This draft has no roster yet. Add students on the Roster & matching tab before previewing student dashboards."
          action="Open roster matching"
          onAction={() => navigate("review")}
        />
      ) : (
      <>
      <section className="content-grid two-columns align-start">
        <Panel title="Choose student preview" icon={GraduationCap}>
          <div className="student-picker preview-picker">
            {draft.students.map((item) => (
              <button
                key={item.id}
                className={item.id === activeStudentId ? "student-picker-item active" : "student-picker-item"}
                onClick={() => setSelectedStudentId(item.id)}
              >
                <Avatar student={item} />
                <span>{item.name.split(" ")[0]}</span>
              </button>
            ))}
          </div>
        </Panel>
        <StudentVisibleEditor
          session={draft}
          studentId={activeStudentId}
          updateSession={
            // An unpublished edit of a published session must stay in the draft until Publish.
            isPublished
              ? updateSession
              : (sessionId, updater) => setDraft((current) => (current && current.id === sessionId ? updater(current) : current))
          }
        />
        <div className="wide">
          <Panel title="Per-student preview differences" icon={SlidersHorizontal}>
            <div className="preview-diff-list">
              {draft.students.map((item) => {
                const diff = previewDiffForStudent(draft, item);
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={item.id === activeStudentId ? "preview-diff-row active" : "preview-diff-row"}
                    onClick={() => setSelectedStudentId(item.id)}
                  >
                    <Avatar student={item} />
                    <span>
                      <strong>{item.name}</strong>
                      <small>
                        {diff.personalEvents.length} signals · {diff.uniqueTaskCount} personalized tasks · {diff.sharedTaskCount} shared tasks
                      </small>
                    </span>
                    <em>{diff.reasons[0]?.label}</em>
                  </button>
                );
              })}
            </div>
          </Panel>
        </div>
      </section>

      <section className="student-preview-frame" aria-label={`Preview for ${student.name}`}>
        <div className="student-preview-top">
          <div>
            <span className="eyebrow">Student portal preview</span>
            <h3>{student.name}'s dashboard</h3>
            <p>{student.email}</p>
          </div>
          <StatusPill status={followUp?.status ?? "todo"} />
        </div>
        {followUp && (
          <div className="student-preview-card">
            <span className="eyebrow">Latest class</span>
            <h4>{draft.title}</h4>
            <p>{followUp.catchUp}</p>
            <div className="tag-row">
              <span>Due {formatDate(followUp.dueDate)}</span>
              <span>{followUp.tasks.length} tasks</span>
              <span>{draft.resources.length} resources</span>
            </div>
          </div>
        )}
        <div className="student-preview-columns">
          <div>
            <strong>Class-wide recap</strong>
            <p>{draft.recap}</p>
          </div>
          <div>
            <strong>Personal next steps</strong>
            {followUp?.reminder && <p>{followUp.reminder}</p>}
            <ul>
              {(followUp?.tasks ?? []).map((task, index) => (
                <li key={index}>{task}</li>
              ))}
            </ul>
          </div>
          <div>
            <strong>Why this is assigned</strong>
            {selectedPreviewDiff.reasons.length ? (
              <ul>
                {selectedPreviewDiff.reasons.slice(0, 4).map((reason) => (
                  <li key={`${reason.label}-${reason.detail}`}>
                    <b>{reason.label}:</b> {reason.detail}
                  </li>
                ))}
              </ul>
            ) : (
              <p>This student receives the shared recap and any class-wide work for the session.</p>
            )}
          </div>
          <div>
            <strong>Resources</strong>
            <ul>
              {draft.resources.map((resource) => (
                <li key={resource.id}>{resource.title}</li>
              ))}
            </ul>
          </div>
        </div>
      </section>
      </>
      )}
    </div>
  );
}
