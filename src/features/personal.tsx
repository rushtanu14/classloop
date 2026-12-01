import type { PersonalMeeting, PersonalTask, PersonalTaskStatus, StructuredTranscript } from "../types";
import {
  ArrowUpRight,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  Download,
  FileText,
  Lightbulb,
  Link as LinkIcon,
  ListChecks,
  Mail,
  PlusCircle,
  Send,
  Sparkles,
  Trash2,
  UploadCloud,
  Wand2,
} from "lucide-react";
import { createStructuredTranscriptFromText, slugify } from "../transcript";
import { readTranscriptFileText, transcriptFileMaxBytes } from "../data";
import { useState } from "react";
import { formatDate } from "../app/utils";
import { getParam, navigate } from "../app/routing";
import { EmptyState, InlineEmpty, Panel, TemplateLinkCard } from "../app/ui";
import { downloadTextFile, isTextTranscriptFile, transcriptTooLargeMessage } from "../app/session";
import { StructuredTranscriptPanel } from "../app/shared-panels";

function personalTaskStatusLabel(status: PersonalTaskStatus) {
  const labels: Record<PersonalTaskStatus, string> = {
    todo: "To do",
    in_progress: "In progress",
    complete: "Complete",
  };
  return labels[status];
}

function googleCalendarTimestamp(value: string) {
  return value.replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function personalCalendarUrl(meeting: PersonalMeeting) {
  if (!meeting.nextMeeting) return "";
  const { nextMeeting } = meeting;
  const start = new Date(`${nextMeeting.date}T${nextMeeting.time || "09:00"}:00`);
  if (Number.isNaN(start.getTime())) return "";
  const end = new Date(start.getTime() + nextMeeting.durationMinutes * 60_000);
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: nextMeeting.title,
    details: nextMeeting.description,
    dates: `${googleCalendarTimestamp(start.toISOString())}/${googleCalendarTimestamp(end.toISOString())}`,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

function personalMailtoUrl(meeting: PersonalMeeting) {
  if (!meeting.emailDraft) return "";
  const recipients = meeting.emailDraft.recipients.map((recipient) => encodeURIComponent(recipient.trim())).join(",");
  const subject = encodeURIComponent(meeting.emailDraft.subject);
  const body = encodeURIComponent(meeting.emailDraft.body);
  return `mailto:${recipients}?subject=${subject}&body=${body}`;
}

export function PersonalDashboard({ meetings }: { meetings: PersonalMeeting[] }) {
  const openTasks = meetings.flatMap((meeting) => meeting.tasks).filter((task) => task.status !== "complete");
  const completedTasks = meetings.flatMap((meeting) => meeting.tasks).filter((task) => task.status === "complete");
  const latest = meetings[0];
  const hasMeetings = meetings.length > 0;
  const nextDue = openTasks.find((task) => task.dueDateText.trim())?.dueDateText || "None";
  const personalPulse = [
    { icon: FileText, label: "Meetings", value: meetings.length.toString(), detail: "Personal records" },
    { icon: ListChecks, label: "Open tasks", value: openTasks.length.toString(), detail: "Still active" },
    { icon: CheckCircle2, label: "Completed", value: completedTasks.length.toString(), detail: "Closed loops" },
    { icon: CalendarDays, label: "Next due", value: nextDue, detail: "From your minutes" },
  ];

  return (
    <div className="page-stack personal-page personal-dashboard">
      <section className="dashboard-hero personal-hero">
        <div className="hero-copy">
          <span className="eyebrow">Personal meetings</span>
          <h2>{hasMeetings ? "Keep every meeting moving." : "Start with one meeting record."}</h2>
          <p>
            Paste meeting minutes once. ClassLoop will organize your recap, questions, resources, and next steps.
          </p>
          <div className="hero-actions">
            <button className="primary-button large" onClick={() => navigate("new-personal-meeting")}>
              <PlusCircle size={19} />
              New personal meeting
            </button>
            {hasMeetings && (
              <button className="ghost-button large" onClick={() => navigate("personal-meetings")}>
                <ClipboardCheck size={18} />
                View meeting history
              </button>
            )}
          </div>
        </div>
        {hasMeetings && (
          <div className="personal-hero-panel">
            <span className="eyebrow">Latest recap</span>
            <strong>{latest.title}</strong>
            <p>{latest.recap}</p>
          </div>
        )}
        {!hasMeetings && (
          <div className="personal-workflow-visual" role="img" aria-label="Meeting minutes becoming a recap and task list">
            <span>
              <FileText size={22} />
              <strong>Minutes</strong>
            </span>
            <ChevronRight size={22} aria-hidden="true" />
            <div>
              <span>
                <ClipboardCheck size={18} />
                Recap
              </span>
              <span>
                <ListChecks size={18} />
                Tasks
              </span>
            </div>
          </div>
        )}
      </section>

      {hasMeetings && (
        <section className="dashboard-pulse personal-pulse" aria-label="Personal meeting pulse">
          {personalPulse.map((fact) => {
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

      {hasMeetings && (
        <section className="dashboard-latest personal-recent" aria-labelledby="personal-recent-title">
          <header className="dashboard-section-header">
            <div>
              <span>History</span>
              <h3 id="personal-recent-title">Recent personal meetings</h3>
            </div>
            <button className="text-button" onClick={() => navigate("personal-meetings")}>
              Open history
              <ChevronRight size={16} />
            </button>
          </header>
          <div className="dashboard-recent-list">
            {meetings.slice(0, 5).map((meeting) => (
              <button
                key={meeting.id}
                onClick={() => navigate("personal-meetings", { meeting: meeting.id })}
              >
                <span>
                  <strong>{meeting.title}</strong>
                  <small>
                    {formatDate(meeting.date)} · {meeting.tasks.filter((task) => task.status !== "complete").length} open tasks
                  </small>
                </span>
                <span className="status-pill in_progress">Personal</span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

export function NewPersonalMeeting({
  onCreate,
  personalTemplateCopyUrl,
}: {
  onCreate: (title: string, minutes: string, structuredTranscript?: StructuredTranscript) => void;
  personalTemplateCopyUrl?: string;
}) {
  const [title, setTitle] = useState("");
  const [minutes, setMinutes] = useState("");
  const [error, setError] = useState("");
  const [structuredTranscript, setStructuredTranscript] = useState<StructuredTranscript | undefined>();
  const [uploadedRecordingName, setUploadedRecordingName] = useState("");
  const [whisperStatus, setWhisperStatus] = useState("");
  const personalMinutePlaceholder = [
    "Meeting title:",
    "Date:",
    "Context:",
    "",
    "Resources:",
    "- ",
    "",
    "Questions:",
    "- ",
    "",
    "Due dates:",
    "- ",
    "",
    "Minutes:",
    "- Paste notes, decisions, action items, and follow-ups here.",
  ].join("\n");

  const generate = () => {
    if (minutes.trim().length < 20) {
      setError("Paste the meeting minutes before generating your personal recap.");
      return;
    }
    const tooLargeMessage = transcriptTooLargeMessage(minutes);
    if (tooLargeMessage) {
      setError(tooLargeMessage);
      return;
    }
    setError("");
    onCreate(
      title,
      minutes,
      structuredTranscript ??
        createStructuredTranscriptFromText(minutes, {
          title: `${title || "Personal meeting"} transcript`,
          source: "paste",
        }),
    );
  };

  const handlePersonalRecordingFile = async (file?: File) => {
    if (!file) return;
    setUploadedRecordingName(file.name);
    setError("");
    if (isTextTranscriptFile(file)) {
      try {
        const text = await readTranscriptFileText(file);
        if (!text.trim()) {
          setWhisperStatus(`${file.name} is empty. Choose another transcript or paste meeting minutes.`);
          return;
        }
        setMinutes(text);
        setStructuredTranscript(
          createStructuredTranscriptFromText(text, {
            title: `${title || file.name} transcript`,
            source: "file",
          }),
        );
        setWhisperStatus(`Loaded ${file.name}.`);
      } catch (readError) {
        setError(
          file.size > transcriptFileMaxBytes && readError instanceof Error
            ? readError.message
            : `ClassLoop could not read ${file.name}. Choose a text transcript or paste the minutes.`,
        );
      }
      return;
    }

    setWhisperStatus("Upload a .txt, .vtt, or .srt transcript. ClassLoop does not send recordings to a paid transcription service.");
  };

  return (
    <div className="page-stack personal-page">
      <section className="import-layout personal-import-layout">
        <div className="import-main">
          <div className="section-heading">
            <span className="eyebrow">Personal meeting</span>
            <h2>Paste minutes and generate your follow-through.</h2>
            <p>Use one meeting record with title, date, context, resources, questions, and due dates.</p>
          </div>

          <div className="form-grid">
            <label className="field wide">
              <span>Meeting title</span>
              <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Product sync, client check-in, team standup" />
            </label>
            <label className="upload-zone wide">
              <UploadCloud size={24} />
              <strong>{uploadedRecordingName || "Upload a meeting transcript"}</strong>
              <small>Use a .txt, .vtt, or .srt export. Transcripts stay on your device.</small>
              <input
                type="file"
                accept=".txt,.vtt,.srt,text/plain,text/vtt"
                onChange={(event) => handlePersonalRecordingFile(event.target.files?.[0])}
              />
            </label>
            <label className="field paste-field large-paste wide">
              <span>Paste meeting minutes</span>
              <textarea
                value={minutes}
                onChange={(event) => {
                  setMinutes(event.target.value);
                  setStructuredTranscript(undefined);
                }}
                placeholder={personalMinutePlaceholder}
              />
            </label>
            {whisperStatus && <p className="capture-message wide" role="status">{whisperStatus}</p>}
          </div>
        </div>

        <aside className="import-summary">
          <div className="summary-card">
            <span className="summary-icon">
              <Sparkles size={22} />
            </span>
            <h3>Personal draft will include</h3>
            <ul>
              <li>Meeting recap</li>
              <li>Your tasks</li>
              <li>Status controls</li>
              <li>Due date text boxes</li>
              <li>Questions and resources</li>
            </ul>
            <button className="primary-button full" type="button" onClick={generate}>
              <Wand2 size={18} />
              Generate draft
            </button>
            <TemplateLinkCard
              title="Google Docs personal template"
              detail="Make a copy, fill in meeting title, date, context, resources, questions, due dates, then paste it here."
              url={personalTemplateCopyUrl}
            />
            {error && <p className="settings-message">{error}</p>}
          </div>
        </aside>
      </section>
    </div>
  );
}

export function PersonalMeetingsPage({
  meetings,
  onUpdateTask,
  onDeleteMeeting,
}: {
  meetings: PersonalMeeting[];
  onUpdateTask: (meetingId: string, taskId: string, changes: Partial<PersonalTask>) => void;
  onDeleteMeeting: (meetingId: string) => void;
}) {
  const selectedMeetingId = getParam("meeting") ?? meetings[0]?.id ?? "";
  const selectedMeeting = meetings.find((meeting) => meeting.id === selectedMeetingId) ?? meetings[0];

  if (!selectedMeeting) {
    return (
      <EmptyState
        icon={FileText}
        title="No personal meetings yet"
        detail="Generate a personal meeting from pasted minutes to see recaps and tasks here."
        action="New personal meeting"
        onAction={() => navigate("new-personal-meeting")}
      />
    );
  }

  return (
    <div className="page-stack personal-page">
      <section className="review-banner personal-review-banner">
        <div>
          <span className="eyebrow">Personal meeting review</span>
          <h2>{selectedMeeting.title}</h2>
          <p>
            {formatDate(selectedMeeting.date)} · {selectedMeeting.tasks.filter((task) => task.status !== "complete").length} open tasks
          </p>
        </div>
        <div className="review-actions">
          <button className="ghost-button" type="button" onClick={() => onDeleteMeeting(selectedMeeting.id)}>
            <Trash2 size={17} />
            Delete
          </button>
          <button className="primary-button" type="button" onClick={() => navigate("new-personal-meeting")}>
            <PlusCircle size={17} />
            New meeting
          </button>
        </div>
      </section>

      <section className="content-grid align-start">
        <Panel title="Meeting history" icon={CalendarDays}>
          <div className="session-list">
            {meetings.map((meeting) => (
              <button
                key={meeting.id}
                className={meeting.id === selectedMeeting.id ? "session-row active" : "session-row"}
                onClick={() => navigate("personal-meetings", { meeting: meeting.id })}
              >
                <span className="session-icon">
                  <FileText size={18} />
                </span>
                <span>
                  <strong>{meeting.title}</strong>
                  <small>
                    {formatDate(meeting.date)} · {meeting.tasks.length} tasks
                  </small>
                </span>
              </button>
            ))}
          </div>
        </Panel>

        <div className="page-stack">
          <Panel title="Recap" icon={FileText}>
            <div className="personal-recap">
              <p>{selectedMeeting.recap}</p>
              {selectedMeeting.context && (
                <div>
                  <strong>Context</strong>
                  <span>{selectedMeeting.context}</span>
                </div>
              )}
            </div>
          </Panel>

          <StructuredTranscriptPanel
            transcript={selectedMeeting.structuredTranscript}
            emptyDetail="Paste minutes or upload a transcript to keep a cleaned, speaker-labeled transcript with this meeting."
          />

          <PersonalFollowThroughPanel key={selectedMeeting.id} meeting={selectedMeeting} />

          <Panel title="Tasks" icon={ListChecks}>
            <div className="personal-task-list">
              {selectedMeeting.tasks.map((task) => (
                <article key={task.id} className="personal-task-row">
                  <div>
                    <strong>{task.title}</strong>
                    <small>{task.source}</small>
                  </div>
                  <label className="field compact">
                    <span>Status</span>
                    <select
                      value={task.status}
                      onChange={(event) =>
                        onUpdateTask(selectedMeeting.id, task.id, {
                          status: event.target.value as PersonalTaskStatus,
                        })
                      }
                      aria-label={`Status for ${task.title}`}
                    >
                      <option value="todo">To do</option>
                      <option value="in_progress">In progress</option>
                      <option value="complete">Complete</option>
                    </select>
                  </label>
                  <label className="field compact">
                    <span>Due date</span>
                    <input
                      value={task.dueDateText}
                      onChange={(event) => onUpdateTask(selectedMeeting.id, task.id, { dueDateText: event.target.value })}
                      placeholder="Friday, 5/29, next week"
                      aria-label={`Due date for ${task.title}`}
                    />
                  </label>
                  <span className={`status-pill ${task.status}`}>{personalTaskStatusLabel(task.status)}</span>
                </article>
              ))}
            </div>
          </Panel>

          <section className="content-grid two-columns">
            <Panel title="Questions" icon={Lightbulb}>
              {selectedMeeting.questions.length ? (
                <div className="bullet-stack">
                  {selectedMeeting.questions.map((question) => (
                    <span key={question}>{question}</span>
                  ))}
                </div>
              ) : (
                <InlineEmpty icon={Lightbulb} title="No questions found" detail="Questions from pasted minutes appear here." />
              )}
            </Panel>
            <Panel title="Resources" icon={LinkIcon}>
              {selectedMeeting.resources.length ? (
                <div className="bullet-stack">
                  {selectedMeeting.resources.map((resource) => (
                    <a key={resource.id} href={resource.url} target="_blank" rel="noreferrer">
                      {resource.title}
                    </a>
                  ))}
                </div>
              ) : (
                <InlineEmpty icon={LinkIcon} title="No resources found" detail="Links from the resources section appear here." />
              )}
            </Panel>
          </section>
        </div>
      </section>
    </div>
  );
}

function PersonalFollowThroughPanel({ meeting }: { meeting: PersonalMeeting }) {
  const [emailPermissionGranted, setEmailPermissionGranted] = useState(false);
  const [message, setMessage] = useState("");
  const calendarUrl = personalCalendarUrl(meeting);
  const mailtoUrl = personalMailtoUrl(meeting);
  const docsSummary = meeting.docsSummary;

  const copyDocsSummary = async () => {
    if (!docsSummary) return;
    try {
      await navigator.clipboard.writeText(docsSummary.body);
      setMessage("Docs summary copied. Open Google Docs and paste it into the new Drive document.");
    } catch {
      setMessage("Copy failed. Download the summary and upload it to Drive.");
    }
  };

  const openEmailDraft = () => {
    if (!emailPermissionGranted) {
      setMessage("Approve the email draft before opening your mail app.");
      return;
    }
    if (!mailtoUrl) {
      setMessage("No email draft is available for this meeting.");
      return;
    }
    window.location.href = mailtoUrl;
  };

  return (
    <Panel title="Follow-through automations" icon={Sparkles}>
      <div className="personal-automation-grid">
        <article className="personal-automation-card">
          <div>
            <CalendarDays size={18} />
            <strong>Next Google Calendar meeting</strong>
            <small>
              {meeting.nextMeeting
                ? `${meeting.nextMeeting.title} · ${meeting.nextMeeting.date} at ${meeting.nextMeeting.time}`
                : "No next meeting suggestion yet."}
            </small>
          </div>
          <button className="ghost-button" type="button" disabled={!calendarUrl} onClick={() => window.open(calendarUrl, "_blank", "noopener,noreferrer")}>
            <CalendarDays size={17} />
            Add to Calendar
          </button>
        </article>

        <article className="personal-automation-card">
          <div>
            <FileText size={18} />
            <strong>Google Drive Docs summary</strong>
            <small>{docsSummary ? docsSummary.title : "No Docs summary generated yet."}</small>
          </div>
          <div className="inline-button-row">
            <button className="ghost-button" type="button" disabled={!docsSummary} onClick={copyDocsSummary}>
              <ClipboardCheck size={17} />
              Copy summary
            </button>
            <button className="ghost-button" type="button" disabled={!docsSummary} onClick={() => window.open("https://docs.new", "_blank", "noopener,noreferrer")}>
              <ArrowUpRight size={17} />
              Open Docs
            </button>
            <button
              className="ghost-button"
              type="button"
              disabled={!docsSummary}
              onClick={() =>
                docsSummary &&
                downloadTextFile(`${slugify(docsSummary.title, "meeting-summary")}.md`, docsSummary.body, "text/markdown")
              }
            >
              <Download size={17} />
              Download
            </button>
          </div>
        </article>

        <article className="personal-automation-card">
          <div>
            <Mail size={18} />
            <strong>Email follow-up draft</strong>
            <small>
              {meeting.emailDraft?.recipients.length
                ? `${meeting.emailDraft.recipients.length} recipient${meeting.emailDraft.recipients.length === 1 ? "" : "s"} detected`
                : "No recipients detected. You can add recipients in the mail draft."}
            </small>
          </div>
          <label className="switch-row">
            <input
              type="checkbox"
              checked={emailPermissionGranted}
              onChange={(event) => setEmailPermissionGranted(event.target.checked)}
            />
            <span>
              <strong>I reviewed and approve opening this email draft</strong>
              <small>ClassLoop will never send this individual email without this permission step.</small>
            </span>
          </label>
          <button className="primary-button" type="button" onClick={openEmailDraft} disabled={!emailPermissionGranted || !meeting.emailDraft}>
            <Send size={17} />
            Open email draft
          </button>
        </article>
      </div>
      {message && <p className="settings-message">{message}</p>}
    </Panel>
  );
}
