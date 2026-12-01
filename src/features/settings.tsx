import { getBackendStatus } from "../cloud";
import type { ClassGroup, RosterTemplate, Session } from "../types";
import {
  BarChart3,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  GraduationCap,
  Link2,
  ListChecks,
  Mic2,
  Palette,
  PlusCircle,
  Search,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  UploadCloud,
} from "lucide-react";
import { partitionSessionsAndDraftByRetention } from "../retention";
import { useState } from "react";
import type {
  Account,
  AuditLogEntry,
  AuthSession,
  CloudCopySyncResult,
  PrivacySettings,
  RouteKey,
  ThemeKey,
  ThemeSettings,
} from "../app/types";
import { Panel } from "../app/ui";
import { downloadTextFile } from "../app/session";
import { formatDate } from "../app/utils";
import { navigate } from "../app/routing";
import { accentOptions, defaultTheme, safeBackgroundUrl, themePresets } from "../app/theme";

// The client cannot tell whether a cloud copy exists, so only say it may be untouched.
function cloudCopyUnchangedNote(result: CloudCopySyncResult) {
  if (result === "synced" || !getBackendStatus().supabaseConfigured) return "";
  if (result === "failed") return " The ClassLoop cloud copy could not be updated, so another device may still restore this data.";
  if (result === "pro_required")
    return " Any ClassLoop cloud copy was not changed because cloud sync is a Pro feature; to remove it there, use Delete cloud copy in Plan options, or upgrade to Pro and repeat this.";
  return " Any ClassLoop cloud copy was not changed because cloud sync is not signed in on this device; sign in to cloud sync and repeat this to remove it there.";
}

