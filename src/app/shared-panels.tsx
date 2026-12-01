import type {
  AttendanceStatus,
  Resource,
  Session,
  StructuredTranscript,
  Student,
  StudentFollowUp,
  TaskStatus,
} from "../types";
import {
  ArrowUpRight,
  CheckCircle2,
  Link2,
  Mail,
  MessageSquare,
  PlusCircle,
  Search,
  Settings2,
  Trash2,
  UploadCloud,
  UserPlus,
  Users,
} from "lucide-react";
import { formatTranscriptTime, slugify } from "../transcript";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Avatar, InlineEmpty, Panel } from "./ui";
import { formatDate, normalizeEmail, safeHttpUrl, uniqueText } from "./utils";
import {
  csvImportMessage,
  downloadTextFile,
  makeRosterStudent,
  mergeImportedRoster,
  rosterStudentsFromCsv,
  rosterToCsv,
  setStudentSubmission,
  statusLabel,
  studentById,
} from "./session";

function patchFollowUp(session: Session, studentId: string, changes: Partial<StudentFollowUp>) {
  return {
    ...session,
    followUps: session.followUps.map((followUp) =>
      followUp.studentId === studentId ? { ...followUp, ...changes } : followUp,
    ),
  };
}

// Memoised: meeting and draft updaters keep the transcript object, so typing in nearby fields skips every row.
export const StructuredTranscriptPanel = memo(function StructuredTranscriptPanel({
  transcript,
  emptyDetail,
}: {
  transcript?: StructuredTranscript;
  emptyDetail: string;
}) {
  const segments = transcript?.segments ?? [];
  return (
    <Panel title="Transcript" icon={MessageSquare}>
      {transcript && segments.length ? (
        <div className="structured-transcript">
          <div className="structured-transcript-header">
            <div>
              <strong>{transcript.title}</strong>
              <small>
                {[transcript.model, transcript.language, transcript.durationSeconds ? `${Math.round(transcript.durationSeconds)}s` : ""]
                  .filter(Boolean)
                  .join(" · ") || transcript.source.replace(/_/g, " ")}
              </small>
            </div>
            <span className="status-pill in_progress">{segments.length} segments</span>
          </div>
          <div className="structured-transcript-list">
            {segments.map((segment, index) => {
              const timeLabel = formatTranscriptTime(segment.startSeconds) || `#${index + 1}`;
              return (
                // Segment ids repeat when one speaker says the same line twice; the list is never reordered.
                <article key={`${segment.id}-${index}`} className="transcript-segment-row">
                  <div className="transcript-segment-meta">
                    <span className="transcript-time">{timeLabel}</span>
                    <strong className="transcript-speaker">{segment.speaker}</strong>
                  </div>
                  <p>{segment.text}</p>
                </article>
              );
            })}
          </div>
        </div>
      ) : (
        <InlineEmpty icon={MessageSquare} title="No transcript saved" detail={emptyDetail} />
      )}
    </Panel>
  );
});

// Keeps the typed text so commas and spaces survive while the parsed list is committed on every change.
function AliasesInput({
  aliases,
  onChange,
  placeholder,
}: {
  aliases: string[];
  onChange: (aliases: string[]) => void;
  placeholder: string;
}) {
  const [text, setText] = useState(aliases.join(", "));
  const parse = (value: string) => uniqueText(value.split(","));
  const committed = aliases.join(", ");
  useEffect(() => {
    // Resync only on outside changes (CSV import, speaker link), never mid-typing.
    setText((current) => (parse(current).join(", ") === committed ? current : committed));
  }, [committed]);
  return (
    <input
      value={text}
      onChange={(event) => {
        setText(event.target.value);
        onChange(parse(event.target.value));
      }}
      placeholder={placeholder}
    />
  );
}

