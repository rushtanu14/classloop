import {
  BrainCircuit,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  GraduationCap,
  KeyRound,
  Lightbulb,
  LogOut,
  Palette,
  PlusCircle,
  Save,
  Sparkles,
  UserRound,
} from "lucide-react";
import { createPortal } from "react-dom";
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Session } from "../types";
import type {
  AccountSettingsInput,
  AuthSession,
  BootStep,
  CelebrationMoment,
  RouteKey,
  WorkspaceNotice,
} from "../app/types";
import { useModalFocus, WorkspaceRecoveryNotice } from "../app/ui";
import { individualNavSections, navigate, routeLabels, studentNavSections, teacherNavSections } from "../app/routing";

type TourRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export function CelebrationMomentToast({
  moment,
  onDone,
}: {
  moment: CelebrationMoment;
  onDone: () => void;
}) {
  // onDone is a new function on every App render; keying the timer on it restarted it with each keystroke.
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  useEffect(() => {
    const timer = window.setTimeout(() => onDoneRef.current(), 2600);
    return () => window.clearTimeout(timer);
  }, [moment.id]);

  return createPortal(
    <section className="celebration-toast" role="status" aria-live="polite">
      <span className="confetti-burst" aria-hidden="true">
        {Array.from({ length: 14 }).map((_, index) => (
          <span key={index} className="confetti-piece" />
        ))}
      </span>
      <Sparkles size={20} />
      <span className="celebration-copy">
        <strong>{moment.title}</strong>
        <small>{moment.detail}</small>
      </span>
    </section>,
    document.body,
  );
}

export function AppLoader({
  message,
  steps,
  notice,
}: {
  message: string;
  steps: BootStep[];
  notice?: WorkspaceNotice | null;
}) {
  const currentStep =
    steps.find((step) => ["error", "warning", "active"].includes(step.status)) ??
    steps.find((step) => step.status === "pending") ??
    steps[steps.length - 1];
  return (
    <main className="app-loader" aria-busy="true" aria-live="polite">
      <section className="loader-card" role="status" aria-label="ClassLoop loading">
        <span className="loader-ring" aria-hidden="true">
          <BrainCircuit size={30} />
        </span>
        <span className="eyebrow">ClassLoop</span>
        <h1>{message}</h1>
        <p className="loader-status">
          <strong>{currentStep?.label ?? "Preparing workspace"}</strong>
          <span>{currentStep?.detail ?? "Getting the app ready."}</span>
        </p>
        {notice && <WorkspaceRecoveryNotice notice={notice} />}
        <div className="loader-track" aria-hidden="true">
          <i />
        </div>
      </section>
    </main>
  );
}

