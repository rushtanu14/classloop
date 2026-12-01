import type { Session, Student } from "../types";
import {
  AlertTriangle,
  ArrowUpRight,
  BarChart3,
  BookOpen,
  ChevronDown,
  ClipboardCheck,
  Clock3,
  FileText,
  GraduationCap,
  LayoutDashboard,
  LineChart,
  Link as LinkIcon,
  MessageSquare,
  Mic2,
  RefreshCw,
  Search,
  Settings2,
  Target,
  Trash2,
  UserRoundCheck,
  Users,
  UserX,
} from "lucide-react";
import { slugify } from "../transcript";
import { useEffect, useRef, useState } from "react";
import { isFollowUpOverdue } from "../data";
import {
  attendanceLabel,
  completionRate,
  downloadTextFile,
  isFollowUpDone,
  statusLabel,
  studentById,
} from "../app/session";
import { csvEscape, formatDate, normalizeEmail, safeHttpUrl } from "../app/utils";
import { Avatar, EmptyState, Panel, StatusPill } from "../app/ui";
import { getParam, navigate } from "../app/routing";

function classParticipationRate(session: Session) {
  const activeIds = new Set(
    session.participationEvents
      .filter((event) => event.approved && !["quiet", "absent"].includes(event.type))
      .map((event) => event.studentId)
      // A student marked absent after the parser captured their chat lines is not in the present count.
      .filter((studentId) => session.attendance[studentId] !== "absent"),
  );
  const present = Object.entries(session.attendance).filter(([, status]) => status !== "absent").length;
  if (!present) return 0;
  return Math.min(100, Math.round((activeIds.size / present) * 100));
}

function sessionFollowThroughCsv(session: Session) {
  const rows = [
    ["Student", "Email", "Attendance", "Status", "Readiness", "Due date", "Reminder"].map(csvEscape).join(","),
    ...session.followUps.map((followUp) => {
      const student = studentById(followUp.studentId, session.students);
      return [
        student.name,
        student.email,
        attendanceLabel(session.attendance[student.id] ?? "present"),
        statusLabel(followUp.status),
        String(followUp.score),
        followUp.dueDate,
        followUp.reminder,
      ]
        .map(csvEscape)
        .join(",");
    }),
  ];
  return rows.join("\n");
}

function MetricCard({
  icon: Icon,
  label,
  value,
  detail,
  accent,
}: {
  icon: typeof LayoutDashboard;
  label: string;
  value: string;
  detail: string;
  accent: "green" | "blue" | "amber" | "rose";
}) {
  return (
    <article className={`metric-card ${accent}`}>
      <div className="metric-icon">
        <Icon size={20} />
      </div>
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </article>
  );
}

function AttentionItem({
  icon: Icon,
  title,
  detail,
}: {
  icon: typeof AlertTriangle;
  title: string;
  detail: string;
}) {
  return (
    <div className="attention-item">
      <span>
        <Icon size={17} />
      </span>
      <div>
        <strong>{title}</strong>
        <small>{detail}</small>
      </div>
    </div>
  );
}

