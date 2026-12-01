import type { Session, Student } from "../types";
import {
  ArrowUpRight,
  BookOpen,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  Clock3,
  FileText,
  GraduationCap,
  ListChecks,
  MessageSquare,
  Send,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { createPortal } from "react-dom";
import { useEffect, useState } from "react";
import type { AuthSession, ProductFeedbackSubmitter } from "../app/types";
import {
  isFollowUpDone,
  participationLabel,
  productFeedbackKey,
  studentById,
  studentMatchesEmail,
} from "../app/session";
import { Avatar, EmptyState, Panel, StatusPill } from "../app/ui";
import { StudentVisibleEditor } from "../app/shared-panels";
import { formatDate, safeHttpUrl } from "../app/utils";
import { getParam, navigate } from "../app/routing";

// Quiet and absent flags are private teacher notes; students only see their public participation.
function studentVisibleEvents(session: Session, studentId: string) {
  return session.participationEvents.filter(
    (event) => event.studentId === studentId && event.approved && event.type !== "quiet" && event.type !== "absent",
  );
}

function ProductFeedbackPrompt({
  session,
  student,
  onSubmit,
  submittedProductFeedbackKeys,
}: {
  session: Session;
  student: Student;
  onSubmit: ProductFeedbackSubmitter;
  submittedProductFeedbackKeys: string[];
}) {
  const existingFeedback = submittedProductFeedbackKeys.includes(productFeedbackKey(session.id, student.id));
  const [dismissed, setDismissed] = useState(false);
  const [selectedRating, setSelectedRating] = useState(0);
  const [note, setNote] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");

  useEffect(() => {
    setDismissed(false);
    setSelectedRating(0);
    setNote("");
    setSubmitted(false);
    setSubmitting(false);
    setSubmitError("");
  }, [session.id, student.id]);

  if ((existingFeedback && !submitted) || dismissed) return null;

  const submit = async (rating: number, feedbackNote = note) => {
    if (submitting) return;
    setSubmitting(true);
    setSubmitError("");
    const delivered = await onSubmit(session, student, rating, feedbackNote);
    setSubmitting(false);
    if (!delivered) {
      setSubmitError("Feedback could not be sent. Try again in a moment.");
      return;
    }
    setSubmitted(true);
    window.setTimeout(() => setDismissed(true), 1800);
  };

  const prompt = (
    <section className="student-feedback-toast" role="region" aria-label="ClassLoop product feedback">
      {submitted ? (
        <div className="feedback-thanks" role="status" aria-live="polite">
          <CheckCircle2 size={18} />
          <span>Thanks. Your feedback helps improve ClassLoop.</span>
        </div>
      ) : (
        <>
          <div className="feedback-toast-header">
            <span>
              <strong>Help improve ClassLoop?</strong>
              <small>
                Rate this follow-up. Your teacher will not see it; ClassLoop sends your feedback and a small session summary
                to the creator.
              </small>
            </span>
            <button className="icon-button" type="button" aria-label="Dismiss ClassLoop product feedback" onClick={() => setDismissed(true)}>
              <X size={16} />
            </button>
          </div>
          <div className="feedback-rating-row" role="group" aria-label="Feedback score">
            {[1, 2, 3, 4, 5].map((rating) => (
              <button
                key={rating}
                type="button"
                className={selectedRating === rating ? "selected" : ""}
                aria-label={`Rate ${rating} out of 5`}
                disabled={submitting}
                onClick={() => {
                  setSelectedRating(rating);
                  if (rating >= 4) void submit(rating, "");
                }}
              >
                {rating}
              </button>
            ))}
          </div>
          {submitError && (
            <p className="settings-message" role="status">
              {submitError}
            </p>
          )}
          {selectedRating > 0 && selectedRating <= 3 && (
            <form
              className="feedback-improvement-form"
              onSubmit={(event) => {
                event.preventDefault();
                void submit(selectedRating);
              }}
            >
              <label className="field compact">
                <span>What would make ClassLoop better?</span>
                <textarea
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  maxLength={600}
                  placeholder="Example: show one worked example or explain the task more clearly."
                />
              </label>
              <button className="primary-button" type="submit" disabled={submitting}>
                <Send size={16} />
                {submitting ? "Sending..." : "Send feedback"}
              </button>
            </form>
          )}
        </>
      )}
    </section>
  );

  return createPortal(prompt, document.body);
}

export function StudentDashboard({
  sessions,
  selectedStudentId,
  setSelectedStudentId,
  markFollowUpComplete,
  auth,
  updateSession,
  submitProductFeedback,
  submittedProductFeedbackKeys,
}: {
  sessions: Session[];
  selectedStudentId: string;
  setSelectedStudentId: (id: string) => void;
  markFollowUpComplete: (sessionId: string, studentId: string, note?: string, attachmentUrl?: string) => void;
  auth: AuthSession;
  updateSession?: (sessionId: string, updater: (session: Session) => Session) => void;
  submitProductFeedback?: ProductFeedbackSubmitter;
  submittedProductFeedbackKeys?: string[];
}) {
  const published = sessions.filter((session) => session.status === "published");
  const visibleSessions =
    auth.role === "student"
      ? published.filter((session) => session.students.some((student) => studentMatchesEmail(student, auth.email)))
      : published;

  if (!visibleSessions.length) {
    return (
      <EmptyState
        icon={GraduationCap}
        title="No student dashboard yet"
        detail={
          auth.role === "teacher"
            ? "Publish a session first, then ClassLoop will create personalized student recaps and check-ins."
            : "Your teacher has not published any sessions for this account yet."
        }
        action={auth.role === "teacher" ? "Create a session" : undefined}
        onAction={auth.role === "teacher" ? () => navigate("new-session") : undefined}
        visualSrc="/classroom-background.svg"
        visualAlt="A quiet classroom waiting for a published class follow-up"
      />
    );
  }

  const latest = visibleSessions[0];
  const roster = latest.students;

  if (!roster.length) {
    return (
      <EmptyState
        icon={GraduationCap}
        title="No student roster yet"
        detail="Add a roster when creating the session to publish personalized student dashboards."
        action="Create a session"
        onAction={() => navigate("new-session")}
        visualSrc="/classroom-background.svg"
        visualAlt="A quiet classroom waiting for a student roster"
      />
    );
  }

  const matchedStudent =
    auth.role === "student" ? roster.find((item) => studentMatchesEmail(item, auth.email)) : undefined;
  const activeStudentId = matchedStudent?.id ?? (roster.some((student) => student.id === selectedStudentId) ? selectedStudentId : roster[0].id);
  const student = studentById(activeStudentId, roster);
  const latestFollowUp = latest?.followUps.find((followUp) => followUp.studentId === activeStudentId);
  const latestFollowUpCompleted = isFollowUpDone(latestFollowUp?.status);
  // Student ids differ between sessions (slugs, -2 suffixes, added rows), so a student account is
  // found in each session by email; the teacher preview follows the picked id.
  const studentIdIn = (session: Session) =>
    auth.role === "student"
      ? session.students.find((item) => studentMatchesEmail(item, auth.email))?.id
      : activeStudentId;
  const studentTasks = visibleSessions.flatMap((session) => {
    const sessionStudentId = studentIdIn(session);
    return session.followUps
      .filter((followUp) => followUp.studentId === sessionStudentId)
      .map((followUp) => ({ session, followUp }));
  });
  const sortedStudentTasks = [...studentTasks].sort((a, b) => {
    const aTime = new Date(a.followUp.dueDate).getTime();
    const bTime = new Date(b.followUp.dueDate).getTime();
    return (Number.isNaN(aTime) ? Number.POSITIVE_INFINITY : aTime) - (Number.isNaN(bTime) ? Number.POSITIVE_INFINITY : bTime);
  });
  const nextDueTask = sortedStudentTasks.find(({ followUp }) => !isFollowUpDone(followUp.status));
  const completedStudentTasks = sortedStudentTasks.filter(({ followUp }) => isFollowUpDone(followUp.status)).length;
  const studentPulse = [
    {
      icon: ListChecks,
      label: "Open tasks",
      value: (sortedStudentTasks.length - completedStudentTasks).toString(),
      detail: "Across your classes",
    },
    {
      icon: CheckCircle2,
      label: "Completed",
      value: completedStudentTasks.toString(),
      detail: "Submitted or reviewed",
    },
    {
      icon: CalendarDays,
      label: "Next due",
      value: nextDueTask ? formatDate(nextDueTask.followUp.dueDate) : "None",
      detail: nextDueTask?.session.title ?? "Nothing waiting",
    },
    {
      icon: BookOpen,
      label: "Resources",
      value: (latest?.resources.length ?? 0).toString(),
      detail: "Teacher approved",
    },
  ];

  return (
    <div className="page-stack student-page">
      <section className="student-hero">
        <div>
          <span className="eyebrow">{auth.role === "teacher" ? "Student preview" : "My dashboard"}</span>
          <h2>{student.name}'s follow-up dashboard</h2>
          <p>
            Personalized recaps, resources, and completion check-ins stay calm and simple for students.
          </p>
        </div>
        {auth.role === "teacher" ? (
          <div className="student-picker">
            {roster.map((item) => (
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
        ) : (
          <div className="student-identity">
            <Avatar student={student} />
            <span>{student.email}</span>
          </div>
        )}
      </section>

      {auth.role === "student" && (
        <section className="dashboard-pulse student-progress-pulse" aria-label="Student progress snapshot">
          {studentPulse.map((fact) => {
            const Icon = fact.icon;
            return (
              <div className="dashboard-pulse-stat" key={fact.label}>
                <span className="dashboard-pulse-icon" aria-hidden="true">
                  <Icon size={17} />
                </span>
                <span>
                  <small>{fact.label}</small>
                  <strong>{fact.value}</strong>
                </span>
                <em>{fact.detail}</em>
              </div>
            );
          })}
        </section>
      )}

      <section className="content-grid two-columns align-start student-primary-grid">
        <Panel title="My tasks" icon={ListChecks}>
          <div className="task-list">
            {sortedStudentTasks.map(({ session, followUp }) => (
              <button
                key={`${session.id}-${followUp.studentId}`}
                className="task-row"
                onClick={() => navigate("student-session", { session: session.id })}
              >
                <span className="task-check">
                  {isFollowUpDone(followUp.status) ? <CheckCircle2 size={18} /> : <Clock3 size={18} />}
                </span>
                <span>
                  <strong>{followUp.tasks[0]}</strong>
                  <small>
                    {session.title} · due {formatDate(followUp.dueDate)}
                  </small>
                </span>
                <StatusPill status={followUp.status} />
              </button>
            ))}
          </div>
        </Panel>

        <Panel title="Resources for me" icon={BookOpen}>
          <div className="resource-list">
            {(latest?.resources ?? []).map((resource) => (
              <a key={resource.id} className="resource-row" href={safeHttpUrl(resource.url) || undefined} target="_blank" rel="noreferrer">
                <span>
                  <BookOpen size={17} />
                </span>
                <div>
                  <strong>{resource.title}</strong>
                  <small>{resource.relatedTopic}</small>
                </div>
                <ArrowUpRight size={16} />
              </a>
            ))}
          </div>
        </Panel>
      </section>

      {latest && latestFollowUp && (
        <section className="today-card">
          <div>
            <span className="eyebrow">Latest class</span>
            <h3>{latest.title}</h3>
            <p>{latestFollowUp.catchUp}</p>
            <div className="tag-row">
              <StatusPill status={latestFollowUp.status} />
              <span>{formatDate(latest.date)}</span>
              <span>Due {formatDate(latestFollowUp.dueDate)}</span>
            </div>
          </div>
          <div className="today-actions">
            <button className="ghost-button" onClick={() => navigate("student-session", { session: latest.id })}>
              <BookOpen size={17} />
              Open detail
            </button>
            <button
              className="primary-button"
              onClick={() => markFollowUpComplete(latest.id, activeStudentId)}
              disabled={latestFollowUpCompleted}
            >
              <CheckCircle2 size={17} />
              {latestFollowUpCompleted ? "Completed" : "Mark complete"}
            </button>
          </div>
        </section>
      )}

      {auth.role === "student" && latest && latestFollowUp && (
        <Panel title="Since your last visit" icon={SlidersHorizontal}>
          <div className="student-change-list">
            {[
              ...studentVisibleEvents(latest, student.id).map((event) => ({
                label: participationLabel(event.type),
                detail: event.text,
              })),
              { label: "Personal reminder", detail: latestFollowUp.reminder },
            ]
              .filter((reason) => reason.detail)
              .slice(0, 3)
              .map((reason) => (
                <div key={`${reason.label}-${reason.detail}`} className="student-change-row">
                  <CheckCircle2 size={17} />
                  <span>
                    <strong>{reason.label}</strong>
                    <small>{reason.detail}</small>
                  </span>
                </div>
              ))}
          </div>
        </Panel>
      )}

      {auth.role === "teacher" && latest && latestFollowUp && updateSession && (
        <StudentVisibleEditor session={latest} studentId={activeStudentId} updateSession={updateSession} compact />
      )}

      {auth.role === "student" && latest && latestFollowUpCompleted && submitProductFeedback && (
        <ProductFeedbackPrompt
          session={latest}
          student={student}
          onSubmit={submitProductFeedback}
          submittedProductFeedbackKeys={submittedProductFeedbackKeys ?? []}
        />
      )}
    </div>
  );
}

export function StudentSessionDetail({
  sessions,
  selectedStudentId,
  markFollowUpComplete,
  auth,
  updateSession,
  submitProductFeedback,
  submittedProductFeedbackKeys,
}: {
  sessions: Session[];
  selectedStudentId: string;
  markFollowUpComplete: (sessionId: string, studentId: string, note?: string, attachmentUrl?: string) => void;
  auth: AuthSession;
  updateSession?: (sessionId: string, updater: (session: Session) => Session) => void;
  submitProductFeedback?: ProductFeedbackSubmitter;
  submittedProductFeedbackKeys?: string[];
}) {
  const sessionId = getParam("session");
  const session = sessions.find((item) => item.id === sessionId) ?? sessions[0];
  const roster = session?.students ?? [];
  const emailMatchedStudent =
    auth.role === "student" ? roster.find((student) => studentMatchesEmail(student, auth.email)) : undefined;
  const activeStudentId = emailMatchedStudent?.id ?? (roster.some((student) => student.id === selectedStudentId)
    ? selectedStudentId
    : roster[0]?.id ?? selectedStudentId);
  const student = studentById(activeStudentId, roster);
  const followUp = session?.followUps.find((item) => item.studentId === activeStudentId);
  const events = session ? studentVisibleEvents(session, activeStudentId) : [];
  const isFollowUpCompleted = isFollowUpDone(followUp?.status);
  const submission = session?.submissions?.find((item) => item.studentId === activeStudentId);
  const [isCelebratingCheckIn, setIsCelebratingCheckIn] = useState(false);
  const [completionNote, setCompletionNote] = useState("");
  const [completionAttachmentUrl, setCompletionAttachmentUrl] = useState("");

  useEffect(() => {
    if (!isCelebratingCheckIn) return;
    const celebrationTimer = window.setTimeout(() => setIsCelebratingCheckIn(false), 1800);
    return () => window.clearTimeout(celebrationTimer);
  }, [isCelebratingCheckIn]);

  useEffect(() => {
    setCompletionNote(submission?.note ?? "");
    setCompletionAttachmentUrl(submission?.attachmentUrl ?? "");
  }, [session?.id, activeStudentId, submission?.note, submission?.attachmentUrl]);

  const handleCompleteCheckIn = () => {
    if (!session) return;
    markFollowUpComplete(session.id, activeStudentId, completionNote.trim(), safeHttpUrl(completionAttachmentUrl));
    setIsCelebratingCheckIn(false);
    window.setTimeout(() => setIsCelebratingCheckIn(true), 0);
  };

  if (!session || !followUp) {
    return (
      <EmptyState
        icon={GraduationCap}
        title="No student detail found"
        detail="Open the student dashboard to choose a current session."
        action="Student dashboard"
        onAction={() => navigate("student")}
      />
    );
  }

  return (
    <div className="page-stack student-detail">
      <section className="student-session-header">
        <div>
          <div className="student-session-nav">
            <button className="back-button" onClick={() => navigate("student")}>
              <ChevronRight size={16} />
              Back to student dashboard
            </button>
            <span className="student-session-student">{student.name}</span>
          </div>
          <h2>{session.title}</h2>
          <p>{followUp.catchUp}</p>
        </div>
        <div
          className={isCelebratingCheckIn ? "checkin-celebration is-celebrating" : "checkin-celebration"}
          aria-live="polite"
        >
          <div className="checkin-fields">
            <label className="field compact">
              <span>Note to teacher</span>
              <textarea
                value={completionNote}
                onChange={(event) => setCompletionNote(event.target.value)}
                placeholder="What did you finish or where are you stuck?"
              />
            </label>
            <label className="field compact">
              <span>File or link</span>
              <input
                value={completionAttachmentUrl}
                onChange={(event) => setCompletionAttachmentUrl(event.target.value)}
                placeholder="https://docs.google.com/..."
              />
            </label>
          </div>
          <button
            className={isFollowUpCompleted ? "primary-button checkin-button completed" : "primary-button checkin-button"}
            onClick={handleCompleteCheckIn}
          >
            <CheckCircle2 size={17} />
            {isFollowUpCompleted ? "Completed!" : "Complete check-in"}
          </button>
          {isCelebratingCheckIn && (
            <span className="confetti-burst" aria-hidden="true">
              {Array.from({ length: 14 }).map((_, index) => (
                <span key={index} className="confetti-piece" />
              ))}
            </span>
          )}
        </div>
      </section>

      {auth.role === "teacher" && updateSession && (
        <StudentVisibleEditor session={session} studentId={activeStudentId} updateSession={updateSession} />
      )}

      <section className="content-grid two-columns align-start">
        <Panel title="What happened" icon={FileText}>
          <p className="readable">{session.recap}</p>
          <div className="question-chips">
            {session.essentialQuestions.map((question) => (
              <span key={question}>{question}</span>
            ))}
          </div>
        </Panel>
        <Panel title="My next steps" icon={ListChecks}>
          <div className="checklist">
            {followUp.tasks.map((task) => (
              <div key={task} className="checklist-row">
                <CheckCircle2 size={18} />
                <span>{task}</span>
              </div>
            ))}
          </div>
          <div className="student-note">
            <strong>Reminder</strong>
            <p>{followUp.reminder}</p>
          </div>
        </Panel>
      </section>

      <section className="content-grid two-columns align-start">
        <Panel title="My participation" icon={MessageSquare}>
          {events.length ? (
            <div className="signal-list">
              {events.map((event) => (
                <div key={event.id} className="student-signal">
                  <strong>{participationLabel(event.type)}</strong>
                  <span>{event.text}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="readable">No public participation notes for this session.</p>
          )}
        </Panel>
        <Panel title="Resources" icon={BookOpen}>
          <div className="resource-list">
            {session.resources.map((resource) => (
              <a key={resource.id} className="resource-row" href={safeHttpUrl(resource.url) || undefined} target="_blank" rel="noreferrer">
                <span>
                  <BookOpen size={17} />
                </span>
                <div>
                  <strong>{resource.title}</strong>
                  <small>{resource.relatedTopic}</small>
                </div>
                <ArrowUpRight size={16} />
              </a>
            ))}
          </div>
        </Panel>
      </section>

      {auth.role === "student" && isFollowUpCompleted && submitProductFeedback && (
        <ProductFeedbackPrompt
          session={session}
          student={student}
          onSubmit={submitProductFeedback}
          submittedProductFeedbackKeys={submittedProductFeedbackKeys ?? []}
        />
      )}
    </div>
  );
}