export function RosterManager({
  students,
  attendance,
  studentAccountEmails,
  sessionTitle,
  onStudentsChange,
  onAttendanceChange,
  showAttendance = true,
  wrapPanel = true,
  showCsvActions = true,
}: {
  students: Student[];
  attendance: Record<string, AttendanceStatus>;
  studentAccountEmails: string[];
  sessionTitle: string;
  onStudentsChange: (students: Student[]) => void;
  onAttendanceChange: (studentId: string, status: AttendanceStatus) => void;
  showAttendance?: boolean;
  wrapPanel?: boolean;
  showCsvActions?: boolean;
}) {
  const csvInputRef = useRef<HTMLInputElement | null>(null);
  const [rosterSearch, setRosterSearch] = useState("");
  const [csvMessage, setCsvMessage] = useState("");
  const visibleStudents = useMemo(() => {
    const query = rosterSearch.trim().toLowerCase();
    if (!query) return students;
    return students.filter((student) =>
      [student.name, student.email, ...(student.aliases ?? [])].some((value) => value.toLowerCase().includes(query)),
    );
  }, [rosterSearch, students]);
  const hiddenStudentCount = students.length - visibleStudents.length;
  const updateStudent = (studentId: string, changes: Partial<Student>) => {
    onStudentsChange(students.map((student) => (student.id === studentId ? { ...student, ...changes } : student)));
  };
  const addStudent = () => {
    setRosterSearch("");
    onStudentsChange([...students, makeRosterStudent("", "", students.length)]);
  };
  const removeStudent = (student: Student) => {
    // Only the Review roster (showAttendance) carries per-student follow-ups and participation that removal discards.
    if (
      showAttendance &&
      (student.name.trim() || student.email.trim()) &&
      !window.confirm(`Remove ${student.name || student.email} from this session? Their follow-up and participation are removed too.`)
    ) {
      return;
    }
    onStudentsChange(students.filter((item) => item.id !== student.id));
  };
  const toggleAccountLink = (student: Student) => {
    updateStudent(student.id, {
      linkedAccountEmail: student.linkedAccountEmail ? "" : normalizeEmail(student.email),
    });
  };
  const sendInvite = (student: Student) => {
    const email = normalizeEmail(student.email);
    if (!email) return;
    const subject = encodeURIComponent(`ClassLoop follow-up for ${sessionTitle}`);
    const body = encodeURIComponent(
      `Hi ${student.name},\n\nYour teacher prepared a ClassLoop follow-up for ${sessionTitle}.\n\nYou can create or sign in to your ClassLoop student account with this email address to see your recap, resources, and tasks.\n\nThanks!`,
    );
    window.open(`mailto:${email}?subject=${subject}&body=${body}`);
    updateStudent(student.id, { inviteSentAt: new Date().toISOString() });
  };
  const importCsv = async (file?: File) => {
    if (!file) return;
    setCsvMessage("");
    try {
      const { students: importedStudents, skipped } = rosterStudentsFromCsv(await file.text());
      if (!importedStudents.length) {
        setCsvMessage("No students with valid names and email addresses were found in that CSV.");
        return;
      }
      const merged = mergeImportedRoster(students, importedStudents);
      onStudentsChange(merged.students);
      setCsvMessage(csvImportMessage(file.name, merged.students.length, skipped, merged.removed));
    } catch {
      setCsvMessage(`ClassLoop could not read ${file.name}. Export it as a CSV and try again.`);
    } finally {
      if (csvInputRef.current) csvInputRef.current.value = "";
    }
  };

  const content = (
    <div className="roster-manager">
      {showCsvActions && (
        <div className="roster-template-actions">
          <input
            ref={csvInputRef}
            type="file"
            accept=".csv,text/csv"
            onChange={(event) => importCsv(event.target.files?.[0])}
            hidden
          />
          <button className="ghost-button" type="button" onClick={() => csvInputRef.current?.click()}>
            <UploadCloud size={17} />
            Import CSV
          </button>
          <button
            className="ghost-button"
            type="button"
            onClick={() => downloadTextFile(`${slugify(sessionTitle, "classloop-roster")}.csv`, rosterToCsv(students), "text/csv")}
          >
            <ArrowUpRight size={17} />
            Export CSV
          </button>
        </div>
      )}
      <div className="roster-manager-toolbar">
        <label className="field compact roster-search-field">
          <span>Find student</span>
          <input
            value={rosterSearch}
            onChange={(event) => setRosterSearch(event.target.value)}
            placeholder="Search name, email, or Zoom alias"
          />
        </label>
        <div className="roster-count" aria-live="polite">
          <strong>{visibleStudents.length}</strong>
          <span>
            shown of {students.length}
            {hiddenStudentCount > 0 ? ` · ${hiddenStudentCount} hidden` : ""}
          </span>
        </div>
      </div>
      <div className="roster-editor-list">
        {visibleStudents.map((student) => {
          const index = Math.max(0, students.findIndex((item) => item.id === student.id));
          return (
          <article key={student.id} className={showAttendance ? "roster-row" : "roster-row without-attendance"}>
            <Avatar student={student} />
            <label className="field compact roster-name-field">
              <span>Name</span>
              <input
                value={student.name}
                onChange={(event) => updateStudent(student.id, { name: event.target.value })}
                onBlur={(event) => {
                  const name = event.target.value.trim() || `Student ${index + 1}`;
                  if (name !== student.name) updateStudent(student.id, { name });
                }}
              />
            </label>
            <label className="field compact roster-email-field">
              <span>Email</span>
              <input
                type="email"
                value={student.email}
                onChange={(event) => {
                  const nextEmail = event.target.value;
                  updateStudent(student.id, {
                    email: nextEmail,
                    ...(student.linkedAccountEmail &&
                    normalizeEmail(student.linkedAccountEmail) !== normalizeEmail(nextEmail)
                      ? { linkedAccountEmail: "" }
                      : {}),
                  });
                }}
              />
            </label>
            {showAttendance && (
              <label className="field compact roster-attendance-field">
                <span>Attendance</span>
                <select
                  value={attendance[student.id] ?? "present"}
                  onChange={(event) => onAttendanceChange(student.id, event.target.value as AttendanceStatus)}
                >
                  <option value="present">Present</option>
                  <option value="late">Late</option>
                  <option value="absent">Absent</option>
                </select>
              </label>
            )}
            <label className="field compact roster-aliases-field">
              <span>Zoom names</span>
              <AliasesInput
                aliases={student.aliases ?? []}
                onChange={(aliases) => updateStudent(student.id, { aliases })}
                placeholder={index === 0 ? "Maya C, Maya iPad" : "Optional aliases"}
              />
            </label>
            <div className="student-access-cell">
              <span>Student access</span>
              <small>
                {student.linkedAccountEmail
                  ? `Linked to ${student.linkedAccountEmail}`
                  : Object.prototype.hasOwnProperty.call(student, "linkedAccountEmail")
                    ? "Student access revoked"
                  : studentAccountEmails.includes(normalizeEmail(student.email))
                    ? "Matching account found"
                    : student.inviteSentAt
                      ? "Email invite prepared"
                      : "No account linked"}
              </small>
              <div>
                <button className="text-button" type="button" onClick={() => toggleAccountLink(student)} disabled={!student.email}>
                  <Link2 size={16} />
                  {student.linkedAccountEmail ? "Unlink" : "Link"}
                </button>
                <button className="text-button" type="button" onClick={() => sendInvite(student)} disabled={!student.email}>
                  <Mail size={16} />
                  Email
                </button>
              </div>
            </div>
            <button className="icon-button danger roster-remove-button" type="button" onClick={() => removeStudent(student)} aria-label={`Remove ${student.name}`}>
              <Trash2 size={17} />
            </button>
          </article>
          );
        })}
      </div>
      {!visibleStudents.length && students.length > 0 && (
        <div className="inline-empty compact-empty">
          <span>
            <Search size={18} />
          </span>
          <div>
            <strong>No roster matches</strong>
            <p>Clear the search or try a student email, first name, last name, or Zoom alias.</p>
          </div>
        </div>
      )}
      <button className="ghost-button full" type="button" onClick={addStudent}>
        <UserPlus size={17} />
        Add student
      </button>
      {csvMessage && <p className="settings-message" role="status">{csvMessage}</p>}
    </div>
  );

  if (!wrapPanel) return content;
  return (
    <Panel title="Roster manager" icon={Users}>
      {content}
    </Panel>
  );
}