export function PrivacyControlsPage({
  auth,
  sessions,
  draft,
  classGroups,
  rosterTemplates,
  account,
  privacySettings,
  setPrivacySettings,
  auditLog,
  appendAudit,
  purgeExpiredSessions,
  clearClassData,
}: {
  auth: AuthSession;
  sessions: Session[];
  draft: Session | null;
  classGroups: ClassGroup[];
  rosterTemplates: RosterTemplate[];
  account?: Account;
  privacySettings: PrivacySettings;
  setPrivacySettings: React.Dispatch<React.SetStateAction<PrivacySettings>>;
  auditLog: AuditLogEntry[];
  appendAudit: (action: string, detail: string, actor?: AuthSession | null) => void;
  purgeExpiredSessions: () => Promise<{ deleted: number; cloud: CloudCopySyncResult }>;
  clearClassData: () => Promise<CloudCopySyncResult>;
}) {
  const [statusMessage, setStatusMessage] = useState("");
  const [busyAction, setBusyAction] = useState<"retention" | "delete" | "">("");
  const exportData = () => {
    const exportAccount = account
      ? (({ passwordHash: _passwordHash, ...safeAccount }) => safeAccount)(account)
      : undefined;
    // Everything "Delete all class data" removes, so an export taken first can restore it.
    const payload = {
      exportedAt: new Date().toISOString(),
      teacher: { email: auth.email, name: auth.name },
      sessions,
      draft,
      classGroups,
      rosterTemplates,
      account: exportAccount,
      privacySettings,
      auditLog,
    };
    downloadTextFile(
      `classloop-export-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify(payload, null, 2),
      "application/json",
    );
    appendAudit("export_data", "Exported teacher workspace data.");
    setStatusMessage("Workspace export downloaded.");
  };

  const deleteClassData = async () => {
    if (
      !window.confirm(
        "Delete this teacher workspace's sessions, draft, classes, saved rosters, and previous audit history? The account will remain.",
      )
    ) {
      return;
    }
    setBusyAction("delete");
    try {
      const cloud = await clearClassData();
      appendAudit("delete_class_data", "Deleted class sessions and current draft from the teacher workspace.");
      setStatusMessage(
        `This teacher account's class sessions, draft, classes, and saved rosters were deleted on this device.${cloudCopyUnchangedNote(cloud)}`,
      );
    } catch {
      setStatusMessage("Class data was not deleted because this device could not save the change. Check storage access and try again.");
    } finally {
      setBusyAction("");
    }
  };

  const enforceRetention = async () => {
    // Same partition as the purge, so the confirm counts the expired draft it will delete.
    const preview = partitionSessionsAndDraftByRetention(sessions, draft, privacySettings.retentionDays);
    if (!preview.expired.length) {
      appendAudit("retention_review", `No sessions exceeded the ${privacySettings.retentionDays}-day retention window.`);
      setStatusMessage(`No sessions exceed the ${privacySettings.retentionDays}-day retention window.`);
      return;
    }
    // A draft sharing a saved session's id (after publish or Edit session) is that session, not an extra record.
    const includesDraft = Boolean(
      draft &&
        !sessions.some((session) => session.id === draft.id) &&
        preview.expired.some((session) => session.id === draft.id),
    );
    const expiredSessionCount = preview.expired.length - (includesDraft ? 1 : 0);
    const expiredLabel = [
      expiredSessionCount ? `${expiredSessionCount} session${expiredSessionCount === 1 ? "" : "s"}` : "",
      includesDraft ? "the unpublished draft" : "",
    ]
      .filter(Boolean)
      .join(" and ");
    if (
      !window.confirm(
        `Delete ${expiredLabel} older than ${privacySettings.retentionDays} days? This cannot be undone.`,
      )
    ) {
      return;
    }
    setBusyAction("retention");
    try {
      const { deleted, cloud } = await purgeExpiredSessions();
      appendAudit("retention_enforced", `Deleted ${deleted} expired session${deleted === 1 ? "" : "s"}.`);
      setStatusMessage(`Deleted ${deleted} expired session${deleted === 1 ? "" : "s"}.${cloudCopyUnchangedNote(cloud)}`);
    } catch {
      setStatusMessage("No sessions were deleted because this device could not save the change. Check storage access and try again.");
    } finally {
      setBusyAction("");
    }
  };

  return (
    <div className="page-stack privacy-page">
      <section className="review-banner">
        <div>
          <span className="eyebrow">Privacy controls</span>
          <h2>Manage retention, recording consent, exports, and audit history.</h2>
          <p>Use these controls before running ClassLoop with real student data or school accounts.</p>
        </div>
      </section>

      <section className="content-grid two-columns align-start">
        <Panel title="Data retention" icon={ShieldCheck}>
          <div className="settings-stack">
            <label className="field compact">
              <span>Keep class session data for this many days (older sessions are removed when you click Enforce retention)</span>
              <input
                type="number"
                min={30}
                max={2555}
                value={privacySettings.retentionDays}
                onChange={(event) => {
                  const requestedDays = Number(event.target.value);
                  if (!Number.isFinite(requestedDays)) return;
                  setPrivacySettings((current) => ({
                    ...current,
                    retentionDays: Math.round(requestedDays),
                  }));
                }}
                onBlur={() =>
                  setPrivacySettings((current) => ({
                    ...current,
                    retentionDays: Math.min(2555, Math.max(30, current.retentionDays)),
                  }))
                }
              />
            </label>
            <button
              className="ghost-button full"
              type="button"
              onClick={() => void enforceRetention()}
              disabled={Boolean(busyAction)}
            >
              <Search size={17} />
              Enforce retention
            </button>
          </div>
        </Panel>

        <Panel title="Recording consent" icon={Mic2}>
          <div className="settings-stack">
            <label className="switch-row">
              <input
                type="checkbox"
                checked={privacySettings.recordingConsentRequired}
                onChange={(event) =>
                  setPrivacySettings((current) => ({ ...current, recordingConsentRequired: event.target.checked }))
                }
              />
              <span>Require confirmation before online meeting audio capture starts.</span>
            </label>
            <label className="switch-row">
              <input
                type="checkbox"
                checked={privacySettings.auditLogEnabled}
                onChange={(event) =>
                  setPrivacySettings((current) => ({ ...current, auditLogEnabled: event.target.checked }))
                }
              />
              <span>Keep audit history for sign-ins, publishing, exports, and data changes.</span>
            </label>
            <div className="capture-guidance">
              <ShieldCheck size={17} aria-hidden="true" />
              <div>
                <strong>No model training on student data</strong>
                <small>This protection is always on and cannot be disabled in ClassLoop.</small>
              </div>
            </div>
          </div>
        </Panel>
      </section>

      <section className="content-grid two-columns align-start">
        <Panel title="Export or delete" icon={UploadCloud}>
          <div className="settings-stack">
            <button className="primary-button full" type="button" onClick={exportData}>
              <UploadCloud size={17} />
              Export workspace data
            </button>
            <button
              className="ghost-button full danger-soft"
              type="button"
              onClick={() => void deleteClassData()}
              disabled={Boolean(busyAction)}
            >
              <Trash2 size={17} />
              Delete all class data
            </button>
          </div>
        </Panel>

        <Panel title="Audit log" icon={ClipboardCheck}>
          <div className="audit-list">
            {auditLog.length ? (
              auditLog.slice(0, 12).map((entry) => (
                <div key={entry.id} className="audit-row">
                  <strong>{entry.action.replace(/_/g, " ")}</strong>
                  <span>{entry.detail}</span>
                  <small>
                    {entry.actorEmail} · {formatDate(entry.createdAt)}
                  </small>
                </div>
              ))
            ) : (
              <p className="readable">No audit entries yet.</p>
            )}
          </div>
        </Panel>
      </section>
      {statusMessage && <p className="settings-message success" role="status">{statusMessage}</p>}
    </div>
  );
}