export function GuidedWalkthroughOverlay({
  auth,
  stepIndex,
  setStepIndex,
  onClose,
}: {
  auth: AuthSession;
  stepIndex: number;
  setStepIndex: (value: number | ((current: number) => number)) => void;
  onClose: () => void;
}) {
  const tourRef = useModalFocus(onClose);
  const homeRoute = auth.role === "teacher" ? "dashboard" : auth.role === "individual" ? "personal-dashboard" : "student";
  const steps =
    auth.role === "teacher"
      ? [
          {
            title: "Start on the dashboard",
            detail: "This is your daily home base. Click New session when you have a transcript, notes, or recording.",
            route: "dashboard" as RouteKey,
            position: "top-left",
            target: '[data-tour="dashboard-overview"]',
          },
          {
            title: "Create the session",
            detail: "Pick a template, preload a class roster, then choose a transcript or online meeting capture.",
            route: "new-session" as RouteKey,
            position: "top-right",
            target: '[data-tour="new-session-button"]',
          },
          {
            title: "Review before publishing",
            detail: "Check speaker matches, edit the recap, and preview what each student will see.",
            route: "review" as RouteKey,
            position: "center",
            target: '[data-tour="nav-review"]',
          },
          {
            title: "Track follow-through",
            detail: "After publishing, analytics and reports show completion, quiet flags, and support needs.",
            route: "analytics" as RouteKey,
            position: "bottom-right",
            target: '[data-tour="nav-analytics"]',
          },
        ]
      : [
          {
            title: "Open your portal",
            detail: "Your dashboard shows the latest recap, assigned tasks, and resources from your teacher.",
            route: "student" as RouteKey,
            position: "top-left",
            target: '[data-tour="nav-student"], .student-hero',
          },
          {
            title: "Check the session detail",
            detail: "Open a class to see what changed, what is due, and which resources to use.",
            route: "student-session" as RouteKey,
            position: "center",
            target: ".today-card",
          },
          {
            title: "Mark progress",
            detail: "Update your task status so your teacher can see what still needs support.",
            route: "student" as RouteKey,
            position: "bottom-right",
            target: ".today-card .primary-button",
          },
        ];
  const activeStep = steps[stepIndex] ?? steps[0];
  const isLast = stepIndex >= steps.length - 1;
  const [highlightStyle, setHighlightStyle] = useState<TourRect | null>(null);
  const [popoverStyle, setPopoverStyle] = useState<CSSProperties | null>(null);
  const [areaVisitStarted, setAreaVisitStarted] = useState(false);
  const popoverRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setAreaVisitStarted(false);
  }, [stepIndex]);

  useLayoutEffect(() => {
    let frameId = 0;
    const measureTarget = () => {
      const target = document.querySelector<HTMLElement>(activeStep.target);
      if (!target) {
        setHighlightStyle(null);
        setPopoverStyle(null);
        return;
      }

      const rect = target.getBoundingClientRect();
      const padding = 8;
      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;
      const viewportInset = 18;
      const highlightLeft = Math.max(12, rect.left - padding);
      const highlightTop = Math.max(12, rect.top - padding);
      const highlightRight = Math.min(viewportWidth - 12, rect.right + padding);
      const highlightBottom = Math.min(viewportHeight - 12, rect.bottom + padding);
      const highlight: TourRect = {
        left: highlightLeft,
        top: highlightTop,
        width: Math.max(0, highlightRight - highlightLeft),
        height: Math.max(0, highlightBottom - highlightTop),
      };
      if (viewportWidth <= 920) {
        setHighlightStyle(highlight);
        setPopoverStyle(null);
        return;
      }
      const popoverWidth = Math.min(430, viewportWidth - viewportInset * 2);
      const measuredPopoverHeight = popoverRef.current?.getBoundingClientRect().height ?? 280;
      const popoverHeight = Math.min(Math.max(220, measuredPopoverHeight), viewportHeight - viewportInset * 2);
      const gap = 18;
      const maxPopoverLeft = Math.max(viewportInset, viewportWidth - popoverWidth - viewportInset);
      const maxPopoverTop = Math.max(viewportInset, viewportHeight - popoverHeight - viewportInset);
      const clampLeft = (value: number) => Math.min(Math.max(viewportInset, value), maxPopoverLeft);
      const clampTop = (value: number) => Math.min(Math.max(viewportInset, value), maxPopoverTop);
      const overlapsHighlight = (candidate: { left: number; top: number }) => {
        const candidateRight = candidate.left + popoverWidth;
        const candidateBottom = candidate.top + popoverHeight;
        return !(
          candidateRight + gap <= highlight.left ||
          candidate.left >= highlight.left + highlight.width + gap ||
          candidateBottom + gap <= highlight.top ||
          candidate.top >= highlight.top + highlight.height + gap
        );
      };
      const overlapArea = (candidate: { left: number; top: number }) => {
        const right = candidate.left + popoverWidth;
        const bottom = candidate.top + popoverHeight;
        const overlapWidth = Math.max(
          0,
          Math.min(right, highlight.left + highlight.width) - Math.max(candidate.left, highlight.left),
        );
        const overlapHeight = Math.max(
          0,
          Math.min(bottom, highlight.top + highlight.height) - Math.max(candidate.top, highlight.top),
        );
        return overlapWidth * overlapHeight;
      };
      const candidates = [
        { left: highlight.left + highlight.width + gap, top: highlight.top },
        { left: highlight.left - popoverWidth - gap, top: highlight.top },
        { left: highlight.left, top: highlight.top + highlight.height + gap },
        { left: highlight.left + highlight.width - popoverWidth, top: highlight.top + highlight.height + gap },
        { left: highlight.left, top: highlight.top - popoverHeight - gap },
        { left: highlight.left + highlight.width - popoverWidth, top: highlight.top - popoverHeight - gap },
        { left: viewportInset, top: viewportInset },
        { left: viewportWidth - popoverWidth - viewportInset, top: viewportInset },
        { left: viewportInset, top: viewportHeight - popoverHeight - viewportInset },
        { left: viewportWidth - popoverWidth - viewportInset, top: viewportHeight - popoverHeight - viewportInset },
      ];
      const positionedCandidates = candidates.map((candidate) => ({
        left: clampLeft(candidate.left),
        top: clampTop(candidate.top),
      }));
      const popoverPosition =
        positionedCandidates.find((candidate) => !overlapsHighlight(candidate)) ??
        positionedCandidates.sort((a, b) => overlapArea(a) - overlapArea(b))[0] ?? {
          left: viewportInset,
          top: viewportInset,
        };

      setHighlightStyle(highlight);
      setPopoverStyle({ left: popoverPosition.left, top: popoverPosition.top, width: popoverWidth });
    };

    const scheduleMeasure = () => {
      window.cancelAnimationFrame(frameId);
      frameId = window.requestAnimationFrame(measureTarget);
    };

    measureTarget();
    scheduleMeasure();
    window.addEventListener("resize", scheduleMeasure);
    window.addEventListener("scroll", scheduleMeasure, true);
    return () => {
      window.cancelAnimationFrame(frameId);
      window.removeEventListener("resize", scheduleMeasure);
      window.removeEventListener("scroll", scheduleMeasure, true);
    };
  }, [activeStep.target, areaVisitStarted, stepIndex]);

  const backdropPieces = highlightStyle
    ? [
        { left: 0, top: 0, width: "100vw", height: highlightStyle.top },
        { left: 0, top: highlightStyle.top, width: highlightStyle.left, height: highlightStyle.height },
        {
          left: highlightStyle.left + highlightStyle.width,
          top: highlightStyle.top,
          width: `calc(100vw - ${highlightStyle.left + highlightStyle.width}px)`,
          height: highlightStyle.height,
        },
        {
          left: 0,
          top: highlightStyle.top + highlightStyle.height,
          width: "100vw",
          height: `calc(100vh - ${highlightStyle.top + highlightStyle.height}px)`,
        },
      ]
    : [];
  const cornerSize = 24;
  const cornerPieces = highlightStyle
    ? [
        {
          className: "top-left",
          style: { left: highlightStyle.left, top: highlightStyle.top, width: cornerSize, height: cornerSize },
        },
        {
          className: "top-right",
          style: {
            left: highlightStyle.left + highlightStyle.width - cornerSize,
            top: highlightStyle.top,
            width: cornerSize,
            height: cornerSize,
          },
        },
        {
          className: "bottom-left",
          style: {
            left: highlightStyle.left,
            top: highlightStyle.top + highlightStyle.height - cornerSize,
            width: cornerSize,
            height: cornerSize,
          },
        },
        {
          className: "bottom-right",
          style: {
            left: highlightStyle.left + highlightStyle.width - cornerSize,
            top: highlightStyle.top + highlightStyle.height - cornerSize,
            width: cornerSize,
            height: cornerSize,
          },
        },
      ]
    : [];

  return (
    <div ref={tourRef} tabIndex={-1} className="guided-tour" role="dialog" aria-modal="true" aria-label="ClassLoop guided walkthrough">
      {highlightStyle ? (
        <>
          {backdropPieces.map((piece, index) => (
            <div key={index} className="tour-backdrop-piece" style={piece} aria-hidden="true" />
          ))}
          {cornerPieces.map((piece) => (
            <div
              key={piece.className}
              className={`tour-corner-mask ${piece.className}`}
              style={piece.style}
              aria-hidden="true"
            />
          ))}
        </>
      ) : (
        <div className="tour-backdrop-full" aria-hidden="true" />
      )}
      <div
        className={`tour-highlight ${highlightStyle ? "anchored" : activeStep.position}`}
        style={(highlightStyle as CSSProperties | null) ?? undefined}
        aria-hidden="true"
      />
      <section
        ref={popoverRef}
        className={`tour-popover ${popoverStyle ? "anchored" : activeStep.position}`}
        style={popoverStyle ?? undefined}
      >
        <span className="eyebrow">Step {stepIndex + 1} of {steps.length}</span>
        <h2>{activeStep.title}</h2>
        <p>{activeStep.detail}</p>
        <div
          className="walkthrough-progress-bar"
          role="progressbar"
          aria-label="Walkthrough progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(((stepIndex + 1) / steps.length) * 100)}
        >
          <i style={{ width: `${((stepIndex + 1) / steps.length) * 100}%` }} />
        </div>
        <div className="tour-actions">
          <button className="ghost-button" type="button" onClick={onClose}>
            Skip
          </button>
          <button
            className="text-button"
            type="button"
            onClick={() => {
              if (areaVisitStarted) {
                navigate(homeRoute);
                setAreaVisitStarted(false);
                return;
              }
              navigate(activeStep.route);
              setAreaVisitStarted(true);
            }}
          >
            {areaVisitStarted ? "Return home" : "Go to this area"}
            <ChevronRight size={16} />
          </button>
          <button
            className="primary-button"
            type="button"
            onClick={() => (isLast ? onClose() : setStepIndex((current) => Math.min(steps.length - 1, current + 1)))}
          >
            {isLast ? "Finish" : "Next"}
            <ChevronRight size={16} />
          </button>
        </div>
      </section>
    </div>
  );
}