export function StudentVisibleEditor({
  session,
  studentId,
  updateSession,
  compact = false,
}: {
  session: Session;
  studentId: string;
  updateSession: (sessionId: string, updater: (session: Session) => Session) => void;
  compact?: boolean;
}) {
  const followUp = session.followUps.find((item) => item.studentId === studentId);
  const student = studentById(studentId, session.students);
  const submission = (session.submissions ?? []).find((item) => item.studentId === studentId);

  if (!followUp) return null;

  const updateCurrentSession = (updater: (session: Session) => Session) => updateSession(session.id, updater);
  const updateFollowUp = (changes: Partial<StudentFollowUp>) => {
    updateCurrentSession((current) => patchFollowUp(current, studentId, changes));
  };
  const updateTask = (index: number, value: string) => {
    const tasks = [...followUp.tasks];
    tasks[index] = value;
    updateFollowUp({ tasks });
  };
  const addTask = () => updateFollowUp({ tasks: [...followUp.tasks, "New follow-up task"] });
  const removeTask = (index: number) => updateFollowUp({ tasks: followUp.tasks.filter((_, taskIndex) => taskIndex !== index) });
  const updateResource = (resourceId: string, changes: Partial<Resource>) => {
    updateCurrentSession((current) => ({
      ...current,
      resources: current.resources.map((resource) => (resource.id === resourceId ? { ...resource, ...changes } : resource)),
    }));
  };
  const addResource = () => {
    updateCurrentSession((current) => ({
      ...current,
      resources: [
        ...current.resources,
        {
          id: `res-${Date.now().toString(36)}`,
          title: "New resource",
          url: "https://",
          type: "link",
          relatedTopic: current.title,
        },
      ],
    }));
  };
  const removeResource = (resourceId: string) => {
    updateCurrentSession((current) => ({
      ...current,
      resources: current.resources.filter((resource) => resource.id !== resourceId),
    }));
  };
  const markReviewed = () => {
    updateCurrentSession((current) => setStudentSubmission(current, studentId, "reviewed"));
  };

  return (
    <Panel title={`Edit ${student.name}'s student view`} icon={Settings2}>
      <div className={compact ? "student-visible-editor compact-editor" : "student-visible-editor"}>
        <div className="submission-state-card">
          <div>
            <span className="eyebrow">Completion state</span>
            <strong>{statusLabel(followUp.status)}</strong>
            <small>
              {submission?.submittedAt
                ? `Submitted ${formatDate(submission.submittedAt)}`
                : "Student has not submitted this check-in yet."}
              {submission?.reviewedAt ? ` · reviewed ${formatDate(submission.reviewedAt)}` : ""}
            </small>
            {submission?.note && <small>Student note: {submission.note}</small>}
            {submission?.attachmentUrl && (
              <small>
                Submitted link:{" "}
                {safeHttpUrl(submission.attachmentUrl) ? (
                  <a href={safeHttpUrl(submission.attachmentUrl)} target="_blank" rel="noreferrer">
                    {submission.attachmentUrl}
                  </a>
                ) : (
                  submission.attachmentUrl
                )}
              </small>
            )}
          </div>
          <button className="ghost-button" type="button" onClick={markReviewed} disabled={followUp.status === "reviewed"}>
            <CheckCircle2 size={17} />
            Mark reviewed
          </button>
        </div>
        <label className="field compact">
          <span>Student-facing recap</span>
          <textarea
            value={session.recap}
            onChange={(event) => updateCurrentSession((current) => ({ ...current, recap: event.target.value }))}
          />
        </label>
        <label className="field compact">
          <span>Catch-up note</span>
          <textarea value={followUp.catchUp} onChange={(event) => updateFollowUp({ catchUp: event.target.value })} />
        </label>
        <label className="field compact">
          <span>Personal reminder</span>
          <textarea value={followUp.reminder} onChange={(event) => updateFollowUp({ reminder: event.target.value })} />
        </label>
        <div className="inline-fields">
          <label className="field compact">
            <span>Due date</span>
            <input type="date" value={followUp.dueDate} onChange={(event) => updateFollowUp({ dueDate: event.target.value })} />
          </label>
          <label className="field compact">
            <span>Status</span>
            <select value={followUp.status} onChange={(event) => updateFollowUp({ status: event.target.value as TaskStatus })}>
              <option value="todo">To do</option>
              <option value="in_progress">In progress</option>
              <option value="submitted">Submitted</option>
              <option value="reviewed">Reviewed</option>
              <option value="complete">Complete</option>
              <option value="overdue">Overdue</option>
            </select>
          </label>
        </div>
        <div className="editable-subsection">
          <div className="subsection-header">
            <strong>Tasks</strong>
            <button className="text-button" type="button" onClick={addTask}>
              <PlusCircle size={16} />
              Add task
            </button>
          </div>
          {followUp.tasks.map((task, index) => (
            <div key={index} className="editable-line">
              <input
                aria-label={`Task ${index + 1} for ${student.name}`}
                value={task}
                onChange={(event) => updateTask(index, event.target.value)}
              />
              <button
                className="icon-button danger"
                type="button"
                onClick={() => removeTask(index)}
                aria-label={`Remove task ${index + 1}`}
              >
                <Trash2 size={16} />
              </button>
            </div>
          ))}
        </div>
        {!compact && (
          <div className="editable-subsection">
            <div className="subsection-header">
              <strong>Resources</strong>
              <button className="text-button" type="button" onClick={addResource}>
                <PlusCircle size={16} />
                Add resource
              </button>
            </div>
            {session.resources.map((resource) => (
              <div key={resource.id} className="resource-edit-row">
                <input
                  aria-label={`Resource title for ${resource.title}`}
                  value={resource.title}
                  onChange={(event) => updateResource(resource.id, { title: event.target.value })}
                />
                <input
                  aria-label={`Resource URL for ${resource.title}`}
                  value={resource.url}
                  onChange={(event) => updateResource(resource.id, { url: event.target.value })}
                />
                <input
                  aria-label={`Related topic for ${resource.title}`}
                  value={resource.relatedTopic}
                  onChange={(event) => updateResource(resource.id, { relatedTopic: event.target.value })}
                />
                <button
                  className="icon-button danger"
                  type="button"
                  onClick={() => removeResource(resource.id)}
                  aria-label={`Remove ${resource.title}`}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </Panel>
  );
}