export function SessionReport({
  sessions,
  fallback,
  editSession,
  deleteSession,
}: {
  sessions: Session[];
  fallback?: Session;
  editSession: (session: Session) => void;
  deleteSession: (session: Session) => void | Promise<void>;
}) {
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportButtonRef = useRef<HTMLButtonElement>(null);
  const exportMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (exportMenuOpen) exportMenuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [exportMenuOpen]);
  const sessionId = getParam("session");
  const requestedSession = sessionId ? sessions.find((item) => item.id === sessionId) : undefined;
  // A purged, deleted or bookmarked session id falls back to the latest report and says so,
  // instead of telling a teacher with sessions that there are none.
  const requestedSessionMissing = Boolean(sessionId && !requestedSession);
  const session = requestedSession ?? fallback;

  if (!session) {
    return (
      <EmptyState
        icon={ClipboardCheck}
        title="No sessions yet"
        detail="Create a session to see the teacher report."
        action="Create new session"
        onAction={() => navigate("new-session")}
      />
    );
  }

  const activeSignals = session.participationEvents.filter((event) => event.approved);
  const absent = Object.entries(session.attendance).filter(([, status]) => status === "absent");
  const quiet = activeSignals.filter((event) => event.type === "quiet");

  return (
    <div className="page-stack">
      {requestedSessionMissing && (
        <p className="settings-message" role="status">
          That session was not found. It may have been deleted or removed by data retention, so this is your latest
          report.
        </p>
      )}
      <section className="report-hero">
        <div>
          <span className="eyebrow">{formatDate(session.date)}</span>
          <h2>{session.title}</h2>
          <p>{session.recap}</p>
        </div>
        <div className="report-actions">
          <button className="ghost-button" onClick={() => editSession(session)}>
            <Settings2 size={17} />
            Edit session
          </button>
          <div className="report-export">
            <button
              ref={exportButtonRef}
              className="ghost-button"
              type="button"
              aria-haspopup="menu"
              aria-expanded={exportMenuOpen}
              onClick={() => setExportMenuOpen((current) => !current)}
            >
              <ArrowUpRight size={17} />
              Export
              <ChevronDown size={16} />
            </button>
            {exportMenuOpen && (
              <div
                ref={exportMenuRef}
                className="report-export-menu"
                role="menu"
                aria-label="Export options"
                // Safari and macOS Firefox do not focus a pressed button, so the blur below would close the menu before the click.
                onMouseDown={(event) => event.preventDefault()}
                onKeyDown={(event) => {
                  const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
                  const index = items.indexOf(document.activeElement as HTMLElement);
                  if (event.key === "Escape") {
                    event.preventDefault();
                    setExportMenuOpen(false);
                    exportButtonRef.current?.focus();
                  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    items[(index + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
                  }
                }}
                onBlur={(event) => {
                  // Close when focus leaves the menu and its toggle button (Tab away or click elsewhere).
                  if (!event.currentTarget.parentElement?.contains(event.relatedTarget as Node | null)) setExportMenuOpen(false);
                }}
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setExportMenuOpen(false);
                    downloadTextFile(
                      `${slugify(session.title, "classloop-session")}.json`,
                      JSON.stringify(session, null, 2),
                      "application/json",
                    );
                  }}
                >
                  <ArrowUpRight size={16} />
                  Download JSON
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setExportMenuOpen(false);
                    downloadTextFile(
                      `${slugify(session.title, "classloop-follow-through")}.csv`,
                      sessionFollowThroughCsv(session),
                      "text/csv",
                    );
                  }}
                >
                  <FileText size={16} />
                  Download CSV
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setExportMenuOpen(false);
                    window.print();
                  }}
                >
                  <ClipboardCheck size={16} />
                  Print report
                </button>
              </div>
            )}
          </div>
          <button className="ghost-button danger" type="button" onClick={() => deleteSession(session)}>
            <Trash2 size={17} />
            Delete session
          </button>
          <button className="primary-button" onClick={() => navigate("student")}>
            <GraduationCap size={17} />
            View student dashboard
          </button>
        </div>
      </section>

      <section className="metric-grid">
        <MetricCard
          icon={UserRoundCheck}
          label="Present"
          value={`${session.students.length - absent.length}/${session.students.length}`}
          detail="Roster attendance"
          accent="green"
        />
        <MetricCard
          icon={MessageSquare}
          label="Signals"
          value={activeSignals.length.toString()}
          detail="Approved participation events"
          accent="blue"
        />
        <MetricCard icon={UserX} label="Absent" value={absent.length.toString()} detail="Catch-up assigned" accent="amber" />
        <MetricCard icon={Mic2} label="Quiet flags" value={quiet.length.toString()} detail="Private support" accent="rose" />
      </section>

      <section className="content-grid two-columns align-start">
        <Panel title="Essential questions" icon={BookOpen}>
          <div className="question-chips">
            {session.essentialQuestions.map((question) => (
              <span key={question}>{question}</span>
            ))}
          </div>
        </Panel>

        <Panel title="Resources" icon={LinkIcon}>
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

      <Panel title="Follow-through tracker" icon={Target}>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Student</th>
                <th>Attendance</th>
                <th>Follow-up</th>
                <th>Due</th>
                <th>Status</th>
                <th>Readiness</th>
              </tr>
            </thead>
            <tbody>
              {session.followUps.map((followUp) => {
                const student = studentById(followUp.studentId, session.students);
                return (
                  <tr key={followUp.studentId}>
                    <td>
                      <span className="table-student">
                        <Avatar student={student} />
                        {student.name}
                      </span>
                    </td>
                    <td>{attendanceLabel(session.attendance[student.id] ?? "present")}</td>
                    <td>{followUp.reminder}</td>
                    <td>{formatDate(followUp.dueDate)}</td>
                    <td>
                      <StatusPill status={followUp.status} />
                    </td>
                    <td>
                      <ProgressBar value={followUp.score} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>

      {(session.publishAudit ?? []).length > 0 && (
        <Panel title="Publish audit" icon={ClipboardCheck}>
          <div className="publish-audit-list">
            {(session.publishAudit ?? []).map((entry, index) => {
              const auditStudent = entry.studentId ? studentById(entry.studentId, session.students) : null;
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
      )}
    </div>
  );
}

export function TeacherAnalytics({ sessions }: { sessions: Session[] }) {
  const published = sessions.filter((session) => session.status === "published");

  if (!published.length) {
    return (
      <EmptyState
        icon={BarChart3}
        title="No analytics yet"
        detail="Participation, completion, and follow-through reports appear after the first session is published."
        action="Create a session"
        onAction={() => navigate("new-session")}
      />
    );
  }

  const latest = published[0];
  const totalFollowUps = published.flatMap((session) => session.followUps);
  const completed = totalFollowUps.filter((followUp) => isFollowUpDone(followUp.status)).length;
  const overdue = totalFollowUps.filter((followUp) => isFollowUpOverdue(followUp)).length;
  // One learner per roster email (id only when there is no email): ids are per-session slugs, so the same
  // student can carry different ids and two same-name students in different classes can share one.
  const learners = new Map<string, { student: Student; appearances: Array<{ session: Session; studentId: string }> }>();
  for (const session of published) {
    for (const student of session.students) {
      const key = normalizeEmail(student.email) || `id:${student.id}`;
      const learner = learners.get(key) ?? { student, appearances: [] };
      learner.appearances.push({ session, studentId: student.id });
      learners.set(key, learner);
    }
  }
  const participationTotals = Array.from(learners, ([key, { student, appearances }]) => {
    const events = appearances.flatMap(({ session, studentId }) =>
      session.participationEvents.filter(
        (event) => event.studentId === studentId && event.approved && !["quiet", "absent"].includes(event.type),
      ),
    );
    const followUps = appearances.flatMap(({ session, studentId }) =>
      session.followUps.filter((followUp) => followUp.studentId === studentId),
    );
    const avgScore = followUps.length
      ? Math.round(followUps.reduce((sum, followUp) => sum + followUp.score, 0) / followUps.length)
      : 0;
    return {
      key,
      student,
      eventCount: events.filter((event) => !["quiet", "absent"].includes(event.type)).length,
      quiet: events.filter((event) => event.type === "quiet").length,
      absent: appearances.filter(({ session, studentId }) => session.attendance[studentId] === "absent").length,
      followUpCount: followUps.length,
      avgScore,
    };
  });

  return (
    <div className="page-stack">
      <section className="analytics-header">
        <div>
          <span className="eyebrow">Participation and follow-through</span>
          <h2>See who spoke, who needs support, and who completed the loop.</h2>
          <p>
            These analytics stay private to you and focused on support, not public ranking.
          </p>
        </div>
        <button className="ghost-button" onClick={() => navigate("new-session")}>
          <RefreshCw size={17} />
          Process another session
        </button>
      </section>

      <section className="metric-grid">
        <MetricCard icon={Target} label="Completion" value={`${completionRate(published)}%`} detail={`${completed} finished`} accent="green" />
        <MetricCard
          icon={MessageSquare}
          label="Latest participation"
          value={latest ? `${classParticipationRate(latest)}%` : "0%"}
          detail="Present students with signals"
          accent="blue"
        />
        <MetricCard icon={Clock3} label="Overdue" value={overdue.toString()} detail="Needs follow-up" accent="amber" />
        <MetricCard icon={Users} label="Tracked learners" value={learners.size.toString()} detail="Current roster" accent="rose" />
      </section>

      <section className="content-grid two-columns align-start">
        <Panel title="Participation distribution" icon={BarChart3}>
          <div className="analytics-bars">
            {participationTotals.map(({ key, student, eventCount, quiet, absent }) => (
              <div key={key} className="analytics-bar-row">
                <span>{student.name.split(" ")[0]}</span>
                <div>
                  <i style={{ width: eventCount > 0 ? `${Math.min(eventCount * 22, 100)}%` : "0%" }} />
                </div>
                <small>{eventCount} signals</small>
                {(quiet > 0 || absent > 0) && (
                  <em>
                    {quiet > 0 ? "Quiet" : ""}
                    {quiet > 0 && absent > 0 ? " · " : ""}
                    {absent > 0 ? "Absent" : ""}
                  </em>
                )}
              </div>
            ))}
          </div>
        </Panel>
        <Panel title="Follow-through readiness" icon={LineChart}>
          <p className="panel-helper">
            Readiness starts at 52% for present students, 45% for late students, and 22% for absent students. ClassLoop
            adds 6 for useful chat, 7 for asking a question, and 13 for answering. It subtracts 18 for quiet and 16 for
            a possible misconception. The analytics page averages those session scores for each student. The action
            queue lists quiet or absent students and anyone averaging below 52%, the starting score for a present student.
          </p>
          <div className="readiness-list">
            {participationTotals.map(({ key, student, avgScore }) => (
              <div key={key} className="readiness-row">
                <span className="table-student">
                  <Avatar student={student} />
                  {student.name}
                </span>
                <ProgressBar value={avgScore} />
              </div>
            ))}
          </div>
        </Panel>
      </section>

      <Panel title="Teacher action queue" icon={Search}>
        <div className="action-queue">
          {participationTotals
            // Below the present-student baseline (52) still catches misconception (36) and late (45) scores
            // without flagging every untouched present student.
            .filter((row) => row.quiet || row.absent || (row.followUpCount > 0 && row.avgScore < 52))
            .map((row) => (
              <AttentionItem
                key={row.key}
                icon={row.absent ? UserX : row.quiet ? Mic2 : AlertTriangle}
                title={`${row.student.name} may need a teacher touchpoint`}
                detail={
                  row.absent
                    ? "Missed a recent session and has assigned catch-up."
                    : row.quiet
                      ? "Quiet participation pattern detected."
                      : "Follow-through readiness averages below 52%, the starting score for a present student."
                }
              />
            ))}
        </div>
      </Panel>
    </div>
  );
}

function ProgressBar({ value }: { value: number }) {
  const clampedValue = Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : 0;
  return (
    <div className="progress-bar" role="progressbar" aria-label="Completion" aria-valuemin={0} aria-valuemax={100} aria-valuenow={clampedValue}>
      <span style={{ width: `${clampedValue}%` }} />
      <small>{clampedValue}%</small>
    </div>
  );
}