export function Sidebar({
  route,
  auth,
  onLogout,
  showDemoCard,
}: {
  route: RouteKey;
  auth: AuthSession;
  onLogout: () => void;
  showDemoCard: boolean;
}) {
  const visibleNavSections =
    auth.role === "teacher" ? teacherNavSections : auth.role === "individual" ? individualNavSections : studentNavSections;
  const homeRoute: RouteKey = auth.role === "teacher" ? "dashboard" : auth.role === "individual" ? "personal-dashboard" : "student";
  return (
    <aside className="sidebar">
      <button
        className="brand"
        onClick={() => navigate(homeRoute)}
        aria-label="Go to dashboard"
      >
        <span className="brand-mark">
          <BrainCircuit size={24} />
        </span>
        <span>
          <strong>ClassLoop</strong>
          <small>{auth.role === "individual" ? "Personal meetings" : "Classroom continuity"}</small>
        </span>
      </button>
      <nav className="nav-list" aria-label="Primary">
        {visibleNavSections.map((section) => (
          <div className="nav-section" key={section.label}>
            <span className="nav-section-label">{section.label}</span>
            {section.items.map((item) => {
              const Icon = item.icon;
              const active = route === item.route;
              return (
                <button
                  key={item.route}
                  className={active ? "nav-item active" : "nav-item"}
                  aria-current={active ? "page" : undefined}
                  data-tour={`nav-${item.route}`}
                  onClick={() => navigate(item.route)}
                >
                  <Icon size={19} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        ))}
      </nav>
      {showDemoCard && (
        <details className="sidebar-panel">
          <summary>
            <span>
              <p>Demo scenario</p>
              <strong>Geometry review</strong>
            </span>
            <ChevronDown size={16} aria-hidden="true" />
          </summary>
          <div className="sidebar-demo-detail">
            <div className="mini-visual" aria-hidden="true">
              <span />
              <span />
              <span />
            </div>
            <small>Transcript to student follow-ups in one flow.</small>
          </div>
        </details>
      )}
      <button className="logout-button" onClick={onLogout} aria-label="Sign out">
        <LogOut size={17} />
        <span>Sign out</span>
      </button>
    </aside>
  );
}

export function DemoAccountBanner() {
  return (
    <div className="demo-account-banner" role="status">
      <div>
        <strong>You are on a demo account.</strong>
        <span>Please download the app to create your own account, save data, and keep your classroom workspace.</span>
      </div>
    </div>
  );
}

export function Topbar({
  route,
  latestSession,
  auth,
  savedOnDevice,
  onUpdateAccount,
  onStartWalkthrough,
}: {
  route: RouteKey;
  latestSession?: Session;
  auth: AuthSession;
  savedOnDevice: boolean;
  onUpdateAccount: (settings: AccountSettingsInput) => Promise<{ ok: boolean; message?: string }>;
  onStartWalkthrough: () => void;
}) {
  const [profileOpen, setProfileOpen] = useState(false);
  return (
    <header
      className="topbar"
      data-tour={auth.role === "teacher" && route === "dashboard" ? "dashboard-overview" : undefined}
    >
      <div>
        <span className="eyebrow">{routeLabels[route]}</span>
        <h1>
          {auth.role === "student"
            ? "My ClassLoop"
            : auth.role === "individual"
              ? route === "personal-dashboard"
                ? "Personal meetings"
                : routeLabels[route]
            : route === "dashboard"
              ? "Today in ClassLoop"
              : routeLabels[route]}
        </h1>
      </div>
      <div className="topbar-actions">
        <div className="profile-control">
          <button className="account-pill" onClick={() => setProfileOpen((open) => !open)} aria-expanded={profileOpen}>
            {auth.role === "student" ? <GraduationCap size={16} /> : <UserRound size={16} />}
            {auth.name}
          </button>
          {profileOpen && (
            <ProfileMenu
              auth={auth}
              savedOnDevice={savedOnDevice}
              onUpdateAccount={onUpdateAccount}
              onClose={() => setProfileOpen(false)}
            />
          )}
        </div>
        {auth.role === "teacher" && (
          <>
            <button
              className="icon-button tutorial-button"
              type="button"
              onClick={onStartWalkthrough}
              aria-label="Open interactive walkthrough"
              title="Open interactive walkthrough"
            >
              <Lightbulb size={18} />
            </button>
            {route !== "dashboard" && (
              <button
                className="primary-button"
                data-tour="new-session-button"
                onClick={() => navigate("new-session")}
                aria-label={latestSession ? `Create a new session after ${latestSession.title}` : "Create a new session"}
              >
                <PlusCircle size={18} />
                New session
              </button>
            )}
          </>
        )}
      </div>
    </header>
  );
}

function ProfileMenu({
  auth,
  savedOnDevice,
  onUpdateAccount,
  onClose,
}: {
  auth: AuthSession;
  savedOnDevice: boolean;
  onUpdateAccount: (settings: AccountSettingsInput) => Promise<{ ok: boolean; message?: string }>;
  onClose: () => void;
}) {
  const [name, setName] = useState(auth.name);
  const [email, setEmail] = useState(auth.email);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const saveSettings = async (event: React.FormEvent) => {
    event.preventDefault();
    setMessage(null);
    if (newPassword && newPassword !== confirmPassword) {
      setMessage({ ok: false, text: "New passwords do not match." });
      return;
    }
    setSaving(true);
    try {
      const result = await onUpdateAccount({ name, email, currentPassword, newPassword });
      setMessage({ ok: result.ok, text: result.message ?? (result.ok ? "Settings saved." : "Unable to save settings.") });
      if (result.ok) {
        setCurrentPassword("");
        setNewPassword("");
        setConfirmPassword("");
      }
    } catch {
      setMessage({ ok: false, text: "Unable to save settings. Try again." });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="profile-menu" onSubmit={saveSettings}>
      <div className="profile-menu-header">
        <div>
          <strong>Profile settings</strong>
          <small>{savedOnDevice && !auth.demo ? "Saved on this device" : "Saved in this browser"}</small>
        </div>
        <button type="button" className="text-button" onClick={onClose}>
          Done
        </button>
      </div>
      <label className="field compact">
        <span>Name</span>
        <input value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" />
      </label>
      <label className="field compact">
        <span>Email</span>
        <input type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} />
      </label>
      <label className="field compact">
        <span>Current password</span>
        <div className="input-with-icon password-control">
          <KeyRound size={17} />
          <input
            type={showPassword ? "text" : "password"}
            autoComplete="current-password"
            value={currentPassword}
            onChange={(event) => setCurrentPassword(event.target.value)}
            placeholder="Required to change email or password"
          />
          <button type="button" onClick={() => setShowPassword((show) => !show)} aria-label={showPassword ? "Hide password" : "Show password"}>
            {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
          </button>
        </div>
      </label>
      <label className="field compact">
        <span>New password</span>
        <input
          type={showPassword ? "text" : "password"}
          autoComplete="new-password"
          value={newPassword}
          onChange={(event) => setNewPassword(event.target.value)}
          placeholder="Leave blank to keep current"
        />
      </label>
      <label className="field compact">
        <span>Confirm new password</span>
        <input
          type={showPassword ? "text" : "password"}
          autoComplete="new-password"
          value={confirmPassword}
          onChange={(event) => setConfirmPassword(event.target.value)}
          placeholder="Confirm new password"
        />
      </label>
      {message && (
        <p className={message.ok ? "settings-message success" : "settings-message error"} role="status">
          {message.text}
        </p>
      )}
      <div className="profile-actions">
        <button
          type="button"
          className="ghost-button"
          onClick={() => {
            navigate("appearance");
            onClose();
          }}
        >
          <Palette size={17} />
          Appearance
        </button>
        <button className="primary-button" type="submit" disabled={saving}>
          <Save size={17} />
          {saving ? "Saving..." : "Save settings"}
        </button>
      </div>
    </form>
  );
}