export function TutorialPage({ auth }: { auth: AuthSession }) {
  const isTeacher = auth.role === "teacher";
  const homeRoute: RouteKey = isTeacher ? "dashboard" : "student";
  const [activeStepIndex, setActiveStepIndex] = useState(0);
  const teacherSteps = [
    {
      title: "Create a session",
      eyebrow: "Start the loop",
      detail: "Choose a template, paste a transcript or notes, add your roster, and include any links students should use.",
      checklist: ["Open New session", "Pick the closest template", "Add transcript, notes, roster, and resources"],
      action: "Create a session",
      route: "new-session" as RouteKey,
      icon: PlusCircle,
    },
    {
      title: "Resolve speaker names",
      eyebrow: "Match participation",
      detail: "If a Zoom display name is not on the roster, add it as a student or link it to the right student account.",
      checklist: ["Review unknown Zoom names", "Add real new students", "Link nicknames or device names to existing students"],
      action: "Open draft review",
      route: "review" as RouteKey,
      icon: Link2,
    },
    {
      title: "Review before publishing",
      eyebrow: "Teacher control",
      detail: "Edit the recap, action items, resources, attendance, participation labels, due dates, and each student preview.",
      checklist: ["Fix the class recap", "Check due dates and resources", "Edit student-specific follow-ups"],
      action: "Review draft",
      route: "review" as RouteKey,
      icon: ClipboardCheck,
    },
    {
      title: "Publish the follow-up",
      eyebrow: "Student-ready view",
      detail: "Students only see the approved version. They get their own recap, tasks, resources, and completion check-in.",
      checklist: ["Open publish preview", "Switch between students", "Publish once each preview looks right"],
      action: "Preview publishing",
      route: "publish-preview" as RouteKey,
      icon: Send,
    },
    {
      title: "Track follow-through",
      eyebrow: "Close the loop",
      detail: "Use analytics to see completion, quiet or absent students, and private support opportunities.",
      checklist: ["Check completion", "Look for quiet or absent students", "Plan the next support touchpoint"],
      action: "Open analytics",
      route: "analytics" as RouteKey,
      icon: BarChart3,
    },
  ];
  const studentSteps = [
    {
      title: "Open your portal",
      eyebrow: "Your class hub",
      detail: "On a device signed in to your teacher's ClassLoop workspace, sign in with the email your teacher used on the roster.",
      checklist: ["Use your roster email", "Open My portal", "Choose the latest class"],
      action: "Open my portal",
      route: "student" as RouteKey,
      icon: GraduationCap,
    },
    {
      title: "Read the latest recap",
      eyebrow: "Catch the context",
      detail: "Start with what happened in class, then review the resources your teacher approved.",
      checklist: ["Read the class recap", "Open the resources", "Check anything marked for catch-up"],
      action: "View portal",
      route: "student" as RouteKey,
      icon: BookOpen,
    },
    {
      title: "Complete your tasks",
      eyebrow: "Do the work",
      detail: "Your task list includes class-wide work plus any follow-up connected to your questions or catch-up needs.",
      checklist: ["Review due dates", "Finish assigned work", "Use resources before marking complete"],
      action: "View tasks",
      route: "student" as RouteKey,
      icon: ListChecks,
    },
    {
      title: "Check in",
      eyebrow: "Close your loop",
      detail: "Mark work complete when you finish so your teacher can see that the loop is closed.",
      checklist: ["Mark complete", "Revisit anything unfinished", "Ask for help if a task is unclear"],
      action: "Open my portal",
      route: "student" as RouteKey,
      icon: CheckCircle2,
    },
  ];
  const walkthroughSteps = isTeacher ? teacherSteps : studentSteps;
  const activeStep = walkthroughSteps[activeStepIndex] ?? walkthroughSteps[0];
  const ActiveIcon = activeStep.icon;
  const isFirstStep = activeStepIndex === 0;
  const isLastStep = activeStepIndex === walkthroughSteps.length - 1;
  const progress = Math.round(((activeStepIndex + 1) / walkthroughSteps.length) * 100);
  const skipWalkthrough = () => navigate(homeRoute);
  const useCases = isTeacher
    ? [
        ["Daily classes", "Turn class notes and transcripts into next-step dashboards."],
        ["Tutoring", "Send each learner a clean recap and targeted practice after a session."],
        ["Clubs", "Track decisions, owners, quiet members, and follow-up tasks."],
        ["Study groups", "Convert peer questions into shared resources and personal reminders."],
      ]
    : [
        ["Missed class", "Catch up from the approved recap without searching through chat logs."],
        ["Homework", "See what is due, why it matters, and when to finish it."],
        ["Questions", "Review explanations connected to what you asked in class."],
        ["Resources", "Keep links and practice materials in one place."],
      ];

  return (
    <div className="page-stack tutorial-page">
      <section className="walkthrough-hero">
        <div>
          <span className="eyebrow">Interactive walkthrough</span>
          <h2>{isTeacher ? "Learn the class follow-up loop one step at a time." : "Learn how to use your student portal."}</h2>
          <p>
            {isTeacher
              ? "Move through the workflow in order, or skip whenever you are ready to return to the dashboard."
              : "Move through the portal basics, or skip whenever you want to return home."}
          </p>
        </div>
        <button className="ghost-button large" onClick={skipWalkthrough}>
          <ChevronRight size={18} />
          Skip tutorial
        </button>
      </section>

      <section className="content-grid two-columns align-start">
        <Panel title={`Step ${activeStepIndex + 1} of ${walkthroughSteps.length}`} icon={ActiveIcon}>
          <div className="walkthrough-card">
            <div className="walkthrough-progress-header">
              <span>{activeStep.eyebrow}</span>
              <strong>{progress}%</strong>
            </div>
            <div
              className="walkthrough-progress-bar"
              role="progressbar"
              aria-label="Tutorial progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress}
            >
              <i style={{ width: `${progress}%` }} />
            </div>
            <div className="walkthrough-step-main">
              <span className="walkthrough-icon">
                <ActiveIcon size={24} />
              </span>
              <div>
                <h3>{activeStep.title}</h3>
                <p>{activeStep.detail}</p>
              </div>
            </div>
            <ul className="walkthrough-checklist">
              {activeStep.checklist.map((item) => (
                <li key={item}>
                  <CheckCircle2 size={17} />
                  {item}
                </li>
              ))}
            </ul>
            <div className="walkthrough-controls">
              <button
                className="ghost-button"
                type="button"
                onClick={() => setActiveStepIndex((index) => Math.max(0, index - 1))}
                disabled={isFirstStep}
              >
                Back
              </button>
              <button className="text-button" type="button" onClick={() => navigate(activeStep.route)}>
                {activeStep.action}
                <ChevronRight size={16} />
              </button>
              <button
                className="primary-button"
                type="button"
                onClick={() => (isLastStep ? skipWalkthrough() : setActiveStepIndex((index) => Math.min(walkthroughSteps.length - 1, index + 1)))}
              >
                {isLastStep ? "Finish" : "Next"}
                <ChevronRight size={16} />
              </button>
            </div>
            <button className="text-button walkthrough-skip" type="button" onClick={skipWalkthrough}>
              Skip and return home
            </button>
          </div>
        </Panel>

        <Panel title={isTeacher ? "Workflow map" : "Portal map"} icon={ListChecks}>
          <div className="walkthrough-map">
            {walkthroughSteps.map((step, index) => (
              <button
                key={step.title}
                className={index === activeStepIndex ? "walkthrough-map-item active" : "walkthrough-map-item"}
                type="button"
                onClick={() => setActiveStepIndex(index)}
              >
                <span>{index + 1}</span>
                <div>
                  <strong>{step.title}</strong>
                  <small>{step.eyebrow}</small>
                </div>
              </button>
            ))}
          </div>
        </Panel>
      </section>

      <section className="content-grid two-columns align-start">
        <Panel title="Common uses" icon={BookOpen}>
          <div className="usage-grid">
            {useCases.map(([title, detail]) => (
              <article key={title} className="usage-card">
                <strong>{title}</strong>
                <p>{detail}</p>
              </article>
            ))}
          </div>
        </Panel>
        {isTeacher && (
          <Panel title="What to prepare for each session" icon={ClipboardCheck}>
            <div className="session-prep-grid">
              <div>
                <strong>Required</strong>
                <p>Session title, template, roster names, and either a transcript or teacher notes.</p>
              </div>
              <div>
                <strong>Helpful</strong>
                <p>Homework details, due date, resource links, student absences, and any participation notes.</p>
              </div>
              <div>
                <strong>Before publishing</strong>
                <p>Check speaker matches, review each student preview, and confirm the publish button sends the right follow-up.</p>
              </div>
            </div>
          </Panel>
        )}
      </section>
    </div>
  );
}

