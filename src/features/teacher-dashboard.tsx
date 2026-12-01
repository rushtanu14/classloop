import {
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  ClipboardCheck,
  Clock3,
  Eye,
  FileText,
  LayoutDashboard,
  LineChart,
  Mail,
  MessageSquare,
  PlusCircle,
  Send,
  ShieldCheck,
  Sparkles,
  Wand2,
} from "lucide-react";
import { type CSSProperties, useState } from "react";
import type { AttendanceStatus, ParticipationEvent, Session, Student, StudentFollowUp } from "../types";
import { isFollowUpOverdue } from "../data";
import { StatusPill } from "../app/ui";
import { attentionCount, completionRate, studentById, unresolvedBlockingImportWarnings } from "../app/session";
import { formatDate } from "../app/utils";
import { navigate } from "../app/routing";

export function TeacherDashboard({
  sessions,
  draft,
  freeLimitReached,
}: {
  sessions: Session[];
  draft: Session | null;
  freeLimitReached: boolean;
}) {
  const latest = sessions[0];
  const published = sessions.filter((session) => session.status === "published");
  const hasSessions = sessions.length > 0;
  const latestRoster = latest?.students ?? [];
  const overdue = latest?.followUps.filter((followUp) => isFollowUpOverdue(followUp)) ?? [];
  const absentStudents = latest ? Object.entries(latest.attendance).filter(([, status]) => status === "absent") : [];
  const quietStudents = latest?.participationEvents.filter((event) => event.approved && event.type === "quiet") ?? [];
  const reviewDraft = draft?.status === "draft" ? draft : null;
  const draftNeedsReview = Boolean(reviewDraft);
  const draftBlockingWarnings = reviewDraft ? unresolvedBlockingImportWarnings(reviewDraft).length : 0;
  const submittedCheckIns = latest?.submissions?.filter((submission) => submission.status === "submitted").length ?? 0;
  const supportSignalCount = absentStudents.length + quietStudents.length;
  const publishedCompletionRate = completionRate(published);
  const assistantBrief = buildTeacherAssistantBrief({
    hasSessions,
    latestTitle: latest?.title,
    reviewDraftTitle: reviewDraft?.title,
    draftBlockingWarnings,
    submittedCheckIns,
    overdueCount: overdue.length,
    supportSignalCount,
    freeLimitReached,
    publishedCount: published.length,
    completionRate: publishedCompletionRate,
  });
  const assistantActions: TeacherAssistantAction[] = [];
  const assistantDrafts = buildTeacherAssistantDrafts({
    latest,
    reviewDraft,
    overdue,
    absentStudents,
    quietStudents,
  });
  const [draftCopyMessage, setDraftCopyMessage] = useState("");

  const copyAssistantDraft = async (assistantDraft: TeacherAssistantDraft) => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(assistantDraft.body);
      setDraftCopyMessage(`${assistantDraft.title} copied.`);
      window.setTimeout(() => setDraftCopyMessage(""), 2200);
    } catch {
      setDraftCopyMessage("Copy was blocked. Select the draft text and copy it manually.");
    }
  };

  if (reviewDraft) {
    assistantActions.push({
      id: "review-draft",
      icon: draftBlockingWarnings > 0 ? CircleAlert : Sparkles,
      title: draftBlockingWarnings > 0 ? "Review import warnings before publishing" : "Finish the current class draft",
      detail:
        draftBlockingWarnings > 0
          ? `${draftBlockingWarnings} import ${draftBlockingWarnings === 1 ? "warning needs" : "warnings need"} a teacher decision before students see it.`
          : `${reviewDraft.title} is ready for recap, due-date, and student follow-up review.`,
      action: "Review draft",
      onAction: () => navigate("review"),
      tone: draftBlockingWarnings > 0 ? "warning" : "primary",
    });
  }

  if (!hasSessions && !draftNeedsReview) {
    assistantActions.push({
      id: "first-session",
      icon: Wand2,
      title: "Create the first class follow-up",
      detail: "Paste a transcript or notes so every student gets a reviewed recap, tasks, and resources.",
      action: "Start",
      onAction: () => navigate("new-session"),
      tone: "primary",
    });
  }

  if (submittedCheckIns > 0 && latest) {
    assistantActions.push({
      id: "review-submissions",
      icon: CheckCircle2,
      title: `Review ${submittedCheckIns} submitted ${submittedCheckIns === 1 ? "check-in" : "check-ins"}`,
      detail: `${latest.title} has student work ready for teacher feedback.`,
      action: "Open",
      onAction: () => navigate("student-session", { session: latest.id }),
      tone: "primary",
    });
  }

  if (overdue.length > 0 && latest) {
    assistantActions.push({
      id: "overdue-followups",
      icon: Clock3,
      title: `Review ${overdue.length} overdue ${overdue.length === 1 ? "follow-up" : "follow-ups"}`,
      detail: `${latest.title} has reminders that may need a quick teacher nudge.`,
      action: "Open",
      onAction: () => navigate("student-session", { session: latest.id }),
      tone: "warning",
    });
  }

  if (supportSignalCount > 0 && latest) {
    assistantActions.push({
      id: "support-signals",
      icon: AlertTriangle,
      title: `Check ${supportSignalCount} support ${supportSignalCount === 1 ? "signal" : "signals"}`,
      detail: "Quiet and absent signals are grouped for a fast teacher touchpoint before the next class.",
      action: "Analytics",
      onAction: () => navigate("analytics"),
      tone: "warning",
    });
  }

  if (freeLimitReached && assistantActions.length < 3) {
    assistantActions.push({
      id: "free-limit",
      icon: ShieldCheck,
      title: "Today's free session is used",
      detail: "Keep reviewing today's class now; Pro unlocks unlimited daily processing when you are ready.",
      action: "View plan",
      onAction: () => navigate("billing"),
      tone: "calm",
    });
  }

  if (hasSessions && !freeLimitReached && assistantActions.length < 3) {
    assistantActions.push({
      id: "next-session",
      icon: PlusCircle,
      title: "Capture the next class record",
      detail: "Start a fresh transcript or notes pass with your saved classroom context close by.",
      action: "New session",
      onAction: () => navigate("new-session"),
      tone: "calm",
    });
  }

  if (published.length > 0 && assistantActions.length < 3) {
    assistantActions.push({
      id: "trend-review",
      icon: LineChart,
      title: "Scan the follow-through trend",
      detail: "Use completion and participation patterns to plan the next support pass.",
      action: "Analytics",
      onAction: () => navigate("analytics"),
      tone: "calm",
    });
  }

  const visibleAssistantActions = assistantActions.slice(0, 3);

  const pulseIcons = [ClipboardCheck, MessageSquare, CircleAlert, CheckCircle2];
  const latestCompletion = latest ? completionRate([latest]) : 0;

  return (
    <div className="page-stack teacher-dashboard">
      <section className={`dashboard-home-hero ${hasSessions ? "populated" : "empty"}`}>
        <div className="dashboard-home-copy">
          <span className="dashboard-kicker">Classroom follow-through</span>
          <h2>{hasSessions || draftNeedsReview ? assistantBrief.title : "Start with one class record."}</h2>
          <p>
            {hasSessions || draftNeedsReview
              ? assistantBrief.detail
              : "Paste a transcript or notes. ClassLoop will organize the recap, tasks, resources, and student follow-ups for your review."}
          </p>
          <div className="hero-actions" data-tour="dashboard-hero">
            <button
              className="primary-button large"
              data-tour="new-session-button"
              onClick={() => navigate("new-session")}
            >
              <Wand2 size={19} />
              Create a session
            </button>
            {draftNeedsReview && (
              <button className="ghost-button large" onClick={() => navigate("review")}>
                <Sparkles size={18} />
                Continue draft
              </button>
            )}
          </div>
        </div>
        <figure className="dashboard-story-figure">
          <img
            className="dashboard-story-image"
            src="/classloop-teacher-workflow.jpg"
            alt="Class records becoming reviewed recaps, tasks, and resources"
          />
          <figcaption>
            <FileText size={16} />
            Class records become teacher-reviewed follow-ups.
          </figcaption>
        </figure>
      </section>

      {hasSessions && (
        <section className="dashboard-pulse" aria-label="Classroom pulse">
          {assistantBrief.facts.map((fact, index) => {
            const Icon = pulseIcons[index] ?? CheckCircle2;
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

      <section className={`dashboard-home-grid ${hasSessions ? "populated" : "empty"}`}>
        <section className="dashboard-focus" aria-labelledby="dashboard-next-up">
          <header className="dashboard-section-header">
            <div>
              <span>Priority queue</span>
              <h3 id="dashboard-next-up">Next up</h3>
            </div>
            <span className="dashboard-count">{visibleAssistantActions.length}</span>
          </header>
          <div className="assistant-action-list">
            {visibleAssistantActions.map((action) => (
              <AssistantActionItem key={action.id} action={action} />
            ))}
          </div>
          {assistantDrafts.length > 0 && hasSessions && (
            <details className="dashboard-disclosure">
              <summary>
                <span>
                  <MessageSquare size={17} />
                  Copy-ready messages
                </span>
                <ChevronDown size={17} aria-hidden="true" />
              </summary>
              <section className="assistant-draft-list" aria-label="Copy-ready assistant drafts">
                {assistantDrafts.map((assistantDraft) => (
                  <AssistantDraftCard
                    key={assistantDraft.id}
                    assistantDraft={assistantDraft}
                    onCopy={() => void copyAssistantDraft(assistantDraft)}
                  />
                ))}
              </section>
              {draftCopyMessage && (
                <p className="settings-message success" role="status">
                  {draftCopyMessage}
                </p>
              )}
            </details>
          )}
        </section>

        {hasSessions && latest ? (
          <section className="dashboard-latest" aria-labelledby="dashboard-latest-class">
            <header className="dashboard-section-header">
              <div>
                <span>Latest class</span>
                <h3 id="dashboard-latest-class">{latest.title}</h3>
              </div>
              <button className="text-button" onClick={() => navigate("report", { session: latest.id })}>
                Open report
                <ChevronRight size={16} />
              </button>
            </header>
            <div className="dashboard-latest-visual">
              <div
                className="dashboard-completion-ring"
                style={{ "--completion": `${latestCompletion * 3.6}deg` } as CSSProperties}
                role="img"
                aria-label={`${latestCompletion}% student follow-through complete`}
              >
                <span>
                  <strong>{latestCompletion}%</strong>
                  <small>complete</small>
                </span>
              </div>
              <div className="dashboard-latest-facts">
                <span>
                  <strong>{latest.students.length}</strong>
                  <small>students</small>
                </span>
                <span>
                  <strong>{latest.resources.length}</strong>
                  <small>resources</small>
                </span>
                <span>
                  <strong>{attentionCount([latest])}</strong>
                  <small>support signals</small>
                </span>
              </div>
            </div>
            <div className="dashboard-recent-list" aria-label="Recent sessions">
              {sessions.slice(0, 3).map((session) => (
                <button key={session.id} onClick={() => navigate("report", { session: session.id })}>
                  <span>
                    <strong>{session.title}</strong>
                    <small>{formatDate(session.date)}</small>
                  </span>
                  <StatusPill status={session.status === "published" ? "complete" : "in_progress"} />
                </button>
              ))}
            </div>
          </section>
        ) : (
          <section className="dashboard-onboarding" aria-label="How ClassLoop works">
            <header className="dashboard-section-header">
              <div>
                <span>Your first loop</span>
                <h3>Three clear steps</h3>
              </div>
            </header>
            <div className="dashboard-onboarding-flow">
              {[
                { icon: FileText, title: "Bring the record", detail: "Paste a transcript, notes, roster, and links." },
                { icon: Eye, title: "Review the draft", detail: "Check every recap, task, and student preview." },
                { icon: Send, title: "Publish the follow-up", detail: "Students see only what you approve." },
              ].map((step) => {
                const Icon = step.icon;
                return (
                  <article className="dashboard-onboarding-step" key={step.title}>
                    <span aria-hidden="true">
                      <Icon size={20} />
                    </span>
                    <div>
                      <strong>{step.title}</strong>
                      <p>{step.detail}</p>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        )}
      </section>
    </div>
  );
}

type TeacherAssistantAction = {
  id: string;
  icon: typeof LayoutDashboard;
  title: string;
  detail: string;
  action: string;
  onAction: () => void;
  tone: "primary" | "warning" | "calm";
};

type TeacherAssistantDraft = {
  id: string;
  icon: typeof LayoutDashboard;
  title: string;
  label: string;
  body: string;
  tone: "primary" | "warning" | "calm";
};

type TeacherAssistantBrief = {
  title: string;
  detail: string;
  tone: "primary" | "warning" | "calm";
  facts: Array<{
    label: string;
    value: string;
    detail: string;
  }>;
};

function buildTeacherAssistantBrief({
  hasSessions,
  latestTitle,
  reviewDraftTitle,
  draftBlockingWarnings,
  submittedCheckIns,
  overdueCount,
  supportSignalCount,
  freeLimitReached,
  publishedCount,
  completionRate,
}: {
  hasSessions: boolean;
  latestTitle?: string;
  reviewDraftTitle?: string;
  draftBlockingWarnings: number;
  submittedCheckIns: number;
  overdueCount: number;
  supportSignalCount: number;
  freeLimitReached: boolean;
  publishedCount: number;
  completionRate: number;
}): TeacherAssistantBrief {
  const openSupportCount = overdueCount + supportSignalCount;
  const facts = [
    {
      label: "Drafts",
      value: reviewDraftTitle ? "1" : "0",
      detail: reviewDraftTitle ? "Needs review" : "None waiting",
    },
    {
      label: "Check-ins",
      value: submittedCheckIns.toString(),
      detail: submittedCheckIns ? "Ready to review" : "No submissions",
    },
    {
      label: "Support",
      value: openSupportCount.toString(),
      detail: openSupportCount ? "Needs a touchpoint" : "No urgent flags",
    },
    {
      label: "Completion",
      value: `${completionRate}%`,
      detail: publishedCount ? "Across published sessions" : "Starts after publish",
    },
  ];

  if (reviewDraftTitle && draftBlockingWarnings > 0) {
    return {
      title: "Publish is paused until warnings are reviewed.",
      detail: `${reviewDraftTitle} has ${draftBlockingWarnings} unresolved ${draftBlockingWarnings === 1 ? "warning" : "warnings"}, so the safest next move is a quick teacher decision before any student view changes.`,
      tone: "warning",
      facts,
    };
  }

  if (reviewDraftTitle) {
    return {
      title: "A class draft is ready for teacher review.",
      detail: `${reviewDraftTitle} already has the recap, tasks, resources, and student follow-ups drafted. Review the student preview before publishing.`,
      tone: "primary",
      facts,
    };
  }

  if (submittedCheckIns > 0) {
    return {
      title: "Students are waiting on feedback.",
      detail: `${submittedCheckIns} submitted ${submittedCheckIns === 1 ? "check-in is" : "check-ins are"} ready. Reviewing them now closes the loop while the class is still fresh.`,
      tone: "primary",
      facts,
    };
  }

  if (openSupportCount > 0 && latestTitle) {
    return {
      title: "Run a quick support pass before the next class.",
      detail: `${latestTitle} has ${openSupportCount} quiet, absent, or overdue ${openSupportCount === 1 ? "signal" : "signals"} grouped for a fast follow-up pass.`,
      tone: "warning",
      facts,
    };
  }

  if (!hasSessions) {
    return {
      title: "Start by giving ClassLoop one messy class record.",
      detail: "Paste a transcript, notes, roster, and links. ClassLoop will turn them into a teacher-reviewed follow-up loop instead of a blank dashboard.",
      tone: "primary",
      facts,
    };
  }

  if (freeLimitReached) {
    return {
      title: "Today's free generation is used, but review work can continue.",
      detail: "You can still edit, publish, check student views, and scan support signals. Pro is only needed when repeated daily generation becomes the workflow.",
      tone: "calm",
      facts,
    };
  }

  return {
    title: "Today's class loop is clear.",
    detail: "No draft, submitted check-in, or urgent support signal is waiting. Capture the next class record when the next session ends.",
    tone: "calm",
    facts,
  };
}

function compactDraftSentence(value: string | undefined, fallback: string) {
  const cleaned = (value || "").replace(/\s+/g, " ").trim();
  if (!cleaned) return fallback;
  const sentence = cleaned.match(/^(.{24,220}?[.!?])(?:\s|$)/)?.[1];
  return (sentence || cleaned.slice(0, 220)).trim();
}

function dueTextForDraft(dueDate: string | undefined) {
  if (!dueDate?.trim()) return "next class";
  return /^\d{4}-\d{2}-\d{2}$/.test(dueDate) ? formatDate(dueDate) : dueDate;
}

function studentFirstName(student: Student) {
  return student.name.split(/\s+/).filter(Boolean)[0] || student.name;
}

function buildTeacherAssistantDrafts({
  latest,
  reviewDraft,
  overdue,
  absentStudents,
  quietStudents,
}: {
  latest?: Session;
  reviewDraft: Session | null;
  overdue: StudentFollowUp[];
  absentStudents: Array<[string, AttendanceStatus]>;
  quietStudents: ParticipationEvent[];
}): TeacherAssistantDraft[] {
  const drafts: TeacherAssistantDraft[] = [];

  if (reviewDraft) {
    const warningCount = unresolvedBlockingImportWarnings(reviewDraft).length;
    const actionSummary =
      reviewDraft.actionItems
        .slice(0, 2)
        .map((item) => item.title)
        .join(", ") || "student tasks";
    drafts.push({
      id: "draft-review-brief",
      icon: ClipboardCheck,
      title: "Draft review brief",
      label: "Teacher checklist",
      tone: warningCount > 0 ? "warning" : "primary",
      body: `Review ${reviewDraft.title} before publishing.\n\nCheck: ${compactDraftSentence(reviewDraft.recap, "the generated recap")}\nConfirm: ${actionSummary}\nStudent safety: ${warningCount > 0 ? `${warningCount} warning(s) need a teacher decision first.` : "preview student follow-ups before publishing."}`,
    });
  }

  if (latest) {
    const recapLine = compactDraftSentence(latest.recap, "we reviewed the main class ideas and next steps.");
    const nextQuestion = latest.essentialQuestions[0] || latest.actionItems[0]?.title || "the part that felt hardest last time";
    const nextTask =
      latest.actionItems[0]?.title ||
      latest.followUps.find((followUp) => followUp.tasks.length > 0)?.tasks[0] ||
      "the follow-up task";
    const supportCount = overdue.length + absentStudents.length + quietStudents.length;

    drafts.push({
      id: "next-class-opener",
      icon: CalendarDays,
      title: "Next-class opener",
      label: "Say first",
      tone: supportCount > 0 ? "warning" : "calm",
      body: `Opening for the next class:\n\nLast time in ${latest.title}, ${recapLine}\nStart today by checking: ${nextQuestion}.\nThen give everyone 3 minutes to find ${nextTask} and mark what they need help with.`,
    });

    const overdueFollowUp = overdue[0];
    const absentStudentId = absentStudents[0]?.[0];
    const quietEvent = quietStudents[0];
    const targetStudent = overdueFollowUp
      ? studentById(overdueFollowUp.studentId, latest.students)
      : absentStudentId
        ? studentById(absentStudentId, latest.students)
        : quietEvent
          ? studentById(quietEvent.studentId, latest.students)
          : null;

    if (targetStudent && (overdueFollowUp || absentStudentId || quietEvent)) {
      const touchpointReason = overdueFollowUp
        ? `${overdueFollowUp.reminder} Due: ${dueTextForDraft(overdueFollowUp.dueDate)}.`
        : absentStudentId
          ? `You were marked absent for ${latest.title}. Start with the recap and resources, then reply with the part you want me to review.`
          : `I noticed you were quiet during ${latest.title}. Try one quick check-in: what part feels clear, and what part should we revisit?`;
      drafts.push({
        id: "student-touchpoint",
        icon: MessageSquare,
        title: "Student touchpoint",
        label: targetStudent.name,
        tone: overdueFollowUp || absentStudentId ? "warning" : "calm",
        body: `Hi ${studentFirstName(targetStudent)},\n\n${touchpointReason}\n\nI am checking in before the next class so you have a clear next step. Send me one question or mark the task when you are done.`,
      });
    }

    const resourceSummary = latest.resources[0]
      ? `Resource to mention: ${latest.resources[0].title} (${latest.resources[0].url}).`
      : "Resource to mention: use the session resources already attached in ClassLoop.";
    drafts.push({
      id: "class-followup-post",
      icon: Mail,
      title: "Class follow-up post",
      label: "Class-wide",
      tone: "primary",
      body: `Class follow-up for ${latest.title}:\n\n${recapLine}\n\nNext step: ${nextTask}.\n${resourceSummary}\n\nPlease check your ClassLoop follow-up and mark anything that needs teacher help.`,
    });
  }

  if (drafts.length === 0) {
    drafts.push({
      id: "first-session-prompt",
      icon: Wand2,
      title: "First-session prompt",
      label: "Start here",
      tone: "primary",
      body: "Paste one transcript, roster, notes, and resource link. ClassLoop will draft the recap, tasks, student follow-ups, and support signals for teacher review.",
    });
  }

  return drafts.slice(0, 3);
}

function AssistantActionItem({ action }: { action: TeacherAssistantAction }) {
  const Icon = action.icon;
  return (
    <article className={`assistant-action ${action.tone}`}>
      <span>
        <Icon size={17} />
      </span>
      <div>
        <strong>{action.title}</strong>
        <small>{action.detail}</small>
      </div>
      <button className="text-button" type="button" onClick={action.onAction}>
        {action.action}
        <ChevronRight size={16} />
      </button>
    </article>
  );
}

function AssistantDraftCard({
  assistantDraft,
  onCopy,
}: {
  assistantDraft: TeacherAssistantDraft;
  onCopy: () => void;
}) {
  const Icon = assistantDraft.icon;
  return (
    <article className={`assistant-draft ${assistantDraft.tone}`}>
      <span>
        <Icon size={17} />
      </span>
      <div className="assistant-draft-content">
        <div className="assistant-draft-header">
          <div>
            <small>{assistantDraft.label}</small>
            <strong>{assistantDraft.title}</strong>
          </div>
          <button
            className="text-button"
            type="button"
            onClick={onCopy}
            aria-label={`Copy ${assistantDraft.title}`}
          >
            Copy
            <ClipboardCheck size={15} />
          </button>
        </div>
        <p className="assistant-draft-body">{assistantDraft.body}</p>
      </div>
    </article>
  );
}