export function DesignSystemPage({
  theme,
  setTheme,
}: {
  theme: ThemeSettings;
  setTheme: React.Dispatch<React.SetStateAction<ThemeSettings>>;
}) {
  const selectedPreset = themePresets[theme.key];
  const choosePreset = (key: ThemeKey) => {
    const preset = themePresets[key];
    setTheme((current) => ({ ...current, key, accent: preset.accent }));
  };
  const customPreviewStyle = theme.imageUrl.trim()
    ? {
        backgroundImage: `linear-gradient(135deg, rgba(8, 18, 32, 0.34), rgba(8, 18, 32, 0.78)), ${safeBackgroundUrl(theme.imageUrl)}`,
        backgroundPosition: "center",
        backgroundSize: "cover",
      }
    : undefined;

  return (
    <div className="page-stack appearance-page">
      <section className="appearance-hero">
        <div>
          <span className="eyebrow">Experience settings</span>
          <h2>Customize ClassLoop around your classroom.</h2>
          <p>
            Choose a calmer workspace, tune the accent color, or use an image backdrop so the product feels comfortable
            for your teaching style while staying easy to scan during a busy school day.
          </p>
        </div>
        <div className={`live-theme-preview ${themePresets[theme.key].previewClass}`} style={customPreviewStyle}>
          <span className="preview-glow" />
          <div className="preview-nav" />
          <div className="preview-card large">
            <strong>{selectedPreset.name}</strong>
            <span />
            <span />
          </div>
          <div className="preview-card row">
            <i />
            <i />
            <i />
          </div>
        </div>
      </section>

      <section className="content-grid two-columns align-start">
        <Panel title="Screen style presets" icon={Palette}>
          <div className="theme-option-grid">
            {(Object.keys(themePresets) as ThemeKey[]).map((key) => {
              const preset = themePresets[key];
              return (
                <button
                  key={key}
                  className={theme.key === key ? "theme-option selected" : "theme-option"}
                  onClick={() => choosePreset(key)}
                >
                  <span className={`theme-swatch ${preset.previewClass}`}>
                    <i />
                    <i />
                    <i />
                  </span>
                  <strong>{preset.name}</strong>
                  <small>{preset.summary}</small>
                </button>
              );
            })}
          </div>
        </Panel>

        <Panel title="Color and imagery" icon={SlidersHorizontal}>
          <div className="accent-grid" role="group" aria-label="Accent colors">
            {accentOptions.map((accent) => (
              <button
                key={accent}
                className={theme.accent === accent ? "accent-swatch selected" : "accent-swatch"}
                style={{ background: accent }}
                onClick={() => setTheme((current) => ({ ...current, accent }))}
                aria-label={`Use accent ${accent}`}
              />
            ))}
          </div>
          <label className="field compact">
            <span>Custom accent</span>
            <input
              type="color"
              value={theme.accent}
              onChange={(event) => setTheme((current) => ({ ...current, accent: event.target.value }))}
            />
          </label>
          <label className="field compact">
            <span>Image backdrop URL</span>
            <input
              value={theme.imageUrl}
              onChange={(event) => setTheme((current) => ({ ...current, imageUrl: event.target.value }))}
              placeholder="Paste an image URL for a custom background"
            />
          </label>
          <div className="appearance-actions">
            <button className="ghost-button" onClick={() => setTheme(defaultTheme)}>
              Reset
            </button>
            {theme.imageUrl && (
              <button className="text-button" onClick={() => setTheme((current) => ({ ...current, imageUrl: "" }))}>
                Remove image
                <ChevronRight size={16} />
              </button>
            )}
          </div>
        </Panel>
      </section>
    </div>
  );
}
