import {
  AlertTriangle,
  ArrowUpRight,
  BarChart3,
  BookOpen,
  BrainCircuit,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  ClipboardCheck,
  Clock3,
  Download,
  Eye,
  EyeOff,
  FileText,
  GraduationCap,
  KeyRound,
  LayoutDashboard,
  Lightbulb,
  LineChart,
  Link2,
  Link as LinkIcon,
  ListChecks,
  LogOut,
  Mail,
  MessageSquare,
  Mic2,
  Palette,
  PlayCircle,
  PlusCircle,
  RefreshCw,
  Save,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Target,
  UploadCloud,
  Trash2,
  UserPlus,
  UserRound,
  UserRoundCheck,
  UserX,
  Users,
  Wand2,
  X,
} from "lucide-react";
import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, Dispatch, FormEvent, KeyboardEvent as ReactKeyboardEvent, SetStateAction } from "react";
import { createPortal } from "react-dom";
import {
  createPersonalMeetingDraft,
  createGeneratedSession,
  extractTranscriptSpeakers,
  isFollowUpOverdue,
  readTranscriptFileText,
  transcriptFileMaxBytes,
  absentCatchUpNote,
  absentCatchUpTask,
  presentCatchUpNote,
  sampleNotes,
  sampleRoster,
  sampleTranscript,
} from "./data";
import { createStructuredTranscriptFromText, formatTranscriptTime } from "./transcript";
import { partitionSessionsAndDraftByRetention } from "./retention";
import {
  IntegrationImportWizard,
  type PreparedIntegrationImport,
} from "./components/IntegrationImportWizard";
import { FreeResourceSearch, type FreeLearningResource } from "./components/FreeResourceSearch";
import {
  FilestackResourceUpload,
  filestackHandleFromUrl,
  removeUploadedResourceFile,
} from "./components/FilestackResourceUpload";
import {
  applyIntegrationDraftPatch,
  type IntegrationImportFormState,
} from "./integration-imports";
import {
  mergeOwnerCloudWorkspaceState,
  reassignOwnerEmailInWorkspace,
  reownCloudWorkspaceState,
  toOwnerCloudWorkspaceState,
} from "./cloudWorkspace";

import {
  buildStripePaymentLinkUrl,
  cloudRequest,
  cloudSyncProMessage,
  createCloudAccount,
  ensureCloudAccount,
  getBackendStatus,
  getCloudEmailRedirectUrl,
  getCloudPasswordRecoverySession,
  getCloudProfile,
  getCloudSession,
  getCloudWorkspaceState,
  isCloudConflictError,
  isSameCloudVersion,
  isValidAccountEmail,
  isManualProBillingProfile,
  isPaidPlan,
  isStripeBillingPortalUrl,
  patchCloudWorkspaceState,
  putCloudWorkspaceState,
  rememberSyncedCloudVersion,
  resendCloudConfirmation,
  requestCloudEmailChange,
  requestCloudPasswordReset,
  signIntoCloud,
  signOutCloud,
  syncedCloudVersion,
  updateCloudPassword,
  workspaceTooLargeMessage,
  type BillingProfile,
  type CloudAuthResult,
  type PlanTier,
} from "./cloud";
import type {
  ActionItem,
  AttendanceStatus,
  ClassGroup,
  DeliveryLog,
  ImportQualityWarning,
  IntegrationImportReceipt,
  ParticipationEvent,
  ParticipationType,
  PersonalMeeting,
  PersonalTask,
  PersonalTaskStatus,
  PublishAuditEntry,
  Resource,
  RosterTemplate,
  Session,
  SessionCaptureMode,
  SessionType,
  StructuredTranscript,
  TranscriptSource,
  Student,
  StudentFollowUp,
  StudentSubmission,
  StudentSubmissionStatus,
  TaskStatus,
  UnmatchedParticipant,
} from "./types";

const filestackResourceUploadsEnabled = ["1", "true"].includes(
  String(import.meta.env.VITE_CLASSLOOP_FILESTACK_UPLOAD_ENABLED || "").toLowerCase(),
);

// Unfinished provider tooling is available only to local developers running the
// dedicated internal QA suite. Production builds fail closed and never render it.
const internalIntegrationUiEnabled =
  import.meta.env.DEV && import.meta.env.VITE_CLASSLOOP_INTERNAL_INTEGRATION_UI === "1";

type RouteKey =
  | "dashboard"
  | "personal-dashboard"
  | "new-personal-meeting"
  | "personal-meetings"
  | "new-session"
  | "processing"
  | "review"
  | "publish-preview"
  | "report"
  | "student"
  | "student-session"
  | "classes"
  | "rosters"
  | "analytics"
  | "integrations"
  | "billing"
  | "checkout"
  | "tutorial"
  | "appearance"
  | "privacy";

type NavItem = {
  route: RouteKey;
  label: string;
  icon: typeof LayoutDashboard;
};

type AuthRole = "teacher" | "student" | "individual";

type AuthSession = {
  accountId: string;
  role: AuthRole;
  email: string;
  name: string;
  studentId?: string;
  demo?: boolean;
  multiDevicePending?: boolean;
  pendingCloudEmail?: string;
};

type AuthResult = {
  ok: boolean;
  message?: string;
  code?: "email_confirmation_required";
  nextMode?: "signin";
  role?: AuthRole;
  email?: string;
  redirectUrl?: string;
};

type LocalAuthSecret = {
  accountId: string;
  role: AuthRole;
  email: string;
  password: string;
};

type CloudConfirmationPrompt = {
  email: string;
  redirectUrl: string;
  context: "account-create" | "checkout" | "cloud-login" | "email-change";
};

type AuditActor = Pick<AuthSession, "email" | "role"> &
  Partial<Pick<AuthSession, "accountId" | "name" | "studentId" | "demo" | "multiDevicePending">>;

type CloudEmailConfirmationOverlayProps = {
  prompt: CloudConfirmationPrompt;
  actionLabel: string;
  onClose: () => void;
  onAction: () => void;
  secondaryActionLabel?: string;
  secondaryActionHelper?: string;
  onSecondaryAction?: () => void | Promise<void>;
  onResend?: () => Promise<CloudAuthResult>;
};

type PendingLocalAccount = {
  role: AuthRole;
  name: string;
  email: string;
  password: string;
};

function cloudConfirmationFromResult(
  result: CloudAuthResult,
  fallbackEmail: string,
  context: CloudConfirmationPrompt["context"],
): CloudConfirmationPrompt | null {
  if (result.code !== "email_confirmation_required") return null;
  return {
    email: result.email || normalizeEmail(fallbackEmail),
    redirectUrl: result.redirectUrl || getCloudEmailRedirectUrl(context === "checkout" ? "billing" : "dashboard"),
    context,
  };
}

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
};

type LandingPageKey =
  | "home"
  | "features"
  | "screenshots"
  | "docs"
  | "privacy"
  | "terms"
  | "eula"
  | "support"
  | "download";
type DesktopInstallerId = "macos" | "windows" | "linux";

type ReleasePlatformManifest = {
  url?: string;
  x64Url?: string;
  arm64Url?: string;
  zipUrl?: string;
  x64ZipUrl?: string;
  arm64ZipUrl?: string;
  sourceUrl?: string;
};

type ReleaseDownloadManifest = {
  checksumsUrl?: string;
  macos?: ReleasePlatformManifest;
  windows?: ReleasePlatformManifest;
  linux?: ReleasePlatformManifest;
};

type TemplateLinkManifest = {
  classTemplateCopyUrl?: string;
  personalTemplateCopyUrl?: string;
};

type Account = {
  id: string;
  role: AuthRole;
  email: string;
  name: string;
  passwordHash: string;
  createdAt: string;
  theme?: ThemeSettings;
  submittedProductFeedbackKeys?: string[];
  cloudVerificationPending?: boolean;
  pendingCloudEmail?: string;
  /** Set after a successful cloud sign-in: the cloud account exists, so never sign up again for this email. */
  cloudLinked?: boolean;
  demo?: boolean;
};

type AccountSettingsInput = {
  name: string;
  email: string;
  currentPassword: string;
  newPassword: string;
};

type SharedState = {
  accounts: Account[];
  sessions: Session[];
  personalMeetings: PersonalMeeting[];
  /** Each teacher's unpublished draft, keyed by normalized owner email, so local teachers never replace each other's. */
  drafts: Record<string, Session>;
  /** Local day keys of each account's draft generations, so deleting a session does not reset the free daily limit. */
  generationLog: Record<string, string[]>;
  demoLoaded: boolean;
  classGroups: ClassGroup[];
  rosterTemplates: RosterTemplate[];
  privacySettings: PrivacySettings;
  auditLog: AuditLogEntry[];
  billingProfile: BillingProfile;
  updatedAt?: string;
};

type PersistedState = Omit<SharedState, "updatedAt">;

/** One owner's slice in the shape the cloud copy uses, which holds a single draft. */
type OwnerWorkspaceView = Omit<PersistedState, "drafts" | "generationLog"> & { draft: Session | null };

type CloudWorkspaceState = Omit<OwnerWorkspaceView, "accounts" | "billingProfile">;

type NoticeSeverity = "info" | "warning" | "error";

type WorkspaceNotice = {
  severity: NoticeSeverity;
  title: string;
  message: string;
  /** Cloud-copy failures share this tag so any later successful cloud write clears them. */
  kind?: "cloud";
};

type BootPhase = "local" | "ready";

type BootStepStatus = "pending" | "active" | "complete" | "warning" | "error";

type BootStep = {
  label: string;
  detail: string;
  status: BootStepStatus;
};

type LocalReadResult<T> = {
  value: T;
  failed: boolean;
};

type LocalStateReadResult = {
  state: SharedState;
  failedKeys: string[];
  storage: "browser" | "desktop";
  readOnly?: boolean;
};

type ReleaseManifestStatus = "loading" | "ready" | "unavailable" | "invalid" | "blocked";

type PrivacySettings = {
  retentionDays: number;
  recordingConsentRequired: boolean;
  allowStudentExport: boolean;
  auditLogEnabled: boolean;
  noTrainingOnStudentData: boolean;
};

type AuditLogEntry = {
  id: string;
  actorEmail: string;
  actorRole: AuthRole;
  action: string;
  detail: string;
  createdAt: string;
};

type ThemeKey = "abyssal" | "classroom" | "botanical" | "graphite";

type ThemeSettings = {
  key: ThemeKey;
  accent: string;
  imageUrl: string;
};

type StripeCheckoutIdentity = {
  email: string;
  userId: string;
};

type SpeechRecognitionResultLike = {
  isFinal: boolean;
  0?: { transcript: string };
};

type SpeechRecognitionEventLike = {
  resultIndex?: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
};

type SpeechRecognitionLike = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event?: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

type SpeechRecognitionWindow = Window & {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
};

type TourRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

type IntegrationStatus = {
  email: {
    configured: boolean;
    provider: string;
  };
  localMcp?: {
    available: boolean;
    transport: string;
    command: string;
    args: string[];
    redactionDefault: string;
    resources: string[];
    tools: string[];
    prompts: string[];
  };
  composio?: {
    configured: boolean;
    serverName: string;
    mcpConfigIdConfigured: boolean;
    userIdConfigured: boolean;
    configuredToolkitCount?: number;
    coreToolkitCount?: number;
    configuredCoreToolkitCount?: number;
    toolkits: Array<{
      id: string;
      toolkit?: string;
      label: string;
      category?: string;
      priority?: string;
      purpose?: string;
      authConfigEnv: string;
      authConfigured: boolean;
      mode: string;
      allowedToolsEnv?: string;
      allowedTools: string[];
      authProvisioning?: string;
    }>;
  };
};

type ComposioToolkitStatus = NonNullable<IntegrationStatus["composio"]>["toolkits"][number];

type IntegrationConnection = {
  integrationId: string;
  toolkit: string;
  connectionStatus: string;
  connected: boolean;
  updatedAt?: string;
};

type IntegrationConnectionsResponse = {
  connections: IntegrationConnection[];
};

type IntegrationConnectResponse = Pick<
  IntegrationConnection,
  "integrationId" | "connectionStatus" | "connected"
> & {
  redirectUrl?: string;
};

// The import page's fields that survive leaving and returning to New session.
type ImportFormState = IntegrationImportFormState & {
  template: SessionType;
  templateDetails: Record<string, string>;
  loadedClassGroupId: string;
};

const emptyIntegrationImportForm: ImportFormState = {
  title: "",
  transcript: "",
  notes: "",
  roster: "",
  resources: "",
  template: "General classroom",
  templateDetails: {},
  loadedClassGroupId: "",
};

type IntegrationLifecycleLabel =
  | "Needs setup"
  | "Ready to connect"
  | "Connecting"
  | "Connected"
  | "Reconnect";

type ClassLoopIntegrationWorkflow = {
  id: string;
  label: string;
  icon: typeof Link2;
  summary: string;
  importUse?: string;
  followUpUse?: string;
  reviewRule: string;
  unlocks: string[];
};

const classLoopIntegrationWorkflows: ClassLoopIntegrationWorkflow[] = [
  {
    id: "zoom",
    label: "Zoom",
    icon: PlayCircle,
    summary: "Import transcript-ready Zoom meetings without showing sample data before a real account is configured.",
    importUse: "Transcript picker, meeting metadata, participants, recordings, and AI summary availability.",
    followUpUse: "Use transcript context to prepare student reminders and classwide follow-up drafts.",
    reviewRule: "Teachers choose the meeting and transcript file before anything enters the draft.",
    unlocks: ["Transcript-ready meeting picker", "Participant hints for roster matching", "Recording summary context"],
  },
  {
    id: "google_classroom",
    label: "Google Classroom",
    icon: GraduationCap,
    summary: "Read course rosters, materials, assignments, and announcements into the teacher review flow.",
    importUse: "Roster import, recent coursework, resources, and course context.",
    followUpUse: "Use existing classwide coursework and announcement context while reviewing the recap.",
    reviewRule: "The current connector is read-only; Classroom posting remains a manual teacher action.",
    unlocks: ["Course roster import", "Recent assignment/resource context", "Announcement context"],
  },
  {
    id: "googlecalendar",
    label: "Google Calendar",
    icon: CalendarDays,
    summary: "Read calendar and event context while reviewing due dates, office hours, and next-class follow-ups.",
    followUpUse: "Compare homework and follow-up dates with the teacher's existing schedule.",
    reviewRule: "The current connector does not create or change calendar events.",
    unlocks: ["Calendar list", "Existing event context", "Schedule conflict review"],
  },
  {
    id: "googlemeet",
    label: "Google Meet",
    icon: PlayCircle,
    summary: "Support Google Meet transcript-first imports for schools that use Meet instead of Zoom.",
    importUse: "Meet recordings, transcript entries, conference records, and participant details.",
    followUpUse: "Use Meet transcript context for the same review-first class recap workflow.",
    reviewRule: "ClassLoop imports transcript records only after the teacher selects them.",
    unlocks: ["Meet transcript import", "Participant hints", "Recording context"],
  },
  {
    id: "googledrive",
    label: "Google Drive",
    icon: FileText,
    summary: "Find teacher-owned class materials for explicit, reviewed imports.",
    importUse: "Search class materials and copy resources into a class session draft.",
    reviewRule: "The current connector searches files only; it does not create folders, share files, or change permissions.",
    unlocks: ["Material search", "Teacher-selected file context"],
  },
  {
    id: "googledocs",
    label: "Google Docs",
    icon: FileText,
    summary: "Read teacher-selected documents as context for reviewed ClassLoop drafts.",
    importUse: "Open or copy existing notes when teachers keep class artifacts in Docs.",
    reviewRule: "The current connector reads documents only; it does not create or edit Docs.",
    unlocks: ["Selected document context", "Existing class notes"],
  },
  {
    id: "googlesheets",
    label: "Google Sheets",
    icon: ClipboardCheck,
    summary: "Read roster, completion, or participation spreadsheets selected by the teacher.",
    importUse: "Roster spreadsheet import and class tracker intake.",
    followUpUse: "Use existing tracker context while reviewing completion and participation.",
    reviewRule: "The current connector does not create or update spreadsheet cells.",
    unlocks: ["Roster spreadsheet import", "Completion context", "Participation tracker context"],
  },
  {
    id: "googletasks",
    label: "Google Tasks",
    icon: ListChecks,
    summary: "Read teacher task lists for grading, check-ins, and next-class context.",
    followUpUse: "Compare ClassLoop follow-up with existing teacher tasks.",
    reviewRule: "The current connector does not create or update Google Tasks.",
    unlocks: ["Task-list context", "Existing teacher tasks", "Next-class context"],
  },
  {
    id: "googleforms",
    label: "Google Forms",
    icon: MessageSquare,
    summary: "Read teacher-selected forms and responses for class follow-up context.",
    followUpUse: "Review existing exit-ticket or check-in responses alongside the class recap.",
    reviewRule: "The current connector does not create, edit, or share Forms.",
    unlocks: ["Existing form context", "Response review", "Check-in context"],
  },
  {
    id: "canvas",
    label: "Canvas",
    icon: BookOpen,
    summary: "Support schools that use Canvas for courses, assignments, announcements, and submissions.",
    importUse: "Course and assignment context for Canvas schools.",
    followUpUse: "Existing Canvas assignment and announcement context.",
    reviewRule: "The current connector reads Canvas context only.",
    unlocks: ["Canvas course context", "Assignment context", "Announcement context"],
  },
  {
    id: "blackboard",
    label: "Blackboard",
    icon: BookOpen,
    summary: "Read Blackboard course and announcement context.",
    importUse: "Course details and existing announcements.",
    followUpUse: "Existing Blackboard announcement context.",
    reviewRule: "The current connector does not post to Blackboard.",
    unlocks: ["Blackboard course context", "Announcement context", "LMS review support"],
  },
  {
    id: "outlook",
    label: "Outlook",
    icon: Mail,
    summary: "Preview teacher-owned Microsoft-school email and calendar context.",
    followUpUse: "Review existing Outlook messages and calendar records as read-only context.",
    reviewRule: "This page keeps Outlook records read-only and does not change calendar events.",
    unlocks: ["Outlook record preview", "Microsoft calendar context", "Inbox context when requested"],
  },
  {
    id: "microsoft_teams",
    label: "Microsoft Teams",
    icon: MessageSquare,
    summary: "Preview Teams meetings, channels, chats, and class communication context.",
    importUse: "Teams meeting and channel context for Microsoft-school classes.",
    followUpUse: "Use existing Teams context while preparing local ClassLoop follow-up.",
    reviewRule: "The current connector does not post into Teams.",
    unlocks: ["Teams meeting context", "Channel context", "Chat context"],
  },
  {
    id: "slack",
    label: "Slack",
    icon: MessageSquare,
    summary: "Search staff/team context for reviewed school operations follow-up.",
    importUse: "Staff support context for pilots and operations.",
    followUpUse: "Use existing Slack context while drafting local support or pilot notes.",
    reviewRule: "The current connector does not post messages into Slack.",
    unlocks: ["Channel search", "Support context", "Conversation history"],
  },
  {
    id: "notion",
    label: "Notion",
    icon: FileText,
    summary: "Search teacher-selected Notion pages for meeting, pilot, and school-operations context.",
    importUse: "Search existing notes or pilot feedback when explicitly requested.",
    followUpUse: "Use existing documentation as context for local ClassLoop follow-up.",
    reviewRule: "The current connector does not create or update Notion pages.",
    unlocks: ["Pilot feedback context", "Meeting docs", "Ops documentation search"],
  },
];

const classLoopIntegrationWorkflowById = classLoopIntegrationWorkflows.reduce<Record<string, ClassLoopIntegrationWorkflow>>(
  (workflows, workflow) => {
    workflows[workflow.id] = workflow;
    return workflows;
  },
  {},
);

const integrationPriorityLabels: Record<string, string> = {
  core: "Core classroom workflows",
  high: "High-value Google Workspace",
  optional: "Optional school systems",
};

function workflowForToolkit(toolkit: ComposioToolkitStatus): ClassLoopIntegrationWorkflow {
  return (
    classLoopIntegrationWorkflowById[toolkit.id] ?? {
      id: toolkit.id,
      label: toolkit.label,
      icon: Link2,
      summary: toolkit.purpose || "Read-only connector for teacher-reviewed ClassLoop imports.",
      reviewRule: "External actions require teacher review before sending, posting, sharing, or importing.",
      unlocks: [toolkit.category ?? "Connector workflow"],
    }
  );
}

function integrationModeLabel(mode: string) {
  if (mode === "preview_first") return "reviewed import";
  return mode.replace(/_/g, " ");
}

function toolkitHasReadCapability(toolkit?: ComposioToolkitStatus) {
  return Boolean(
    toolkit?.allowedTools.some((tool) => /_(LIST|GET|SEARCH|FETCH|BATCH_GET)(_|$)/.test(tool)),
  );
}

function toolkitCapabilityLabel(toolkit: ComposioToolkitStatus) {
  if (!toolkit.authConfigured) return "Needs setup";
  if (toolkitHasReadCapability(toolkit)) return "Read/search ready";
  return "No safe tools";
}

function integrationConnectionLabel(
  authConfigured: boolean,
  connection?: IntegrationConnection,
  connecting = false,
): IntegrationLifecycleLabel {
  if (!authConfigured) return "Needs setup";
  if (connecting) return "Connecting";
  if (connection?.connected) return "Connected";
  const status = connection?.connectionStatus.trim() ?? "";
  if (/^(?:initiated|initializing|pending|connecting|authorization_required)$/i.test(status)) {
    return "Connecting";
  }
  if (/^(?:reconnect|failed|expired|inactive|revoked)$/i.test(status)) return "Reconnect";
  return "Ready to connect";
}

function isTrustedComposioRedirect(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname === "connect.composio.dev" &&
      url.port === "" &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
}

function integrationCloudGuidance(error: unknown, auth: Pick<AuthSession, "email" | "multiDevicePending">) {
  const message = error instanceof Error ? error.message : "";
  if (/does not match/i.test(message)) {
    return `The active cloud session belongs to a different account. Sign out, then sign in again as ${auth.email} before connecting a provider.`;
  }
  if (/expired/i.test(message)) {
    return `The cloud session for ${auth.email} expired. Sign in again before connecting a provider.`;
  }
  if (/sign in to cloud sync|signed out/i.test(message) || auth.multiDevicePending) {
    return `Confirm the ClassLoop cloud email in your inbox, then sign in again as ${auth.email} before connecting a provider.`;
  }
  return message || "Unable to load this teacher's provider connections.";
}

function integrationQueryField(toolkit: ComposioToolkitStatus) {
  const normalizedId = toolkit.id.toLowerCase().replace(/[^a-z0-9]/g, "");
  const fields: Record<string, { label: string; placeholder: string }> = {
    googledocs: {
      label: "Google Docs document ID or URL",
      placeholder: "Paste a document ID or docs.google.com URL",
    },
    googlesheets: {
      label: "Google Sheets spreadsheet ID or URL",
      placeholder: "Paste a spreadsheet ID or docs.google.com/spreadsheets URL",
    },
    googleforms: {
      label: "Google Forms form ID or URL",
      placeholder: "Paste a form ID or docs.google.com/forms URL",
    },
    googledrive: {
      label: "Google Drive optional search",
      placeholder: "Optional file name or search terms",
    },
    notion: {
      label: "Notion optional search",
      placeholder: "Optional page title or search terms",
    },
  };
  return fields[normalizedId];
}

type EmailDeliveryResult = {
  provider: string;
  sentAt: string;
  recipients: string[];
  skipped: string[];
  failed: string[];
};

type ProductFeedbackSubmitter = (session: Session, student: Student, rating: number, note: string) => Promise<boolean>;

type CelebrationMoment = {
  id: number;
  title: string;
  detail: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const readManifestString = (value: unknown) => (typeof value === "string" ? value : undefined);

function normalizeReleasePlatformManifest(value: unknown): ReleasePlatformManifest {
  if (!isRecord(value)) return {};
  return {
    url: readManifestString(value.url),
    x64Url: readManifestString(value.x64Url),
    arm64Url: readManifestString(value.arm64Url),
    zipUrl: readManifestString(value.zipUrl),
    x64ZipUrl: readManifestString(value.x64ZipUrl),
    arm64ZipUrl: readManifestString(value.arm64ZipUrl),
    sourceUrl: readManifestString(value.sourceUrl),
  };
}

function normalizeReleaseDownloadManifest(value: unknown): ReleaseDownloadManifest {
  if (!isRecord(value)) return {};
  return {
    checksumsUrl: readManifestString(value.checksumsUrl),
    macos: normalizeReleasePlatformManifest(value.macos),
    windows: normalizeReleasePlatformManifest(value.windows),
    linux: normalizeReleasePlatformManifest(value.linux),
  };
}

function normalizeTemplateLinkManifest(value: unknown): TemplateLinkManifest {
  if (!isRecord(value)) return {};
  return {
    classTemplateCopyUrl: readManifestString(value.classTemplateCopyUrl),
    personalTemplateCopyUrl: readManifestString(value.personalTemplateCopyUrl),
  };
}

// Installers must come from an external https host: never this deployment (relative or same-origin paths),
// never Vercel Blob, and never a non-https scheme such as javascript:.
function releaseUrlIsBlocked(value: string | undefined) {
  if (!value?.trim()) return false;
  try {
    const url = new URL(value.trim(), window.location.href);
    return (
      url.protocol !== "https:" ||
      url.origin === window.location.origin ||
      url.hostname.endsWith(".blob.vercel-storage.com")
    );
  } catch {
    return true;
  }
}

function releaseManifestHasBlockedUrls(manifest: ReleaseDownloadManifest) {
  return [
    manifest.checksumsUrl,
    manifest.macos?.url,
    manifest.macos?.x64Url,
    manifest.macos?.arm64Url,
    manifest.macos?.zipUrl,
    manifest.macos?.x64ZipUrl,
    manifest.macos?.arm64ZipUrl,
    manifest.macos?.sourceUrl,
    manifest.windows?.url,
    manifest.windows?.x64Url,
    manifest.windows?.arm64Url,
    manifest.windows?.zipUrl,
    manifest.windows?.x64ZipUrl,
    manifest.windows?.arm64ZipUrl,
    manifest.linux?.url,
    manifest.linux?.x64Url,
    manifest.linux?.arm64Url,
    manifest.linux?.zipUrl,
    manifest.linux?.x64ZipUrl,
    manifest.linux?.arm64ZipUrl,
  ].some(releaseUrlIsBlocked);
}

function detectDesktopInstallerFromBrowser(): DesktopInstallerId | null {
  if (typeof window === "undefined") return null;
  const nav = window.navigator as Navigator & { userAgentData?: { platform?: string }; standalone?: boolean };
  const hints = [nav.userAgentData?.platform, nav.platform, nav.userAgent].filter(Boolean).join(" ").toLowerCase();
  const touchMac = /mac/.test(String(nav.platform || "").toLowerCase()) && (nav.maxTouchPoints ?? 0) > 1;
  if (!hints || touchMac || /iphone|ipad|ipod|android|mobile|tablet|cros|chrome os/.test(hints)) return null;
  if (/win/.test(hints)) return "windows";
  if (/mac/.test(hints)) return "macos";
  if (/linux|x11/.test(hints)) return "linux";
  return null;
}

function classLoopBuildMarker() {
  return __CLASSLOOP_VERSION__ ? `v${__CLASSLOOP_VERSION__}` : "";
}

async function ensureStripeCheckoutProfile(identity: StripeCheckoutIdentity) {
  const profile = await getCloudProfile(identity.email);
  if (normalizeEmail(profile.email) !== normalizeEmail(identity.email)) {
    throw new Error("The billing profile does not match this ClassLoop login. Sign in again before upgrading.");
  }
  return identity;
}

async function resolveStripeCheckoutIdentity(
  auth: AuthSession,
  localAuthSecret: LocalAuthSecret | null,
): Promise<
  | { kind: "ready"; identity: StripeCheckoutIdentity }
  | { kind: "confirmation"; result: CloudAuthResult }
  | { kind: "error"; message: string }
> {
  const normalizedAuthEmail = normalizeEmail(auth.email);
  const existingSession = await getCloudSession();
  if (
    existingSession &&
    normalizeEmail(existingSession.user.email ?? "") === normalizedAuthEmail
  ) {
    return {
      kind: "ready",
      identity: await ensureStripeCheckoutProfile({
        email: normalizedAuthEmail,
        userId: existingSession.user.id,
      }),
    };
  }

  const secretMatchesCurrentAccount =
    localAuthSecret?.accountId === auth.accountId &&
    localAuthSecret.role === auth.role &&
    normalizeEmail(localAuthSecret.email) === normalizedAuthEmail;
  if (!secretMatchesCurrentAccount || !localAuthSecret?.password) {
    return {
      kind: "error",
      message: "Sign in again, then Upgrade to Pro will continue with this account.",
    };
  }

  const result = await ensureCloudAccount(normalizedAuthEmail, localAuthSecret.password, {
    role: auth.role,
    name: auth.name,
    redirectRoute: "billing",
    source: "checkout_cloud_verification",
    // Checkout never creates a cloud account (runbook); sign-in creates it. A sign-up here for an existing user
    // would ask the teacher to confirm an email that never arrives.
    createIfMissing: false,
  });
  if (result.code === "email_confirmation_required") {
    return { kind: "confirmation", result };
  }
  if (result.code === "invalid_credentials") {
    return {
      kind: "error",
      message:
        "ClassLoop could not sign in to cloud sync with this device's password. If your cloud password is different, reset it or sign in with your cloud password, then retry Upgrade to Pro.",
    };
  }
  if (!result.ok || !result.session) {
    return {
      kind: "error",
      message:
        result.message ||
        "Unable to prepare payment for this account. Sign in again, then retry Upgrade to Pro.",
    };
  }

  const sessionEmail = normalizeEmail(result.session.user.email ?? "");
  if (sessionEmail !== normalizedAuthEmail) {
    return {
      kind: "error",
      message: "The connected cloud account does not match this ClassLoop login. Sign in again before upgrading.",
    };
  }
  return {
    kind: "ready",
    identity: await ensureStripeCheckoutProfile({
      email: sessionEmail,
      userId: result.session.user.id,
    }),
  };
}

function openStripePaymentLink(identity: StripeCheckoutIdentity) {
  window.location.href = buildStripePaymentLinkUrl({
    email: identity.email,
    clientReferenceId: identity.userId,
  });
}

const navItems: NavItem[] = [
  { route: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { route: "new-session", label: "New session", icon: PlusCircle },
  { route: "classes", label: "Classes", icon: BookOpen },
  { route: "rosters", label: "Rosters", icon: Users },
  { route: "review", label: "Draft review", icon: Sparkles },
  { route: "report", label: "Session report", icon: ClipboardCheck },
  { route: "student", label: "Student view", icon: GraduationCap },
  { route: "analytics", label: "Analytics", icon: BarChart3 },
  ...(internalIntegrationUiEnabled
    ? [{ route: "integrations" as const, label: "Integrations", icon: Link2 }]
    : []),
  { route: "billing", label: "Plan options", icon: RefreshCw },
  { route: "tutorial", label: "How it works", icon: BookOpen },
  { route: "appearance", label: "Appearance", icon: Palette },
  { route: "privacy", label: "Privacy", icon: ShieldCheck },
];

const individualNavItems: NavItem[] = [
  { route: "personal-dashboard", label: "Personal dashboard", icon: LayoutDashboard },
  { route: "new-personal-meeting", label: "New meeting", icon: PlusCircle },
  { route: "personal-meetings", label: "Meeting history", icon: ClipboardCheck },
  { route: "appearance", label: "Appearance", icon: Palette },
];

const studentNavItems: NavItem[] = [
  { route: "student", label: "My portal", icon: GraduationCap },
  { route: "tutorial", label: "How it works", icon: BookOpen },
  { route: "appearance", label: "Appearance", icon: Palette },
];

const teacherNavSections: Array<{ label: string; items: NavItem[] }> = [
  { label: "Classroom", items: navItems.filter((item) => ["dashboard", "new-session", "review", "report"].includes(item.route)) },
  { label: "Manage", items: navItems.filter((item) => ["classes", "rosters"].includes(item.route)) },
  { label: "Insights", items: navItems.filter((item) => ["student", "analytics", "integrations"].includes(item.route)) },
  { label: "Settings", items: navItems.filter((item) => ["billing", "appearance", "privacy", "tutorial"].includes(item.route)) },
];

const studentNavSections: Array<{ label: string; items: NavItem[] }> = [
  { label: "Portal", items: studentNavItems.filter((item) => item.route === "student") },
  { label: "Settings", items: studentNavItems.filter((item) => item.route !== "student") },
];

const individualNavSections: Array<{ label: string; items: NavItem[] }> = [
  { label: "Personal meetings", items: individualNavItems.filter((item) => item.route !== "appearance") },
  { label: "Settings", items: individualNavItems.filter((item) => item.route === "appearance") },
];

const studentRoutes = new Set<RouteKey>(["student", "student-session", "tutorial", "appearance"]);
const individualRoutes = new Set<RouteKey>(["personal-dashboard", "new-personal-meeting", "personal-meetings", "appearance"]);
const demoTeacherEmail = "teacher@classloop.demo";
const demoStudentEmail = "maya@classloop.demo";
const teacherPasswordHash = "92d96446c5fa184300fb96631d4ca0b18e536cfab5c0da5eead1edb535190e84";
const studentPasswordHash = "fecc0c0136b0cc27f320c7bdf5ffb1f6b902f517595f243cfa07999ef9035fe7";
const demoAccounts: Account[] = [
  {
    id: "demo-teacher",
    role: "teacher",
    email: demoTeacherEmail,
    name: "Ms. Rivera",
    passwordHash: teacherPasswordHash,
    createdAt: "2026-01-01T00:00:00.000Z",
    demo: true,
  },
  {
    id: "demo-student-maya",
    role: "student",
    email: demoStudentEmail,
    name: "Maya Chen",
    passwordHash: studentPasswordHash,
    createdAt: "2026-01-01T00:00:00.000Z",
    demo: true,
  },
];

const templateOptions: SessionType[] = [
  "General classroom",
  "Math review",
  "CS workshop",
  "Club meeting",
  "Study group",
];

const templateDescriptions: Record<SessionType, string> = {
  "Math review": "Homework, misconceptions, problem sets, and targeted practice.",
  "CS workshop": "Debugging notes, code blockers, project tasks, and help requests.",
  "General classroom": "Recaps, attendance, resources, and daily student follow-ups.",
  "Club meeting": "Roles, decisions, owners, deadlines, and meeting catch-up.",
  "Study group": "Shared notes, peer questions, practice goals, and check-ins.",
};

const templateDetailFields: Record<SessionType, Array<{ id: string; label: string; placeholder: string }>> = {
  "Math review": [
    { id: "practiceProblems", label: "Practice problems", placeholder: "Problems 7-12, worksheet B, textbook p. 144" },
    { id: "focusSkills", label: "Skills to reinforce", placeholder: "Similar triangles, proportions, cross multiplication" },
    { id: "commonMistakes", label: "Common mistakes", placeholder: "Wrong corresponding sides, diagonal products mixed up" },
  ],
  "CS workshop": [
    { id: "projectLinks", label: "Project or repo", placeholder: "GitHub link, Replit, starter file, or branch name" },
    { id: "debugTargets", label: "Debug targets", placeholder: "Array indexing, event handlers, state updates" },
    { id: "deliverable", label: "Workshop deliverable", placeholder: "Submit fixed function, write reflection, push commit" },
  ],
  "General classroom": [],
  "Club meeting": [
    { id: "decisions", label: "Decisions made", placeholder: "Event theme, budget choice, outreach plan" },
    { id: "owners", label: "Owners", placeholder: "Who owns each next step" },
    { id: "nextCheckpoint", label: "Next checkpoint", placeholder: "Deadline, meeting date, milestone" },
  ],
  "Study group": [
    { id: "topics", label: "Topics", placeholder: "Exam units, readings, problem types" },
    { id: "peerQuestions", label: "Peer questions", placeholder: "Questions the group could not fully answer" },
    { id: "practiceGoals", label: "Practice goals", placeholder: "Timed practice, explain one solution, review flashcards" },
  ],
};

const localReadFailureNotice: WorkspaceNotice = {
  severity: "error",
  title: "Some browser data could not be read",
  message:
    "ClassLoop opened the recoverable workspace pieces and will not save over the unreadable ones, so changes to those parts stay unsaved. Restore from a backup or exported report, or start fresh for the unreadable parts.",
};

const localWriteFailureNotice: WorkspaceNotice = {
  severity: "error",
  title: "Encrypted browser storage could not save changes",
  message: "Your current workspace is still open in memory. Export important work before closing this tab, then check browser storage permissions or available disk space.",
};

const desktopReadFailureNotice: WorkspaceNotice = {
  severity: "error",
  title: "Desktop account data could not be read",
  message: "ClassLoop opened in read-only recovery mode. Restore or move the desktop data file before saving new accounts or class work.",
};

const desktopWriteFailureNotice: WorkspaceNotice = {
  severity: "error",
  title: "Desktop account data could not be saved",
  message: "Your current workspace is still open in memory. Restore or export important work before closing ClassLoop.",
};

const staleTabNotice: WorkspaceNotice = {
  severity: "error",
  title: "ClassLoop was changed in another tab",
  message: "This tab stopped saving so it cannot overwrite that work. Reload this tab to keep working with the latest data.",
};

const workspaceTooLargeNotice: WorkspaceNotice = {
  severity: "error",
  title: "Workspace too large to save",
  message: `${workspaceTooLargeMessage} Recent changes stay open in memory until then.`,
};

const storageFullNotice: WorkspaceNotice = {
  severity: "error",
  title: "Browser storage is full",
  message:
    "Recent changes stay open in memory but were not saved. Export important work, then delete or purge old sessions in Privacy controls, or use the desktop app for larger workspaces.",
};

function workspaceBootSteps(phase: BootPhase, notice: WorkspaceNotice | null): BootStep[] {
  const localStatus: BootStepStatus =
    phase === "local" ? "active" : phase === "ready" ? (notice ? "warning" : "complete") : "pending";
  const readyStatus: BootStepStatus = phase === "ready" ? "complete" : "pending";

  return [
    {
      label: "Encrypted local workspace",
      detail: "Opening accounts, drafts, rosters, and settings saved on this device.",
      status: localStatus,
    },
    {
      label: "Cloud sync readiness",
      detail: "Cloud sync is available from Plan options when an account is connected.",
      status: phase === "ready" ? "complete" : "pending",
    },
    {
      label: "Teacher and student accounts",
      detail: "Preparing roles, sample accounts, and saved profile preferences.",
      status: readyStatus,
    },
    {
      label: "Sessions, rosters, follow-ups",
      detail: "Laying out the dashboard data before the app opens.",
      status: readyStatus,
    },
  ];
}

function authBootSteps(): BootStep[] {
  return [
    {
      label: "Verify credentials",
      detail: "Matching the selected teacher or student profile.",
      status: "complete",
    },
    {
      label: "Open workspace",
      detail: "Loading the right dashboard, latest sessions, and follow-ups.",
      status: "active",
    },
    {
      label: "Apply preferences",
      detail: "Restoring saved theme, role routes, and walkthrough state.",
      status: "pending",
    },
  ];
}

const cloudSignInTimeoutMs = 4000;

// Resolves null when the promise has not settled in time; the promise itself keeps running.
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: number | undefined;
  return Promise.race([
    promise.finally(() => window.clearTimeout(timer)),
    new Promise<null>((resolve) => {
      timer = window.setTimeout(() => resolve(null), ms);
    }),
  ]);
}

function wait(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

const defaultTheme: ThemeSettings = {
  key: "classroom",
  accent: "#0f766e",
  imageUrl: "",
};

const defaultPrivacySettings: PrivacySettings = {
  retentionDays: 365,
  recordingConsentRequired: true,
  allowStudentExport: true,
  auditLogEnabled: true,
  noTrainingOnStudentData: true,
};

const defaultBillingProfile: BillingProfile = {
  tier: "free",
  status: "not_configured",
};

function billingProfileLabel(profile: BillingProfile) {
  if (profile.status === "canceling") return "Pro · Cancellation scheduled";
  if (isPaidPlan(profile) || isManualProBillingProfile(profile)) return "Pro · Active";
  if (profile.tier === "pro") {
    if (profile.status === "trialing") return "Pro · Trial active";
    if (profile.status === "past_due" || profile.status === "unpaid") return "Pro · Payment needs attention";
    if (profile.status === "incomplete") return "Pro · Payment pending";
    if (profile.status === "paused") return "Pro · Paused";
    if (profile.status === "canceled" || profile.status === "incomplete_expired") return "Free";
  }
  if (profile.status === "past_due" || profile.status === "unpaid" || profile.status === "incomplete") {
    return "Free · Payment needs attention";
  }
  return "Free";
}

function billingPeriodEndLabel(value?: string) {
  if (!value) return "the paid-through date shown by Stripe";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "the paid-through date shown by Stripe";
  return date.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function normalizeBillingProfile(profile?: Partial<BillingProfile> | null, options: { trusted?: boolean } = {}): BillingProfile {
  const candidate: BillingProfile = { ...defaultBillingProfile, ...(profile ?? {}) };
  if (candidate.tier !== "pro") return candidate;
  if (!options.trusted) return defaultBillingProfile;
  if (isPaidPlan(candidate)) return candidate;
  if (!candidate.customerId) return defaultBillingProfile;
  return { ...candidate, tier: "free" };
}

function normalizeTrustedBillingProfile(profile?: Partial<BillingProfile> | null): BillingProfile {
  return normalizeBillingProfile(profile, { trusted: true });
}

const secureLocalKeys = {
  accounts: "classloop:secure:accounts:v1",
  sessions: "classloop:secure:sessions:v3",
  personalMeetings: "classloop:secure:personal-meetings:v1",
  drafts: "classloop:secure:drafts:v1",
  generationLog: "classloop:secure:generation-log:v1",
  classGroups: "classloop:secure:class-groups:v1",
  rosterTemplates: "classloop:secure:roster-templates:v1",
  privacySettings: "classloop:secure:privacy:v1",
  auditLog: "classloop:secure:audit:v1",
};

// Retired keys: the device-wide draft slot is read once to migrate it, and billing and demo flags were never read back.
const retiredSecureLocalKeys = {
  draft: "classloop:secure:draft:v3",
  demoLoaded: "classloop:secure:demo-loaded:v1",
  billingProfile: "classloop:secure:billing:v1",
};

const legacyLocalKeys = {
  accounts: "classloop:accounts:v1",
  sessions: "classloop:sessions:v3",
  personalMeetings: "classloop:personal-meetings:v1",
  draft: "classloop:draft:v3",
  demoLoaded: "classloop:demo-loaded:v1",
  classGroups: "classloop:class-groups:v1",
  rosterTemplates: "classloop:roster-templates:v1",
  privacySettings: "classloop:privacy:v1",
  auditLog: "classloop:audit:v1",
  billingProfile: "classloop:billing:v1",
};

const localPreferenceKeys = ["classloop:selected-student", "classloop:local-storage-key:v1"];

const themePresets: Record<
  ThemeKey,
  {
    name: string;
    summary: string;
    accent: string;
    previewClass: string;
  }
> = {
  abyssal: {
    name: "Abyssal glass",
    summary: "Image-led, bioluminescent, high-contrast screens with cinematic depth.",
    accent: "#38bdf8",
    previewClass: "abyssal",
  },
  classroom: {
    name: "Classroom calm",
    summary: "Clean, warm, and easy to scan for daily school use.",
    accent: "#0f766e",
    previewClass: "classroom",
  },
  botanical: {
    name: "Botanical studio",
    summary: "Soft green visual backdrop with calm cards and a natural feel.",
    accent: "#16a34a",
    previewClass: "botanical",
  },
  graphite: {
    name: "Graphite focus",
    summary: "Dark, minimal workspace with bright accents and strong contrast.",
    accent: "#8b5cf6",
    previewClass: "graphite",
  },
};

// Label colour for text on an accent fill: white or near-black, whichever has more contrast (WCAG relative luminance).
function readableTextOnAccent(accent: string) {
  const hex = /^#([0-9a-f]{6})$/i.exec(accent.trim())?.[1];
  if (!hex) return "#ffffff";
  const [r, g, b] = [0, 2, 4].map((offset) => {
    const channel = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const darkLuminance = 0.00205; // #020617, dark enough that mid-tone accents such as #8b5cf6 still reach 4.5:1
  return 1.05 / (luminance + 0.05) >= (luminance + 0.05) / (darkLuminance + 0.05) ? "#ffffff" : "#020617";
}

const accentOptions = ["#0f766e", "#2563eb", "#38bdf8", "#8b5cf6", "#e11d48", "#f59e0b", "#16a34a"];

const routeLabels: Record<RouteKey, string> = {
  dashboard: "Teacher dashboard",
  "personal-dashboard": "Personal dashboard",
  "new-personal-meeting": "New personal meeting",
  "personal-meetings": "Personal meetings",
  "new-session": "Import session",
  processing: "Draft processing",
  review: "Draft review",
  "publish-preview": "Publish preview",
  report: "Session report",
  student: "Student dashboard",
  "student-session": "Student session detail",
  classes: "Class manager",
  rosters: "Roster manager",
  analytics: "Teacher analytics",
  integrations: "Integrations",
  billing: "Plan options",
  checkout: "Pro checkout",
  tutorial: "How it works",
  appearance: "Appearance",
  privacy: "Privacy controls",
};

function getRoute(): RouteKey {
  const hash = window.location.hash.replace(/^#\/?/, "");
  const route = hash.split("?")[0] as RouteKey;
  return navItems.some((item) => item.route === route) ||
    individualNavItems.some((item) => item.route === route) ||
    route === "processing" ||
    route === "student-session" ||
    route === "publish-preview" ||
    route === "billing" ||
    route === "checkout" ||
    route === "privacy"
    ? route
    : "dashboard";
}

function getLandingPage(): LandingPageKey {
  const hash = window.location.hash.trim().replace(/^#\/?/, "");
  const route = hash.split("?")[0].replace(/^landing\/?/, "");
  if (!route) return "download";
  if (
    route === "home" ||
    route === "features" ||
    route === "screenshots" ||
    route === "docs" ||
    route === "privacy" ||
    route === "terms" ||
    route === "eula" ||
    route === "support" ||
    route === "download"
  ) {
    return route;
  }
  if (route === "mobile") return "download";
  return "home";
}

function isLandingHash() {
  const hash = window.location.hash.trim();
  const route = hash.replace(/^#\/?/, "").split("?")[0].replace(/^landing\/?/, "");
  return (
    !hash ||
    hash === "#" ||
    hash === "#/" ||
    hash === "#/home" ||
    hash === "#/landing" ||
    route === "home" ||
    route === "features" ||
    route === "docs" ||
    route === "screenshots" ||
    route === "mobile" ||
    route === "privacy" ||
    route === "terms" ||
    route === "eula" ||
    route === "support" ||
    route === "download" ||
    hash === "#features" ||
    hash === "#screenshots" ||
    hash === "#mobile" ||
    hash === "#privacy" ||
    hash === "#terms" ||
    hash === "#eula" ||
    hash === "#support" ||
    hash === "#download"
  );
}

function isDemoOnlyOverride() {
  return new URLSearchParams(window.location.search).get("demoOnly") === "1" || getParam("demoOnly") === "1";
}

// One message for an unknown email and a wrong password, so a shared computer does not reveal who has an account.
const incorrectLoginMessage = "Email or password is incorrect.";

const hostedLocalAccountMessage =
  "This demo is sample-only. Open the full ClassLoop app to create your own account.";

function isLocalWorkspaceHost() {
  const hostname = window.location.hostname;
  return !hostname || hostname === "localhost" || hostname === "127.0.0.1";
}

function getParam(name: string): string | null {
  const pageQueryValue = new URLSearchParams(window.location.search).get(name);
  if (pageQueryValue !== null) return pageQueryValue;
  const hash = window.location.hash.replace(/^#\/?/, "");
  const query = hash.split("?")[1] ?? "";
  return new URLSearchParams(query).get(name);
}

function navigate(route: RouteKey, params?: Record<string, string>) {
  const query = new URLSearchParams(params);
  // Demo-only mode set in the hash (Open demo) must survive in-app navigation, or a reload leaves the sample demo.
  const hashQuery = window.location.hash.replace(/^#\/?/, "").split("?")[1] ?? "";
  if (new URLSearchParams(hashQuery).get("demoOnly") === "1" && !query.has("demoOnly")) query.set("demoOnly", "1");
  const queryText = query.toString();
  window.location.hash = `/${route}${queryText ? `?${queryText}` : ""}`;
}

const billingReturnStatuses = new Set(["success", "canceled", "subscription-updated"]);

// Stripe returns by full page load, so login must keep its allow-listed status (it only triggers a server re-check).
function navigateTeacherHome(route: RouteKey) {
  if (route !== "billing" && route !== "checkout") return navigate("dashboard");
  const billing = getParam("billing") ?? "";
  navigate("billing", billingReturnStatuses.has(billing) ? { billing } : undefined);
}

const passwordHashIterations = 600_000;
const pbkdf2HashPattern = /^pbkdf2\$(\d{1,8})\$([0-9a-f]{32})\$([0-9a-f]{64})$/;

function bytesToHex(bytes: ArrayBuffer | Uint8Array) {
  return Array.from(new Uint8Array(bytes))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function pbkdf2Hex(value: string, salt: Uint8Array<ArrayBuffer>, iterations: number) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(value), "PBKDF2", false, ["deriveBits"]);
  return bytesToHex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256));
}

async function hashSecret(value: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${passwordHashIterations}$${bytesToHex(salt)}$${await pbkdf2Hex(value, salt, passwordHashIterations)}`;
}

// Accepts the versioned PBKDF2 format and legacy unsalted SHA-256 hex (demo accounts and older local accounts).
async function verifySecret(value: string, storedHash: string) {
  const pbkdf2 = pbkdf2HashPattern.exec(storedHash);
  if (pbkdf2) {
    const iterations = Number(pbkdf2[1]);
    const salt = new Uint8Array((pbkdf2[2].match(/../g) ?? []).map((pair) => parseInt(pair, 16)));
    return iterations > 0 && (await pbkdf2Hex(value, salt, iterations)) === pbkdf2[3];
  }
  if (!/^[0-9a-f]{64}$/.test(storedHash)) return false;
  return bytesToHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))) === storedHash;
}

function secretNeedsUpgrade(storedHash: string) {
  return !storedHash.startsWith(`pbkdf2$${passwordHashIterations}$`);
}

function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

function isDemoEmail(email: string) {
  const normalized = normalizeEmail(email);
  return normalized === normalizeEmail(demoTeacherEmail) || normalized === normalizeEmail(demoStudentEmail);
}

function studentAccessEmails(student: Student) {
  if (Object.prototype.hasOwnProperty.call(student, "linkedAccountEmail")) {
    const linkedEmail = normalizeEmail(student.linkedAccountEmail ?? "");
    return linkedEmail ? [linkedEmail] : [];
  }
  const rosterEmail = normalizeEmail(student.email);
  return rosterEmail ? [rosterEmail] : [];
}

function studentMatchesEmail(student: Student, email: string) {
  const normalizedEmail = normalizeEmail(email);
  return studentAccessEmails(student).includes(normalizedEmail);
}

function getSpeechRecognitionConstructor() {
  const speechWindow = window as SpeechRecognitionWindow;
  return speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
}

const captureModeLabels: Record<SessionCaptureMode, string> = {
  transcript: "Transcript import",
  online_meeting: "Online meeting capture",
};

type ClassroomPostType = "announcement" | "assignment" | "material";

function appendCapturedText(current: string, text: string) {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return current;
  return [current.trim(), clean].filter(Boolean).join("\n");
}

function isTextTranscriptFile(file: File) {
  return /\.(txt|vtt|srt)$/i.test(file.name) || /^text\//i.test(file.type);
}

function liveCaptureSpeakerLabel(segmentNumber: number) {
  return `Unknown meeting voice ${segmentNumber}`;
}

function localDayKey(dateInput?: string | Date) {
  // Session dates are already the teacher's local calendar day; new Date("YYYY-MM-DD") would read them as UTC midnight.
  if (typeof dateInput === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dateInput)) return dateInput;
  const date = dateInput ? new Date(dateInput) : new Date();
  if (Number.isNaN(date.getTime())) return "";
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function studentEmailRecipients(session: Session) {
  return session.students
    .map((student) => studentAccessEmails(student)[0] ?? "")
    .filter((email) => email && !email.endsWith("@classloop.local"));
}

function classroomPostDueDate(session: Session) {
  return (
    session.actionItems.find((item) => !item.ownerId && item.dueDate)?.dueDate ??
    session.actionItems.find((item) => item.dueDate)?.dueDate ??
    session.followUps.find((followUp) => followUp.dueDate)?.dueDate ??
    localDayKey()
  );
}

function defaultClassroomPostTitle(session: Session) {
  return `${session.title} recap and next steps`;
}

function defaultClassroomPostBody(session: Session) {
  const classWideTasks = session.actionItems.filter((item) => !item.ownerId);
  const taskLines = classWideTasks.length
    ? classWideTasks.map((item) => `- ${item.title}${item.dueDate ? ` (due ${formatDate(item.dueDate)})` : ""}`)
    : ["- Review the recap and complete the next steps your teacher approved."];
  const resourceLines = session.resources.length
    ? session.resources.map((resource) => `- ${resource.title}: ${resource.url}`)
    : ["- No additional resources attached."];

  return [
    session.recap,
    "",
    "Class-wide tasks:",
    ...taskLines,
    "",
    "Resources:",
    ...resourceLines,
    "",
    "Personalized ClassLoop follow-ups stay in each student's ClassLoop dashboard.",
  ].join("\n");
}

function studentsWithoutDeliverableEmail(session: Session) {
  return session.students
    .filter((student) => {
      const email = studentAccessEmails(student)[0] ?? "";
      return !email || email.endsWith("@classloop.local");
    })
    .map((student) => student.name);
}

// Hosted save limits (server/backend/api/validators.js): 300,000 characters and 5,000 segments (one per line) per
// transcript, and 20,000 characters for each line and the text derived from it; 10,000 leaves room for that.
function transcriptTooLargeMessage(text: string) {
  const lines = text.split(/\n+/).filter((line) => line.trim());
  if (text.length > 300_000 || lines.length > 5_000) {
    return `This transcript is too large to save (${text.length.toLocaleString()} characters, ${lines.length.toLocaleString()} lines). ClassLoop keeps up to 300,000 characters and 5,000 lines per session, so split it into shorter sessions or trim it, then try again.`;
  }
  if (lines.some((line) => line.length > 10_000)) {
    return "One transcript line is longer than 10,000 characters. Add line breaks between speakers or paragraphs, then try again.";
  }
  return "";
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

function productFeedbackKey(sessionId: string, studentId: string) {
  return `${sessionId}:${studentId}`;
}

async function sendProductFeedbackToCreator(payload: {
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

function makeAccountId(role: AuthRole) {
  return `${role}-${crypto.randomUUID()}`;
}

function mergeAccounts(accounts: Account[] = []) {
  const merged = new Map<string, Account>();
  [...demoAccounts, ...accounts].forEach((account) => {
    const submittedProductFeedbackKeys = Array.isArray(account.submittedProductFeedbackKeys)
      ? uniqueText(account.submittedProductFeedbackKeys).slice(-500)
      : [];
    merged.set(normalizeEmail(account.email), {
      ...account,
      email: normalizeEmail(account.email),
      submittedProductFeedbackKeys,
    });
  });
  return Array.from(merged.values());
}

function createDemoSession(): Session {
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

function sessionOwnerEmail(session: Session) {
  return normalizeEmail(session.ownerEmail ?? demoTeacherEmail);
}

function teacherSessionsFor(sessions: Session[], email: string) {
  const owner = normalizeEmail(email);
  return sessions.filter((session) => sessionOwnerEmail(session) === owner);
}

function studentSessionsFor(sessions: Session[], email: string) {
  return sessions.filter(
    (session) =>
      session.status === "published" &&
      session.students.some((student) => studentMatchesEmail(student, email)),
  );
}

// Trims what student pages receive to the signed-in student's own records. Hardening only: the full
// sessions still sit in App state and the shared device store, so this is not account separation.
function studentPortalView(session: Session, email: string): Session {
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

// Quiet and absent flags are private teacher notes; students only see their public participation.
function studentVisibleEvents(session: Session, studentId: string) {
  return session.participationEvents.filter(
    (event) => event.studentId === studentId && event.approved && event.type !== "quiet" && event.type !== "absent",
  );
}

// Renders and stores student-typed links only as http(s); "docs.google.com/x" gains https://, anything else is dropped.
function safeHttpUrl(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return "";
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

function formatDate(date: string) {
  if (!date) return "No date";
  const localDate = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T12:00:00`) : new Date(date);
  // Cleared date inputs and free-text dates ("Date: Friday") must not throw and blank the app.
  if (Number.isNaN(localDate.getTime())) return date;
  return new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric" }).format(localDate);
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

function findStudentByEmail(sessions: Session[], email: string) {
  return publishedRoster(sessions).find((student) => studentMatchesEmail(student, email));
}

function studentById(id: string, roster: Student[] = []) {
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

const rosterAvatarColors = ["#f59e0b", "#0ea5e9", "#8b5cf6", "#10b981", "#ef4444", "#14b8a6", "#6366f1", "#d946ef"];

function slugify(value: string, fallback: string) {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return slug || fallback;
}

function uniqueText(items: string[]) {
  return Array.from(new Set(items.map((item) => item.trim()).filter(Boolean)));
}

function makeRosterStudent(name: string, email = "", index = 0, aliases: string[] = []): Student {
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

function formatRosterFromStudents(students: Student[]) {
  return students
    .map((student) => {
      const aliases = uniqueText(student.aliases ?? []).join(", ");
      return [student.name, student.email, aliases].filter(Boolean).join(", ");
    })
    .join("\n");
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

function patchFollowUp(session: Session, studentId: string, changes: Partial<StudentFollowUp>) {
  return {
    ...session,
    followUps: session.followUps.map((followUp) =>
      followUp.studentId === studentId ? { ...followUp, ...changes } : followUp,
    ),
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

function statusLabel(status: TaskStatus) {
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

function personalTaskStatusLabel(status: PersonalTaskStatus) {
  const labels: Record<PersonalTaskStatus, string> = {
    todo: "To do",
    in_progress: "In progress",
    complete: "Complete",
  };
  return labels[status];
}

function participationLabel(type: ParticipationEvent["type"]) {
  const labels: Record<ParticipationEvent["type"], string> = {
    asked_question: "Asked question",
    answered_question: "Answered question",
    chat: "Useful chat",
    quiet: "Quiet flag",
    absent: "Missed session",
  };
  return labels[type];
}

function attendanceLabel(status: AttendanceStatus) {
  const labels: Record<AttendanceStatus, string> = {
    present: "Present",
    absent: "Absent",
    late: "Late",
  };
  return labels[status];
}

function completionRate(sessions: Session[]) {
  const followUps = sessions.flatMap((session) => session.followUps);
  if (followUps.length === 0) return 0;
  return Math.round(
    (followUps.filter((followUp) => ["submitted", "reviewed", "complete"].includes(followUp.status)).length /
      followUps.length) *
      100,
  );
}

function attentionCount(sessions: Session[]) {
  const latest = sessions[0];
  if (!latest) return 0;
  const absent = Object.values(latest.attendance).filter((status) => status === "absent").length;
  const quiet = latest.participationEvents.filter((event) => event.type === "quiet" && event.approved).length;
  const overdue = latest.followUps.filter((followUp) => isFollowUpOverdue(followUp)).length;
  return absent + quiet + overdue;
}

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

function bytesToBase64(bytes: Uint8Array) {
  let binary = "";
  // Chunked: a byte-at-a-time string build is the dominant cost of encrypting a multi-MB workspace.
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(index, index + 0x8000) as unknown as number[]);
  }
  return window.btoa(binary);
}

function base64ToBytes(value: string) {
  const binary = window.atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

const localStorageKeyName = "classloop:local-storage-key:v1";
let localStorageCryptoKeyPromise: Promise<CryptoKey> | null = null;

// shortcut: the raw key sits in localStorage beside the ciphertext, so browser storage is obfuscation-grade;
// the desktop app's key file is the real at-rest protection. Move the key to IndexedDB if that changes.
function localStorageCryptoKey() {
  if (!localStorageCryptoKeyPromise) {
    let raw = localStorage.getItem(localStorageKeyName);
    if (!raw) {
      raw = bytesToBase64(crypto.getRandomValues(new Uint8Array(32)));
      localStorage.setItem(localStorageKeyName, raw);
    }
    localStorageCryptoKeyPromise = crypto.subtle.importKey("raw", base64ToBytes(raw), "AES-GCM", false, ["encrypt", "decrypt"]);
    localStorageCryptoKeyPromise.catch(() => {
      localStorageCryptoKeyPromise = null;
    });
  }
  return localStorageCryptoKeyPromise;
}

async function encryptLocalJson(value: unknown) {
  const key = await localStorageCryptoKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(JSON.stringify(value));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoded));
  return JSON.stringify({
    version: 1,
    encrypted: true,
    iv: bytesToBase64(iv),
    payload: bytesToBase64(encrypted),
  });
}

// undefined means unreadable: JSON.parse never yields it, while a stored null (no open draft) is a valid value.
async function decryptLocalJson<T>(stored: string): Promise<T | undefined> {
  try {
    const parsed = JSON.parse(stored);
    if (!parsed?.encrypted) return parsed as T;
    const key = await localStorageCryptoKey();
    const iv = base64ToBytes(parsed.iv);
    const payload = base64ToBytes(parsed.payload);
    const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, payload);
    return JSON.parse(new TextDecoder().decode(decrypted)) as T;
  } catch {
    return undefined;
  }
}

async function readSecureLocalJson<T>(secureKey: string, legacyKey: string | undefined, fallback: T): Promise<LocalReadResult<T>> {
  let failed = false;
  const secureValue = localStorage.getItem(secureKey);
  if (secureValue) {
    const decrypted = await decryptLocalJson<T>(secureValue);
    if (decrypted !== undefined) return { value: decrypted, failed };
    failed = true;
  }

  const legacyValue = legacyKey ? localStorage.getItem(legacyKey) : null;
  if (!legacyKey || !legacyValue) return { value: fallback, failed };
  try {
    const parsed = JSON.parse(legacyValue) as T;
    // Never migrate an old copy over a secure value that exists but could not be read.
    if (failed) return { value: parsed, failed };
    try {
      localStorage.setItem(secureKey, await encryptLocalJson(parsed));
      localStorage.removeItem(legacyKey);
    } catch {
      failed = true;
    }
    return { value: parsed, failed };
  } catch {
    return { value: fallback, failed: true };
  }
}

async function writeSecureLocalJson(key: string, value: unknown) {
  localStorage.setItem(key, await encryptLocalJson(value));
}

function canUseDesktopStateApi() {
  if (typeof window === "undefined") return false;
  const host = window.location.hostname.toLowerCase();
  return !import.meta.env.DEV && ["127.0.0.1", "localhost"].includes(host);
}

async function readDesktopState(): Promise<LocalStateReadResult | null> {
  if (!canUseDesktopStateApi()) return null;
  try {
    const response = await fetch("/api/state", { cache: "no-store" });
    if (response.status === 404) return null;
    const data = await response.json().catch(() => ({}));
    const locked = !response.ok || Boolean(data?.readOnly || data?.readError);
    return {
      state: normalizeSharedState(data),
      failedKeys: locked ? ["desktop"] : [],
      storage: "desktop",
      readOnly: locked,
    };
  } catch {
    return null;
  }
}

async function writeDesktopState(state: PersistedState) {
  if (!canUseDesktopStateApi()) return false;
  const response = await fetch("/api/state", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: sharedStateJson(state),
  });
  if (response.status === 404) return false;
  if (response.status === 413) throw new Error(workspaceTooLargeMessage);
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || `Desktop state save failed with status ${response.status}.`);
  }
  return true;
}

async function readLocalStateFallback(): Promise<LocalStateReadResult> {
  const [
    accounts,
    sessions,
    personalMeetings,
    drafts,
    legacyDraft,
    generationLog,
    classGroups,
    rosterTemplates,
    privacySettings,
    auditLog,
  ] = await Promise.all([
    readSecureLocalJson<Account[]>(secureLocalKeys.accounts, legacyLocalKeys.accounts, []),
    readSecureLocalJson<Session[]>(secureLocalKeys.sessions, legacyLocalKeys.sessions, []),
    readSecureLocalJson<PersonalMeeting[]>(secureLocalKeys.personalMeetings, legacyLocalKeys.personalMeetings, []),
    readSecureLocalJson<Record<string, Session>>(secureLocalKeys.drafts, undefined, {}),
    readSecureLocalJson<Session | null>(retiredSecureLocalKeys.draft, legacyLocalKeys.draft, null),
    readSecureLocalJson<Record<string, string[]>>(secureLocalKeys.generationLog, undefined, {}),
    readSecureLocalJson<ClassGroup[]>(secureLocalKeys.classGroups, legacyLocalKeys.classGroups, []),
    readSecureLocalJson<RosterTemplate[]>(secureLocalKeys.rosterTemplates, legacyLocalKeys.rosterTemplates, []),
    readSecureLocalJson<PrivacySettings>(secureLocalKeys.privacySettings, legacyLocalKeys.privacySettings, defaultPrivacySettings),
    readSecureLocalJson<AuditLogEntry[]>(secureLocalKeys.auditLog, legacyLocalKeys.auditLog, []),
  ]);
  const results: [keyof typeof secureLocalKeys, LocalReadResult<unknown>][] = [
    ["accounts", accounts],
    ["sessions", sessions],
    ["personalMeetings", personalMeetings],
    // The retired single draft folds into drafts, so a failure there must protect the new key too.
    ["drafts", { value: null, failed: drafts.failed || legacyDraft.failed }],
    ["generationLog", generationLog],
    ["classGroups", classGroups],
    ["rosterTemplates", rosterTemplates],
    ["privacySettings", privacySettings],
    ["auditLog", auditLog],
  ];
  const failedKeys = results.filter(([, result]) => result.failed).map(([key]) => key);
  unreadableLocalKeys = new Set(failedKeys);

  return {
    state: normalizeSharedState({
      accounts: accounts.value,
      sessions: sessions.value,
      personalMeetings: personalMeetings.value,
      drafts: drafts.value,
      draft: legacyDraft.value,
      generationLog: generationLog.value,
      classGroups: classGroups.value,
      rosterTemplates: rosterTemplates.value,
      privacySettings: privacySettings.value,
      auditLog: auditLog.value,
    }),
    failedKeys,
    storage: "browser",
  };
}

async function readLocalState(): Promise<LocalStateReadResult> {
  return (await readDesktopState()) ?? readLocalStateFallback();
}

// Keys whose stored value could not be read this session. Saves leave them alone, so a damaged value
// is never replaced by the empty fallback the app opened with.
let unreadableLocalKeys = new Set<string>();
// Last JSON written per key: unchanged keys are not re-encrypted on every keystroke.
const lastWrittenLocalJson = new Map<string, string>();

function clearClassLoopLocalPersistence() {
  const keepKeys = new Set(
    [...unreadableLocalKeys].map((key) => secureLocalKeys[key as keyof typeof secureLocalKeys]).filter(Boolean),
  );
  // The unreadable values still need the key that may decrypt them later.
  if (keepKeys.size) keepKeys.add(localStorageKeyName);
  [
    ...Object.values(secureLocalKeys),
    ...Object.values(retiredSecureLocalKeys),
    ...Object.values(legacyLocalKeys),
    ...localPreferenceKeys,
  ].forEach((key) => {
    if (!keepKeys.has(key)) localStorage.removeItem(key);
  });
  lastWrittenLocalJson.clear();
  if (!keepKeys.size) localStorageCryptoKeyPromise = null;
}

// structuredTranscript.text repeated the segments; drop it from older saves so workspaces stay under the size caps.
function withoutLegacyTranscriptText<T extends { structuredTranscript?: StructuredTranscript }>(record: T): T {
  if (record.structuredTranscript?.text === undefined) return record;
  const { text: _legacyText, ...structuredTranscript } = record.structuredTranscript;
  return { ...record, structuredTranscript };
}

// Matches persistence: an ownerless session is real data, not the sample teacher's.
function isDemoOwnedSession(session: Session | null) {
  return Boolean(session?.isDemo) || normalizeEmail(session?.ownerEmail ?? "") === normalizeEmail(demoTeacherEmail);
}

function persistableSharedState(state: PersistedState): PersistedState {
  const demoOwner = normalizeEmail(demoTeacherEmail);

  return {
    accounts: state.accounts.filter((account) => !account.demo && !isDemoEmail(account.email)),
    sessions: state.sessions.filter((session) => !isDemoOwnedSession(session)).map(withoutLegacyTranscriptText),
    personalMeetings: state.personalMeetings
      .filter((meeting) => !isDemoEmail(meeting.ownerEmail))
      .map(withoutLegacyTranscriptText),
    drafts: Object.fromEntries(
      Object.entries(state.drafts)
        .filter(([, draft]) => !isDemoOwnedSession(draft))
        .map(([owner, draft]) => [owner, withoutLegacyTranscriptText(draft)]),
    ),
    generationLog: Object.fromEntries(Object.entries(state.generationLog).filter(([owner]) => !isDemoEmail(owner))),
    demoLoaded: false,
    classGroups: state.classGroups.filter((group) => normalizeEmail(group.ownerEmail) !== demoOwner),
    rosterTemplates: state.rosterTemplates.filter((template) => normalizeEmail(template.ownerEmail) !== demoOwner),
    privacySettings: state.privacySettings,
    auditLog: state.auditLog.filter((entry) => !isDemoEmail(entry.actorEmail)),
    billingProfile: normalizeBillingProfile(state.billingProfile),
  };
}

function hasPersistableUserData(state: PersistedState) {
  const privacyChanged = JSON.stringify(state.privacySettings) !== JSON.stringify(defaultPrivacySettings);
  return Boolean(
    state.accounts.length ||
      state.sessions.length ||
      state.personalMeetings.length ||
      Object.keys(state.drafts).length ||
      Object.keys(state.generationLog).length ||
      state.classGroups.length ||
      state.rosterTemplates.length ||
      state.auditLog.length ||
      privacyChanged,
  );
}

async function writeLocalStateFallback(state: PersistedState) {
  const persistable = persistableSharedState(state);
  if (!hasPersistableUserData(persistable)) {
    clearClassLoopLocalPersistence();
    return;
  }
  // Largest first and one at a time: a quota failure stops before smaller keys get ahead of the stored sessions.
  const entries: [keyof typeof secureLocalKeys, unknown][] = [
    ["sessions", persistable.sessions],
    ["drafts", persistable.drafts],
    ["personalMeetings", persistable.personalMeetings],
    ["accounts", persistable.accounts],
    ["generationLog", persistable.generationLog],
    ["classGroups", persistable.classGroups],
    ["rosterTemplates", persistable.rosterTemplates],
    ["privacySettings", persistable.privacySettings],
    ["auditLog", persistable.auditLog],
  ];
  for (const [name, value] of entries) {
    if (unreadableLocalKeys.has(name)) continue;
    const key = secureLocalKeys[name];
    const json = JSON.stringify(value);
    if (lastWrittenLocalJson.get(key) === json && localStorage.getItem(key)) continue;
    lastWrittenLocalJson.delete(key);
    await writeSecureLocalJson(key, value);
    lastWrittenLocalJson.set(key, json);
  }
  // The drafts key now holds the old device-wide slot, so the retired copies can go.
  if (!unreadableLocalKeys.has("drafts")) {
    [...Object.values(retiredSecureLocalKeys), legacyLocalKeys.demoLoaded, legacyLocalKeys.billingProfile].forEach((key) =>
      localStorage.removeItem(key),
    );
  }
}

// Resolves false when skipped because a newer state is already queued behind this one.
async function writeLocalState(state: PersistedState, storage: LocalStateReadResult["storage"], isSuperseded?: () => boolean) {
  if (isSuperseded?.()) return false;
  if (storage === "desktop") {
    const savedToDesktop = await writeDesktopState(state);
    if (savedToDesktop) return true;
  }
  await writeLocalStateFallback(state);
  return true;
}

function normalizeDrafts(drafts: unknown, legacyDraft: unknown): Record<string, Session> {
  const normalized: Record<string, Session> = {};
  const add = (value: unknown) => {
    if (!isRecord(value) || typeof value.id !== "string") return;
    const draft = value as unknown as Session;
    const owner = sessionOwnerEmail(draft);
    if (!normalized[owner]) normalized[owner] = draft;
  };
  if (isRecord(drafts)) Object.values(drafts).forEach(add);
  // Older saves kept one device-wide draft; it moves to its owner's slot.
  add(legacyDraft);
  return normalized;
}

function normalizeGenerationLog(value: unknown): Record<string, string[]> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .filter((entry): entry is [string, unknown[]] => Array.isArray(entry[1]))
      .map(([owner, days]) => [
        normalizeEmail(owner),
        days.filter((day): day is string => typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day)),
      ]),
  );
}

const generationLogDays = 7;

function withGenerationRecorded(log: Record<string, string[]>, ownerEmail: string) {
  const owner = normalizeEmail(ownerEmail);
  const oldest = localDayKey(new Date(Date.now() - generationLogDays * 86_400_000));
  return { ...log, [owner]: [...(log[owner] ?? []).filter((day) => day >= oldest), localDayKey()] };
}

const auditEntriesPerActor = 250;

// The cap is per actor: on a shared device, students signing in and out must not push a teacher's history out.
function withAuditEntry(
  log: AuditLogEntry[],
  actor: Pick<AuditActor, "email" | "role">,
  action: string,
  detail: string,
  retentionDays: number,
): AuditLogEntry[] {
  const now = Date.now();
  const actorEmail = normalizeEmail(actor.email);
  const oldest = now - retentionDays * 86_400_000;
  let actorEntries = 0;
  return [
    {
      id: `audit-${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
      actorEmail: actor.email,
      actorRole: actor.role,
      action,
      detail,
      createdAt: new Date(now).toISOString(),
    },
    ...log,
  ].filter((entry) => {
    if (new Date(entry.createdAt).getTime() < oldest) return false;
    if (normalizeEmail(entry.actorEmail) !== actorEmail) return true;
    actorEntries += 1;
    return actorEntries <= auditEntriesPerActor;
  });
}

function withOwnerDraft(drafts: Record<string, Session>, ownerEmail: string, draft: Session | null) {
  const owner = normalizeEmail(ownerEmail);
  const { [owner]: _previous, ...rest } = drafts;
  return draft ? { ...rest, [owner]: draft } : rest;
}

// The cloud copy and the cloud tools see one owner's draft, never another local teacher's.
function ownerWorkspaceView(state: PersistedState, ownerEmail: string): OwnerWorkspaceView {
  const { drafts, generationLog: _generationLog, ...rest } = state;
  return { ...rest, draft: drafts[normalizeEmail(ownerEmail)] ?? null };
}

function emptySharedState(): PersistedState {
  return {
    accounts: demoAccounts,
    sessions: [],
    personalMeetings: [],
    drafts: {},
    generationLog: {},
    demoLoaded: false,
    classGroups: [],
    rosterTemplates: [],
    privacySettings: defaultPrivacySettings,
    auditLog: [],
    billingProfile: defaultBillingProfile,
  };
}

function normalizeSharedState(data: Partial<SharedState> & { draft?: unknown }): SharedState {
  const normalized = persistableSharedState({
    accounts: Array.isArray(data.accounts) ? data.accounts : [],
    sessions: Array.isArray(data.sessions) ? data.sessions : [],
    personalMeetings: Array.isArray(data.personalMeetings) ? data.personalMeetings : [],
    drafts: normalizeDrafts(data.drafts, data.draft),
    generationLog: normalizeGenerationLog(data.generationLog),
    demoLoaded: Boolean(data.demoLoaded),
    classGroups: Array.isArray(data.classGroups) ? data.classGroups : [],
    rosterTemplates: Array.isArray(data.rosterTemplates) ? data.rosterTemplates : [],
    privacySettings: {
      ...defaultPrivacySettings,
      ...(data.privacySettings ?? {}),
      retentionDays: Math.min(
        2555,
        Math.max(
          30,
          Math.round(Number(data.privacySettings?.retentionDays) || defaultPrivacySettings.retentionDays),
        ),
      ),
      noTrainingOnStudentData: true,
    },
    auditLog: Array.isArray(data.auditLog) ? data.auditLog : [],
    billingProfile: normalizeBillingProfile(data.billingProfile),
  });

  return {
    ...normalized,
    accounts: mergeAccounts(normalized.accounts),
    updatedAt: data.updatedAt,
  };
}

function sharedStateJson(state: PersistedState) {
  return JSON.stringify({
    accounts: state.accounts,
    sessions: state.sessions,
    personalMeetings: state.personalMeetings,
    drafts: state.drafts,
    generationLog: state.generationLog,
    demoLoaded: state.demoLoaded,
    classGroups: state.classGroups,
    rosterTemplates: state.rosterTemplates,
    privacySettings: state.privacySettings,
    auditLog: state.auditLog,
    billingProfile: state.billingProfile,
  });
}

function safeBackgroundUrl(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return "linear-gradient(transparent, transparent)";
  try {
    const parsed = new URL(trimmed, window.location.origin);
    const isLocalHttp = parsed.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname);
    if (!["https:", "data:", "blob:"].includes(parsed.protocol) && !isLocalHttp) {
      return "linear-gradient(transparent, transparent)";
    }
  } catch {
    return "linear-gradient(transparent, transparent)";
  }
  const sanitized = trimmed.replace(/["\\\n\r]/g, "");
  return `url("${sanitized}")`;
}

function csvEscape(value: string) {
  const clean = value ?? "";
  // Spreadsheets evaluate cells starting with = + - @ tab or CR as formulas; a leading quote keeps them as text.
  const safe = /^[=+\-@\t\r]/.test(clean) ? `'${clean}` : clean;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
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

function rosterStudentsFromCsv(text: string) {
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
function mergeImportedRoster(current: Student[], imported: Student[]) {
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
          email: row.email,
          aliases: uniqueText([...(existing.aliases ?? []), ...(row.aliases ?? [])]),
          // Same rule as the email input: a new email drops the old account link, so the old account loses access.
          ...(existing.linkedAccountEmail && normalizeEmail(existing.linkedAccountEmail) !== row.email
            ? { linkedAccountEmail: "" }
            : {}),
        }
      : row;
  });
  return { students, removed: unmatched.size };
}

function csvImportMessage(fileName: string, imported: number, skipped: number, removed: number) {
  const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
  return [
    `Imported ${plural(imported, "student")} from ${fileName}.`,
    skipped ? `Skipped ${plural(skipped, "row")} without a name and email.` : "",
    removed ? `Removed ${plural(removed, "student")} not in the file.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function rosterToCsv(students: Student[]) {
  return [
    ["Name", "Email", "Aliases"].map(csvEscape).join(","),
    ...students.map((student) =>
      [student.name, student.email, uniqueText(student.aliases ?? []).join("; ")].map(csvEscape).join(","),
    ),
  ].join("\n");
}

function downloadTextFile(filename: string, contents: string, type = "text/plain") {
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

function setStudentSubmission(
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
function submissionActivityAt(submission?: StudentSubmission) {
  return Math.max(0, ...[submission?.submittedAt, submission?.reviewedAt].map((value) => Date.parse(value ?? "") || 0));
}

function makePublishAudit(session: Session): PublishAuditEntry[] {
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

function App() {
  const [route, setRoute] = useState<RouteKey>(getRoute);
  const [accounts, setAccounts] = useState<Account[]>(demoAccounts);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [personalMeetings, setPersonalMeetings] = useState<PersonalMeeting[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Session>>({});
  const [generationLog, setGenerationLog] = useState<Record<string, string[]>>({});
  const [integrationImportForm, setIntegrationImportForm] =
    useState<ImportFormState>(emptyIntegrationImportForm);
  const [pendingIntegrationImport, setPendingIntegrationImport] =
    useState<PreparedIntegrationImport | null>(null);
  const [integrationImportReceipts, setIntegrationImportReceipts] =
    useState<IntegrationImportReceipt[]>([]);
  const [selectedStudentId, setSelectedStudentId] = useState<string>(() => {
    try {
      return localStorage.getItem("classloop:selected-student") ?? "maya";
    } catch {
      // Browsers that block site storage throw here; the landing pages must still render.
      return "maya";
    }
  });
  const [auth, setAuth] = useState<AuthSession | null>(null);
  // Query-only hash changes (another meeting, back/forward between reports) must re-render pages that read getParam().
  const [, setHashKey] = useState(() => window.location.hash);
  const [theme, setTheme] = useState<ThemeSettings>(defaultTheme);
  const [demoLoaded, setDemoLoaded] = useState(false);
  const [classGroups, setClassGroups] = useState<ClassGroup[]>([]);
  const [rosterTemplates, setRosterTemplates] = useState<RosterTemplate[]>([]);
  const [rosterPromptSession, setRosterPromptSession] = useState<Session | null>(null);
  const [privacySettings, setPrivacySettings] = useState<PrivacySettings>(defaultPrivacySettings);
  const [auditLog, setAuditLog] = useState<AuditLogEntry[]>([]);
  const [billingProfile, setBillingProfile] = useState<BillingProfile>(defaultBillingProfile);
  const [sharedReady, setSharedReady] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [walkthroughOpen, setWalkthroughOpen] = useState(false);
  const [walkthroughStepIndex, setWalkthroughStepIndex] = useState(0);
  const [landingMode, setLandingMode] = useState(isLandingHash);
  const [landingPage, setLandingPage] = useState<LandingPageKey>(getLandingPage);
  const [publicDemoOnly, setPublicDemoOnly] = useState(() => isDemoOnlyOverride());
  const [bootPhase, setBootPhase] = useState<BootPhase>("local");
  const [workspaceNotice, setWorkspaceNotice] = useState<WorkspaceNotice | null>(null);
  const [localStorageTarget, setLocalStorageTarget] = useState<LocalStateReadResult["storage"]>("browser");
  const [templateLinks, setTemplateLinks] = useState<TemplateLinkManifest>({});
  const [celebrationMoment, setCelebrationMoment] = useState<CelebrationMoment | null>(null);
  const demoSessionRef = useRef(false);
  const preDemoPrivacyRef = useRef<PrivacySettings>(defaultPrivacySettings);
  const staleTabRef = useRef(false);
  const localAuthSecretRef = useRef<LocalAuthSecret | null>(null);
  const lastSharedJsonRef = useRef(sharedStateJson(persistableSharedState(emptySharedState())));
  const pendingSharedJsonRef = useRef(lastSharedJsonRef.current);
  const localWriteQueueRef = useRef<Promise<void>>(Promise.resolve());
  const integrationImportOwnerRef = useRef("");

  // Teachers each get their own draft slot; the rest of the app reads and writes the signed-in teacher's.
  const draftOwnerKey = auth?.role === "teacher" ? normalizeEmail(auth.email) : "";
  const draft = draftOwnerKey ? drafts[draftOwnerKey] ?? null : null;
  const setDraft = useCallback<React.Dispatch<React.SetStateAction<Session | null>>>(
    (value) => {
      if (!draftOwnerKey) return;
      setDrafts((current) => {
        const previous = current[draftOwnerKey] ?? null;
        const next = typeof value === "function" ? value(previous) : value;
        return next === previous ? current : withOwnerDraft(current, draftOwnerKey, next);
      });
    },
    [draftOwnerKey],
  );

  useEffect(() => {
    const ownerKey = auth?.accountId ?? "";
    if (integrationImportOwnerRef.current && ownerKey !== integrationImportOwnerRef.current) {
      setPendingIntegrationImport(null);
      setIntegrationImportForm(emptyIntegrationImportForm);
      setIntegrationImportReceipts([]);
    }
    integrationImportOwnerRef.current = ownerKey;
  }, [auth?.accountId]);

  const setPersistenceBaseline = useCallback((state: PersistedState) => {
    const baselineJson = sharedStateJson(persistableSharedState(state));
    lastSharedJsonRef.current = baselineJson;
    pendingSharedJsonRef.current = baselineJson;
  }, []);

  // Boot and fallback paths load one whole workspace into memory and mark it as already saved.
  const applySharedState = useCallback(
    (state: PersistedState) => {
      setAccounts(state.accounts);
      setSessions(state.sessions);
      setPersonalMeetings(state.personalMeetings);
      setDrafts(state.drafts);
      setGenerationLog(state.generationLog);
      setDemoLoaded(state.demoLoaded);
      setClassGroups(state.classGroups);
      setRosterTemplates(state.rosterTemplates);
      setPrivacySettings(state.privacySettings);
      setAuditLog(state.auditLog);
      setBillingProfile(defaultBillingProfile);
      setPersistenceBaseline(state);
    },
    [setPersistenceBaseline],
  );

  const enqueueLocalStateWrite = useCallback(
    (
      state: PersistedState,
      storageTarget: LocalStateReadResult["storage"] = localStorageTarget,
      // Only the background save may be skipped for a newer state; awaited saves must really write.
      coalesce = false,
    ): Promise<void> => {
      // Demo sessions never touch the real stored workspace.
      if (publicDemoOnly || demoSessionRef.current) return Promise.resolve();
      // A tab another tab has saved over must not write its older snapshot back, and callers must not report a save.
      if (staleTabRef.current) {
        setWorkspaceNotice(staleTabNotice);
        return Promise.reject(new Error(staleTabNotice.message));
      }
      const persistableState = persistableSharedState(state);
      const nextJson = sharedStateJson(persistableState);
      if (nextJson === pendingSharedJsonRef.current) return localWriteQueueRef.current;

      pendingSharedJsonRef.current = nextJson;
      const writeAttempt = localWriteQueueRef.current
        .catch(() => undefined)
        // Latest wins: typing queues one save per keystroke, and only the newest state needs writing.
        .then(() => writeLocalState(persistableState, storageTarget, coalesce ? () => pendingSharedJsonRef.current !== nextJson : undefined))
        .then((written) => {
          if (!written) return;
          lastSharedJsonRef.current = nextJson;
          setWorkspaceNotice((notice) =>
            notice === localWriteFailureNotice ||
            notice === workspaceTooLargeNotice ||
            notice === storageFullNotice ||
            notice?.title === desktopWriteFailureNotice.title
              ? null
              : notice,
          );
        })
        .catch((error) => {
          if (pendingSharedJsonRef.current === nextJson) {
            pendingSharedJsonRef.current = lastSharedJsonRef.current;
          }
          setWorkspaceNotice(
            error instanceof Error && error.message === workspaceTooLargeMessage
              ? workspaceTooLargeNotice
              : error instanceof DOMException && error.name === "QuotaExceededError"
                ? storageFullNotice
                : storageTarget === "desktop"
                ? {
                    ...desktopWriteFailureNotice,
                    message: `${error instanceof Error ? `${error.message} ` : ""}${desktopWriteFailureNotice.message}`,
                  }
                : localWriteFailureNotice,
          );
          throw error;
        });
      localWriteQueueRef.current = writeAttempt.catch(() => undefined);
      return writeAttempt;
    },
    [localStorageTarget, publicDemoOnly],
  );

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && !event.key.startsWith("classloop:secure:")) return;
      staleTabRef.current = true;
      setWorkspaceNotice(staleTabNotice);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    const key = themePresets[theme.key] ? theme.key : defaultTheme.key;
    document.documentElement.dataset.theme = key;
    document.documentElement.style.setProperty("--green", theme.accent ?? defaultTheme.accent);
    document.documentElement.style.setProperty("--primary", theme.accent ?? defaultTheme.accent);
    document.documentElement.style.setProperty("--on-primary", readableTextOnAccent(theme.accent ?? defaultTheme.accent));
    document.documentElement.style.setProperty("--custom-backdrop", safeBackgroundUrl(theme.imageUrl ?? ""));
  }, [theme]);

  useEffect(() => {
    // Dark themes keep light text tokens, which print as near-invisible text on white paper (Cmd+P included).
    const root = document.documentElement;
    let savedTheme: string | undefined;
    const beforePrint = () => {
      savedTheme = root.dataset.theme;
      root.dataset.theme = defaultTheme.key;
    };
    const afterPrint = () => {
      if (savedTheme) root.dataset.theme = savedTheme;
    };
    window.addEventListener("beforeprint", beforePrint);
    window.addEventListener("afterprint", afterPrint);
    return () => {
      window.removeEventListener("beforeprint", beforePrint);
      window.removeEventListener("afterprint", afterPrint);
    };
  }, []);

  useEffect(() => {
    let active = true;
    fetch("/classloop-template-links.json", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : {}))
      .then((manifest) => {
        if (active) setTemplateLinks(normalizeTemplateLinkManifest(manifest));
      })
      .catch(() => {
        if (active) setTemplateLinks({});
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    setBootPhase("local");
    setWorkspaceNotice(null);
    if (publicDemoOnly) {
      applySharedState(emptySharedState());
      setSelectedStudentId("maya");
      setLocalStorageTarget("browser");
      setBootPhase("ready");
      setSharedReady(true);
      return () => {
        active = false;
      };
    }

    // Reset before the read, so a save by another tab during the read still marks this tab stale.
    staleTabRef.current = false;
    readLocalState()
      .then((localResult) => {
        if (!active) return;
        setLocalStorageTarget(localResult.storage);
        applySharedState(localResult.state);
        setWorkspaceNotice(
          localResult.failedKeys.length
            ? localResult.storage === "desktop"
              ? desktopReadFailureNotice
              : localReadFailureNotice
            : null,
        );
        setBootPhase("ready");
      })
      .catch(() => {
        if (!active) return;
        // Nothing was read, so nothing stored may be saved over until the user chooses to start fresh.
        unreadableLocalKeys = new Set(Object.keys(secureLocalKeys));
        applySharedState(emptySharedState());
        setLocalStorageTarget("browser");
        setWorkspaceNotice(localReadFailureNotice);
        setBootPhase("ready");
      })
      .finally(() => {
        if (active) setSharedReady(true);
      });

    return () => {
      active = false;
    };
  }, [applySharedState, publicDemoOnly]);

  useEffect(() => {
    if (publicDemoOnly || auth?.demo) return;
    try {
      localStorage.setItem("classloop:selected-student", selectedStudentId);
    } catch {
      // A remembered student is a convenience; blocked storage just skips it.
    }
  }, [auth?.demo, publicDemoOnly, selectedStudentId]);

  useEffect(() => {
    if (!sharedReady) return;
    if (publicDemoOnly || auth?.demo || demoSessionRef.current) return;
    void enqueueLocalStateWrite(
      {
        accounts,
        sessions,
        personalMeetings,
        drafts,
        generationLog,
        demoLoaded,
        classGroups,
        rosterTemplates,
        privacySettings,
        auditLog,
        billingProfile,
      },
      undefined,
      true,
    ).catch(() => undefined);
  }, [accounts, auditLog, auth?.demo, billingProfile, classGroups, demoLoaded, drafts, enqueueLocalStateWrite, generationLog, personalMeetings, privacySettings, publicDemoOnly, rosterTemplates, sessions, sharedReady]);

  // Delete a teacher's uploaded Filestack file once no session or draft of theirs references it any more.
  const uploadedFileOwner =
    filestackResourceUploadsEnabled && sharedReady && auth?.role === "teacher" && !auth.demo ? normalizeEmail(auth.email) : "";
  // Tracked by handle and `${session.id}:${resource.id}`, so editing an uploaded resource's URL never deletes its file.
  const uploadedFiles = useMemo(() => {
    const handles = new Map<string, Set<string>>();
    const keys = new Set<string>();
    if (!uploadedFileOwner) return { handles, keys };
    [...sessions, ...(draft ? [draft] : [])]
      .filter((session) => sessionOwnerEmail(session) === uploadedFileOwner)
      .forEach((session) =>
        session.resources.forEach((resource) => {
          const key = `${session.id}:${resource.id}`;
          keys.add(key);
          const handle = filestackHandleFromUrl(resource.url);
          if (handle) handles.set(handle, (handles.get(handle) ?? new Set<string>()).add(key));
        }),
      );
    return { handles, keys };
  }, [draft, sessions, uploadedFileOwner]);
  const previousUploadedFilesRef = useRef({ owner: "", files: uploadedFiles });
  useEffect(() => {
    const previous = previousUploadedFilesRef.current;
    previousUploadedFilesRef.current = { owner: uploadedFileOwner, files: uploadedFiles };
    if (!uploadedFileOwner || previous.owner !== uploadedFileOwner) return;
    previous.files.handles.forEach((keys, handle) => {
      if (uploadedFiles.handles.has(handle) || [...keys].some((key) => uploadedFiles.keys.has(key))) return;
      removeUploadedResourceFile(handle, uploadedFileOwner);
    });
  }, [uploadedFileOwner, uploadedFiles]);

  useEffect(() => {
    const onHashChange = () => {
      setLandingMode(isLandingHash());
      setLandingPage(getLandingPage());
      setRoute(getRoute());
      setHashKey(window.location.hash);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    if (auth?.role === "student" && !studentRoutes.has(route)) {
      navigate("student");
    }
    if (auth?.role === "individual" && !individualRoutes.has(route)) {
      navigate("personal-dashboard");
    }
  }, [auth, route]);

  useEffect(() => {
    if (!sharedReady || !auth || auth.demo) {
      if (!auth || auth?.demo) setBillingProfile(defaultBillingProfile);
      return;
    }
    if (auth.role !== "teacher") {
      setBillingProfile(defaultBillingProfile);
      return;
    }

    let active = true;
    let retryTimer: number | undefined;
    const loadProfile = (attempt: number) => {
      getCloudSession()
        .then((session) => {
          if (!session || normalizeEmail(session.user.email ?? "") !== normalizeEmail(auth.email)) {
            if (active) setBillingProfile(defaultBillingProfile);
            return null;
          }
          return getCloudProfile(auth.email);
        })
        .then((profile) => {
          if (active && profile) {
            setBillingProfile(normalizeTrustedBillingProfile(profile.billingProfile));
          }
        })
        .catch(() => {
          if (!active) return;
          // One flaky request must not downgrade a paying teacher for the whole session.
          if (attempt < 3) retryTimer = window.setTimeout(() => loadProfile(attempt + 1), 1500);
          else setBillingProfile(defaultBillingProfile);
        });
    };
    const reloadWhenOnline = () => {
      window.clearTimeout(retryTimer);
      loadProfile(1);
    };
    loadProfile(1);
    window.addEventListener("online", reloadWhenOnline);

    return () => {
      active = false;
      window.clearTimeout(retryTimer);
      window.removeEventListener("online", reloadWhenOnline);
    };
  }, [auth?.accountId, auth?.demo, auth?.email, auth?.role, sharedReady]);

  const sortedSessions = useMemo(
    () => [...sessions].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()),
    [sessions],
  );

  const teacherSessions = useMemo(
    () => (auth?.role === "teacher" ? teacherSessionsFor(sortedSessions, auth.email) : []),
    [auth, sortedSessions],
  );
  const teacherRosterTemplates = useMemo(
    () =>
      auth?.role === "teacher"
        ? rosterTemplates.filter((template) => normalizeEmail(template.ownerEmail) === normalizeEmail(auth.email))
        : [],
    [auth, rosterTemplates],
  );
  const teacherClassGroups = useMemo(
    () =>
      auth?.role === "teacher"
        ? classGroups.filter((group) => normalizeEmail(group.ownerEmail) === normalizeEmail(auth.email))
        : [],
    [auth, classGroups],
  );
  const activeTheme = useMemo(
    () => ({
      ...defaultTheme,
      ...theme,
      key: themePresets[theme.key] ? theme.key : defaultTheme.key,
      imageUrl: theme.imageUrl ?? "",
    }),
    [theme],
  );

  const startWalkthrough = () => {
    setWalkthroughStepIndex(0);
    if (auth) navigate(auth.role === "teacher" ? "dashboard" : auth.role === "individual" ? "personal-dashboard" : "student");
    setWalkthroughOpen(false);
    window.setTimeout(() => setWalkthroughOpen(true), 0);
  };

  const appendAudit = (
    action: string,
    detail: string,
    actor: AuditActor | null = auth,
  ) => {
    if (!actor || !privacySettings.auditLogEnabled) return;
    if (actor.demo) return;
    setAuditLog((current) => withAuditEntry(current, actor, action, detail, privacySettings.retentionDays));
  };

  const currentState = (): SharedState => ({
    accounts,
    sessions,
    personalMeetings,
    drafts,
    generationLog,
    demoLoaded,
    classGroups,
    rosterTemplates,
    privacySettings,
    auditLog,
    billingProfile: defaultBillingProfile,
  });

  // The signed-in owner's slice in the cloud copy's shape (one draft), for the cloud upload and download tools.
  const currentOwnerView = (): OwnerWorkspaceView => ownerWorkspaceView(currentState(), auth?.email ?? "");

  const migrateOwnerEmail = (previousEmail: string, nextEmail: string) => {
    const previousOwner = normalizeEmail(previousEmail);
    const nextOwner = normalizeEmail(nextEmail);
    const migratedWorkspace = reassignOwnerEmailInWorkspace(
      ownerWorkspaceView(currentState(), previousOwner),
      previousOwner,
      nextOwner,
    );
    setSessions(migratedWorkspace.sessions);
    setPersonalMeetings(migratedWorkspace.personalMeetings);
    setDrafts((current) => {
      const moved = withOwnerDraft(current, previousOwner, null);
      return migratedWorkspace.draft ? withOwnerDraft(moved, nextOwner, migratedWorkspace.draft) : moved;
    });
    setGenerationLog((current) => {
      const { [previousOwner]: days, ...rest } = current;
      return days ? { ...rest, [nextOwner]: [...(rest[nextOwner] ?? []), ...days] } : current;
    });
    setClassGroups(migratedWorkspace.classGroups);
    setRosterTemplates(migratedWorkspace.rosterTemplates);
    setAuditLog(migratedWorkspace.auditLog);
  };

  // Any successful cloud write proves the cloud copy is reachable again, so earlier cloud failures are stale.
  const clearCloudNotice = () => setWorkspaceNotice((notice) => (notice?.kind === "cloud" ? null : notice));

  // Edits the cloud copy itself (read-modify-write) so this device never replaces records it has not downloaded.
  // patch returns null when the cloud copy does not hold the data, so nothing needs to change there.
  const syncOwnerStateToCloud = async (
    ownerEmail: string,
    failureTitle: string,
    patch: (remote: Partial<CloudWorkspaceState>) => Partial<CloudWorkspaceState> | null,
  ): Promise<CloudCopySyncResult> => {
    const cloudSession = await getCloudSession().catch(() => null);
    if (normalizeEmail(cloudSession?.user.email ?? "") !== normalizeEmail(ownerEmail)) return "skipped";
    const patchRemote = (remote: Partial<CloudWorkspaceState> | null) =>
      remote ? patch(reownCloudWorkspaceState(remote, ownerEmail)) : null;
    // Checked after the session: without one the plan is unknown, so signing in is the right advice.
    if (!isPaidPlan(billingProfile)) {
      // Free accounts cannot write the cloud copy (403), but can read it to tell the teacher it still holds this data.
      const snapshot = await getCloudWorkspaceState<CloudWorkspaceState>(ownerEmail).catch(() => undefined);
      if (snapshot === undefined) return "pro_required";
      if (!patchRemote(snapshot?.state ?? null)) return "synced";
      if (!staleTabRef.current) {
        setWorkspaceNotice({
          severity: "warning",
          kind: "cloud",
          title: failureTitle,
          message:
            "This change was saved on this device only. Your ClassLoop cloud copy still holds this data because cloud sync is a Pro feature. Upgrade to Pro in Plan options and repeat this, or contact ClassLoop support, to remove it there.",
        });
      }
      return "pro_required";
    }
    try {
      const written = await patchCloudWorkspaceState<CloudWorkspaceState>(ownerEmail, patchRemote);
      // Only a device that was already in step with the cloud copy stays in step after a partial edit.
      if (written && isSameCloudVersion(syncedCloudVersion(ownerEmail), written.readVersion)) {
        rememberSyncedCloudVersion(ownerEmail, written.updatedAt);
      }
      clearCloudNotice();
      return "synced";
    } catch (error) {
      // The stale-tab warning explains why nothing saves here, so it must stay visible.
      if (staleTabRef.current) return "failed";
      setWorkspaceNotice({
        severity: "warning",
        kind: "cloud",
        title: failureTitle,
        message:
          error instanceof Error && error.message === workspaceTooLargeMessage
            ? error.message
            : "ClassLoop could not update the cloud copy. Reconnect cloud sync, then download or upload from Plan options before using another device.",
      });
      return "failed";
    }
  };

  const applyCloudState = async (state: Partial<CloudWorkspaceState>) => {
    if (!auth) return;
    const owner = normalizeEmail(auth.email);
    const local = currentState();
    const { draft: mergedDraft, ...merged } = mergeOwnerCloudWorkspaceState(ownerWorkspaceView(local, owner), state, owner);
    const normalized = normalizeSharedState({
      ...merged,
      drafts: withOwnerDraft(local.drafts, owner, mergedDraft),
      generationLog: local.generationLog,
    });
    await enqueueLocalStateWrite(normalized);
    setSessions(normalized.sessions);
    setPersonalMeetings(normalized.personalMeetings);
    setDrafts(normalized.drafts);
    setDemoLoaded(normalized.demoLoaded);
    setClassGroups(normalized.classGroups);
    setRosterTemplates(normalized.rosterTemplates);
    setPrivacySettings(normalized.privacySettings);
    setAuditLog(normalized.auditLog);
    setPersistenceBaseline(normalized);
  };

  const handleThemeChange: React.Dispatch<React.SetStateAction<ThemeSettings>> = (value) => {
    // Resolved outside the updater: state updaters must stay pure (StrictMode runs them twice).
    const nextTheme = typeof value === "function" ? value(theme) : value;
    setTheme(nextTheme);
    if (auth && !auth.demo) {
      setAccounts((accountsCurrent) =>
        accountsCurrent.map((account) => (account.id === auth.accountId ? { ...account, theme: nextTheme } : account)),
      );
    }
  };

  const studentPortalSessions = useMemo(
    () =>
      auth?.role === "student"
        ? auth.multiDevicePending
          ? []
          : studentSessionsFor(sortedSessions, auth.email).map((session) => studentPortalView(session, auth.email))
        : teacherSessions,
    [auth, sortedSessions, teacherSessions],
  );
  const individualMeetings = useMemo(
    () =>
      auth?.role === "individual"
        ? personalMeetings
            .filter((meeting) => normalizeEmail(meeting.ownerEmail) === normalizeEmail(auth.email))
            .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
        : [],
    [auth, personalMeetings],
  );
  const visibleDraft = draft && sessionOwnerEmail(draft) === draftOwnerKey ? draft : null;
  const latestPublished = teacherSessions.find((session) => session.status === "published") ?? teacherSessions[0];
  const effectiveRoute =
    auth?.role === "student" && !studentRoutes.has(route)
      ? "student"
      : auth?.role === "individual" && !individualRoutes.has(route)
        ? "personal-dashboard"
        : route;
  const hasPaidAccess = isPaidPlan(billingProfile);
  const todayKey = localDayKey();
  // A published draft stays in the slot with the same id as its session, so count ids once.
  const sessionsDatedToday = new Set(
    [...teacherSessions, ...(visibleDraft ? [visibleDraft] : [])]
      .filter((session) => localDayKey(session.date) === todayKey)
      .map((session) => session.id),
  ).size;
  // The generation log survives deleting a session, so deleting today's session does not hand back a free generation.
  const freeSessionsToday = Math.max(
    sessionsDatedToday,
    (generationLog[draftOwnerKey] ?? []).filter((day) => day === todayKey).length,
  );
  const freeLimitReached = !hasPaidAccess && freeSessionsToday >= 1;
  const activeAccount = auth ? accounts.find((account) => account.id === auth.accountId) : undefined;
  const activeAuditLog = auth
    ? auditLog.filter((entry) => normalizeEmail(entry.actorEmail) === normalizeEmail(auth.email))
    : [];
  const triggerCelebration = (title: string, detail: string) => {
    setCelebrationMoment({ id: Date.now(), title, detail });
  };

  const updatePersonalMeetingById = (meetingId: string, updater: (meeting: PersonalMeeting) => PersonalMeeting) => {
    if (!auth || auth.role !== "individual") return;
    const ownerEmail = normalizeEmail(auth.email);
    setPersonalMeetings((current) =>
      current
        .map((meeting) =>
          meeting.id === meetingId && normalizeEmail(meeting.ownerEmail) === ownerEmail
            ? {
                ...updater(meeting),
                updatedAt: new Date().toISOString(),
              }
            : meeting,
        )
        .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()),
    );
  };

  const createPersonalMeeting = (title: string, minutes: string, structuredTranscript?: StructuredTranscript) => {
    if (!auth || auth.role !== "individual") return;
    const meeting = createPersonalMeetingDraft({
      ownerEmail: auth.email,
      title,
      minutes,
      structuredTranscript,
    });
    setPersonalMeetings((current) => [meeting, ...current]);
    appendAudit("create_personal_meeting", `Created personal meeting ${meeting.title}.`);
    triggerCelebration("Personal meeting ready", `${meeting.tasks.length} tasks were drafted for your follow-through.`);
    navigate("personal-meetings", { meeting: meeting.id });
  };

  const updatePersonalTask = (meetingId: string, taskId: string, changes: Partial<PersonalTask>) => {
    updatePersonalMeetingById(meetingId, (meeting) => ({
      ...meeting,
      tasks: meeting.tasks.map((task) => (task.id === taskId ? { ...task, ...changes } : task)),
    }));
  };

  const deletePersonalMeeting = (meetingId: string) => {
    if (!auth || auth.role !== "individual") return;
    const ownerEmail = normalizeEmail(auth.email);
    const meeting = personalMeetings.find(
      (item) => item.id === meetingId && normalizeEmail(item.ownerEmail) === ownerEmail,
    );
    if (!meeting) return;
    if (!window.confirm(`Delete "${meeting.title}"? This removes the personal recap and tasks from this workspace.`)) return;
    setPersonalMeetings((current) =>
      current.filter(
        (item) => !(item.id === meetingId && normalizeEmail(item.ownerEmail) === ownerEmail),
      ),
    );
    appendAudit("delete_personal_meeting", `Deleted personal meeting ${meeting.title}.`);
  };

  const updateSession = (session: Session) => {
    if (!auth || auth.role !== "teacher" || sessionOwnerEmail(session) !== normalizeEmail(auth.email)) return;
    const ownerEmail = normalizeEmail(auth.email);
    setSessions((current) => {
      const existing = current.some(
        (item) => item.id === session.id && sessionOwnerEmail(item) === ownerEmail,
      );
      const next = existing
        ? current.map((item) =>
            item.id === session.id && sessionOwnerEmail(item) === ownerEmail ? session : item,
          )
        : [session, ...current];
      return [...next].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    });
  };

  // Each teacher has one draft slot and unpublished drafts live only there, so replacing one loses its review edits.
  const confirmReplaceDraft = (nextSessionId?: string) =>
    visibleDraft?.status !== "draft" ||
    visibleDraft.id === nextSessionId ||
    window.confirm(`Replace the unpublished draft "${visibleDraft.title}"? Its review edits will be lost.`);

  const updateSessionById = (sessionId: string, updater: (session: Session) => Session) => {
    if (!auth || auth.role !== "teacher") return;
    const ownerEmail = normalizeEmail(auth.email);
    setSessions((current) =>
      current
        .map((session) =>
          session.id === sessionId && sessionOwnerEmail(session) === ownerEmail
            ? updater(session)
            : session,
        )
        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()),
    );
    setDraft((current) =>
      current?.id === sessionId && sessionOwnerEmail(current) === ownerEmail
        ? updater(current)
        : current,
    );
  };

  const deleteTeacherSession = async (session: Session) => {
    if (!auth || auth.role !== "teacher") return;
    const ownerEmail = normalizeEmail(auth.email);
    if (sessionOwnerEmail(session) !== ownerEmail) return;
    if (
      !window.confirm(
        `Delete "${session.title}"? This removes the session report and student follow-ups from this workspace.`,
      )
    ) {
      return;
    }

    const nextSessions = sessions.filter(
      (item) => !(item.id === session.id && sessionOwnerEmail(item) === ownerEmail),
    );
    const nextDrafts = draft?.id === session.id ? withOwnerDraft(drafts, ownerEmail, null) : drafts;
    const nextAuditLog =
      privacySettings.auditLogEnabled && !auth.demo
        ? withAuditEntry(auditLog, auth, "delete_session", `Deleted session ${session.title}.`, privacySettings.retentionDays)
        : auditLog;
    const nextState: SharedState = {
      ...currentState(),
      sessions: nextSessions,
      drafts: nextDrafts,
      auditLog: nextAuditLog,
    };

    setSessions(nextSessions);
    setDrafts(nextDrafts);
    setAuditLog(nextAuditLog);
    // enqueueLocalStateWrite already shows the matching save-failure notice.
    const saved = await enqueueLocalStateWrite(nextState).then(
      () => true,
      () => false,
    );
    navigate("dashboard");
    // Deleting only from the cloud would bring the session back from this device's copy on the next upload.
    if (!saved) return;
    void syncOwnerStateToCloud(ownerEmail, "Session deleted on this device", withoutCloudSessions(new Set([session.id])));
  };

  const saveRosterTemplateFromSession = (session: Session, name: string) => {
    if (!auth || auth.role !== "teacher" || !session.students.length) return;
    const now = new Date().toISOString();
    const template: RosterTemplate = {
      id: `roster-template-${Date.now().toString(36)}`,
      ownerEmail: auth.email,
      name: name.trim() || `${session.type} roster`,
      sessionType: session.type,
      students: session.students.map((student, index) => ({ ...student, avatarColor: student.avatarColor || makeRosterStudent(student.name, student.email, index).avatarColor })),
      createdAt: now,
      updatedAt: now,
    };
    setRosterTemplates((current) => [template, ...current]);
    setClassGroups((current) => {
      const existing = current.find(
        (group) =>
          normalizeEmail(group.ownerEmail) === normalizeEmail(auth.email) &&
          group.name.trim().toLowerCase() === template.name.trim().toLowerCase(),
      );
      if (existing) {
        return current.map((group) =>
          group.id === existing.id
            ? {
                ...group,
                defaultSessionType: template.sessionType,
                students: template.students,
                updatedAt: now,
              }
            : group,
        );
      }
      return [
        {
          id: `class-group-${Date.now().toString(36)}`,
          ownerEmail: auth.email,
          name: template.name,
          defaultSessionType: template.sessionType,
          students: template.students,
          createdAt: now,
          updatedAt: now,
        },
        ...current,
      ];
    });
    appendAudit("save_roster_template", `Saved ${template.name} for ${session.type}.`);
  };

  const updateRosterTemplate = (templateId: string, changes: Partial<RosterTemplate>) => {
    if (!auth || auth.role !== "teacher") return;
    const ownerEmail = normalizeEmail(auth.email);
    setRosterTemplates((current) =>
      current.map((template) =>
        template.id === templateId && normalizeEmail(template.ownerEmail) === ownerEmail
          ? {
              ...template,
              ...changes,
              ownerEmail: template.ownerEmail,
              updatedAt: new Date().toISOString(),
            }
          : template,
      ),
    );
  };

  const deleteRosterTemplate = (templateId: string) => {
    if (!auth || auth.role !== "teacher") return;
    const ownerEmail = normalizeEmail(auth.email);
    const template = rosterTemplates.find(
      (item) =>
        item.id === templateId && normalizeEmail(item.ownerEmail) === ownerEmail,
    );
    if (!template || !window.confirm(`Delete saved roster "${template.name}"?`)) return;
    setRosterTemplates((current) =>
      current.filter(
        (template) =>
          !(template.id === templateId && normalizeEmail(template.ownerEmail) === ownerEmail),
      ),
    );
  };

  const createClassGroupFromTemplate = (template: RosterTemplate) => {
    if (!auth || auth.role !== "teacher") return;
    const now = new Date().toISOString();
    const group: ClassGroup = {
      id: `class-group-${Date.now().toString(36)}`,
      ownerEmail: auth.email,
      name: template.name,
      description: "",
      defaultSessionType: template.sessionType,
      students: template.students,
      createdAt: now,
      updatedAt: now,
    };
    setClassGroups((current) => [group, ...current]);
    appendAudit("create_class_group", `Created class group ${group.name}.`);
  };

  const updateClassGroup = (groupId: string, changes: Partial<ClassGroup>) => {
    if (!auth || auth.role !== "teacher") return;
    const ownerEmail = normalizeEmail(auth.email);
    setClassGroups((current) =>
      current.map((group) =>
        group.id === groupId && normalizeEmail(group.ownerEmail) === ownerEmail
          ? {
              ...group,
              ...changes,
              ownerEmail: group.ownerEmail,
              updatedAt: new Date().toISOString(),
            }
          : group,
      ),
    );
  };

  const deleteClassGroup = (groupId: string) => {
    if (!auth || auth.role !== "teacher") return;
    const ownerEmail = normalizeEmail(auth.email);
    const group = classGroups.find(
      (item) => item.id === groupId && normalizeEmail(item.ownerEmail) === ownerEmail,
    );
    if (!group || !window.confirm(`Delete class "${group.name}"? Sessions already published from it will remain.`)) {
      return;
    }
    setClassGroups((current) =>
      current.filter(
        (group) => !(group.id === groupId && normalizeEmail(group.ownerEmail) === ownerEmail),
      ),
    );
  };

  const resetDemoWorkspaceAfterUse = () => {
    const demoOwner = normalizeEmail(demoTeacherEmail);
    setSessions((current) => current.filter((session) => !isDemoOwnedSession(session)));
    setDrafts((current) => withOwnerDraft(current, demoOwner, null));
    setGenerationLog(({ [demoOwner]: _demoDays, ...current }) => current);
    setClassGroups((current) => current.filter((group) => normalizeEmail(group.ownerEmail) !== normalizeEmail(demoTeacherEmail)));
    setRosterTemplates((current) => current.filter((template) => normalizeEmail(template.ownerEmail) !== normalizeEmail(demoTeacherEmail)));
    setRosterPromptSession(null);
    setDemoLoaded(false);
    // Privacy settings are device-wide: a demo user's changes must not reach real accounts.
    setPrivacySettings(preDemoPrivacyRef.current);
    if (publicDemoOnly) {
      setAccounts(demoAccounts);
      setAuditLog([]);
      setBillingProfile(defaultBillingProfile);
    }
  };

  const ensureDemoSession = () => {
    const demoSession = createDemoSession();
    setSessions((current) =>
      [
        demoSession,
        ...current.filter((session) => session.id !== demoSession.id && !isDemoOwnedSession(session)),
      ],
    );
    setDrafts((current) => withOwnerDraft(current, demoTeacherEmail, null));
    setClassGroups((current) => current.filter((group) => normalizeEmail(group.ownerEmail) !== normalizeEmail(demoTeacherEmail)));
    setRosterTemplates((current) => current.filter((template) => normalizeEmail(template.ownerEmail) !== normalizeEmail(demoTeacherEmail)));
    setDemoLoaded(true);
    return demoSession;
  };

  const publishDraft = (sessionOverride?: Session) => {
    if (!visibleDraft || !auth) return;
    const source = sessionOverride ?? visibleDraft;
    if (unresolvedBlockingImportWarnings(source).length) {
      setDraft(source);
      navigate("review", { session: source.id });
      return;
    }
    const savedSubmissions = sessions.find((session) => session.id === source.id)?.submissions ?? [];
    const published = {
      ...source,
      ownerEmail: auth.email,
      status: "published" as const,
      // Task inputs allow a blank row mid-edit; students should never get an empty bullet.
      followUps: source.followUps.map((followUp) => ({ ...followUp, tasks: followUp.tasks.filter((task) => task.trim()) })),
      submissions: source.students.map((student) => {
        const saved = savedSubmissions.find((submission) => submission.studentId === student.id);
        const drafted = source.submissions?.find((submission) => submission.studentId === student.id);
        // Newer record wins: a check-in on the live copy (stale draft) or a "Mark reviewed" made in Publish preview.
        const newer = saved && submissionActivityAt(saved) > submissionActivityAt(drafted) ? saved : drafted ?? saved;
        return newer ?? { studentId: student.id, sessionId: source.id, status: "todo" as const, note: "" };
      }),
      publishAudit: makePublishAudit(source),
    };
    updateSession(published);
    setDraft(published);
    appendAudit("publish_session", `Published ${published.title}.`);
    triggerCelebration("Published to students", "Student follow-ups are live in this workspace's student portal.");
    if (
      published.students.length > 0 &&
      !teacherRosterTemplates.some((template) => template.sessionType === published.type)
    ) {
      setRosterPromptSession(published);
    }
    navigate("report", { session: published.id });
  };

  const markFollowUpComplete = (sessionId: string, studentId: string, note?: string, attachmentUrl?: string) => {
    if (!auth || auth.role === "individual") return;
    const ownerEmail = normalizeEmail(auth.email);
    const canMark = (session: Session) =>
      session.id === sessionId &&
      (auth.role === "teacher"
        ? sessionOwnerEmail(session) === ownerEmail
        : session.students.some(
            (student) =>
              student.id === studentId &&
              studentMatchesEmail(student, ownerEmail),
          ));
    const mark = (session: Session): Session => {
      const existing = session.submissions?.find((submission) => submission.studentId === studentId);
      // A repeat check-in with nothing new must not reset submittedAt or undo the teacher's review. undefined
      // (dashboard quick-complete) keeps a field; "" (the student emptied it) is a change.
      const nothingNew =
        (note === undefined || note === (existing?.note ?? "")) &&
        (attachmentUrl === undefined || attachmentUrl === (existing?.attachmentUrl ?? ""));
      if (nothingNew && (existing?.status === "submitted" || existing?.status === "reviewed")) return session;
      // The default note only fills an empty submission; it never replaces what the student wrote.
      const nextNote = note || (existing?.note ? note : "Marked complete from the student portal.");
      return {
        ...setStudentSubmission(session, studentId, "submitted", nextNote, attachmentUrl),
        actionItems: session.actionItems.map((item) =>
          item.ownerId === studentId ? { ...item, status: "submitted" } : item,
        ),
      };
    };
    setSessions((current) => current.map((session) => (canMark(session) ? mark(session) : session)));
    // The teacher's lingering draft copy must carry the check-in too, or republishing it reverts the student's work.
    setDrafts((current) =>
      Object.values(current).some(canMark)
        ? Object.fromEntries(Object.entries(current).map(([owner, item]) => [owner, canMark(item) ? mark(item) : item]))
        : current,
    );
  };

  const submitProductFeedback: ProductFeedbackSubmitter = async (session, student, rating, note) => {
    if (!auth || auth.role !== "student") return false;
    const safeRating = Math.max(1, Math.min(5, Math.round(rating)));
    const trimmedNote = note.trim().slice(0, 600);
    const feedbackKey = productFeedbackKey(session.id, student.id);
    const followUp = session.followUps.find((item) => item.studentId === student.id);
    try {
      await sendProductFeedbackToCreator({
        rating: safeRating,
        note: trimmedNote,
        role: "student",
        source: "student_followup_popup",
        transcript: "",
        metadata: {
          sessionType: session.type,
          sessionStatus: session.status,
          followUpStatus: followUp?.status ?? "unknown",
          taskCount: followUp?.tasks.length ?? 0,
          resourceCount: session.resources.length,
          transcriptCharacters: session.transcript.length,
          completedFollowUp: true,
        },
      });
      setAccounts((current) =>
        current.map((account) => {
          if (account.id !== auth.accountId) return account;
          const keys = uniqueText([...(account.submittedProductFeedbackKeys ?? []), feedbackKey]).slice(-500);
          return { ...account, submittedProductFeedbackKeys: keys };
        }),
      );
      return true;
    } catch {
      return false;
    }
  };

  const shouldAutoProvisionCloudAccount = (account: Account) => {
    if (publicDemoOnly || account.demo || isDemoEmail(account.email)) return false;
    const testOverride = Boolean((window as Window & { __CLASSLOOP_TEST_AUTO_CLOUD__?: boolean }).__CLASSLOOP_TEST_AUTO_CLOUD__);
    return getBackendStatus().supabaseConfigured && (testOverride || !import.meta.env.DEV);
  };

  const prepareCloudAccountForLocalLogin = async (
    account: Account,
    password: string,
    source: string,
  ): Promise<{ pending: boolean; pendingEmail?: string }> => {
    if (!shouldAutoProvisionCloudAccount(account)) {
      return {
        pending: Boolean(account.cloudVerificationPending),
        pendingEmail: account.pendingCloudEmail,
      };
    }
    const actor: AuthSession = {
      accountId: account.id,
      role: account.role,
      email: normalizeEmail(account.email),
      name: account.name,
      demo: account.demo,
    };
    const pendingEmailChange =
      Boolean(account.pendingCloudEmail) && normalizeEmail(account.pendingCloudEmail ?? "") !== normalizeEmail(account.email);
    // A stalled connection must not hang local sign-in; an answer after the timeout is dropped.
    const result = await withTimeout(
      ensureCloudAccount(account.email, password, {
        role: account.role,
        name: account.name,
        source,
        // Never sign up a second cloud user for a linked account, or for an address it is moving away from.
        createIfMissing: !account.cloudLinked && !pendingEmailChange,
      }),
      cloudSignInTimeoutMs,
    );
    if (!result) {
      return { pending: Boolean(account.cloudVerificationPending), pendingEmail: account.pendingCloudEmail };
    }
    if (result.code === "email_confirmation_required") {
      const pendingEmail = normalizeEmail(result.email ?? account.email);
      setAccounts((current) =>
        current.map((item) =>
          item.id === account.id
            ? { ...item, cloudVerificationPending: true, pendingCloudEmail: pendingEmail }
            : item,
        ),
      );
      appendAudit("cloud_account_pending", result.message, actor);
      return { pending: true, pendingEmail };
    }
    if (result.ok) {
      setAccounts((current) =>
        current.map((item) =>
          item.id === account.id
            ? {
                ...item,
                cloudLinked: true,
                cloudVerificationPending: pendingEmailChange,
                pendingCloudEmail: pendingEmailChange ? item.pendingCloudEmail : undefined,
              }
            : item,
        ),
      );
      appendAudit("cloud_account_ready", "Cloud account prepared for this local login.", actor);
      return pendingEmailChange ? { pending: true, pendingEmail: account.pendingCloudEmail } : { pending: false };
    }
    if (result.code === "invalid_credentials") {
      // A linked account whose cloud password differs: keep the local login usable instead of marking it unconfirmed.
      if (!staleTabRef.current) setWorkspaceNotice({
        severity: "warning",
        title: "Cloud sync not connected",
        message:
          "The cloud password for this account is different from the one used on this device. Sign in with your cloud password, or reset it, to reconnect cloud sync.",
      });
      appendAudit("cloud_account_pending", result.message, actor);
      return { pending: false };
    }
    // An unreachable cloud (offline, outage) says nothing about this account, so keep its stored state:
    // a verified student must still see their sessions while offline.
    if (result.code !== "not_configured") appendAudit("cloud_account_pending", result.message, actor);
    return {
      pending: Boolean(account.cloudVerificationPending),
      pendingEmail: account.pendingCloudEmail,
    };
  };

  const signInAccount = async (account: Account, password?: string): Promise<AuthResult> => {
    const normalizedEmail = normalizeEmail(account.email);
    await wait(420);
    if (publicDemoOnly && !account.demo) {
      return { ok: false, message: "The web demo uses the sample accounts only. Download the app to create your own account." };
    }

    if (account.demo && !demoSessionRef.current) {
      demoSessionRef.current = true;
      preDemoPrivacyRef.current = privacySettings;
    }
    const demoSession = account.demo ? ensureDemoSession() : undefined;
    const cloudPreparation = password
      ? await prepareCloudAccountForLocalLogin(account, password, "classloop_local_signin")
      : {
          pending: Boolean(account.cloudVerificationPending),
          pendingEmail: account.pendingCloudEmail,
        };

    if (account.role === "teacher") {
      setTheme(account.theme ?? defaultTheme);
      const nextAuth: AuthSession = {
        accountId: account.id,
        role: "teacher",
        email: normalizedEmail,
        name: account.name,
        demo: account.demo,
        multiDevicePending: cloudPreparation.pending,
        pendingCloudEmail: cloudPreparation.pendingEmail,
      };
      setAuth(nextAuth);
      appendAudit("login", "Teacher signed in.", {
        accountId: account.id,
        role: "teacher",
        email: normalizedEmail,
        name: account.name,
        demo: account.demo,
      });
      navigateTeacherHome(route);
      if (account.demo) startWalkthrough();
      return { ok: true };
    }

    if (account.role === "individual") {
      setTheme(account.theme ?? defaultTheme);
      const nextAuth: AuthSession = {
        accountId: account.id,
        role: "individual",
        email: normalizedEmail,
        name: account.name,
        demo: account.demo,
        multiDevicePending: cloudPreparation.pending,
        pendingCloudEmail: cloudPreparation.pendingEmail,
      };
      setAuth(nextAuth);
      appendAudit("login", "Individual signed in.", {
        accountId: account.id,
        role: "individual",
        email: normalizedEmail,
        name: account.name,
        demo: account.demo,
      });
      navigate("personal-dashboard");
      return { ok: true };
    }

    const availableSessions = demoSession ? [demoSession, ...sortedSessions] : sortedSessions;
    const student = findStudentByEmail(studentSessionsFor(availableSessions, normalizedEmail), normalizedEmail);

    if (student) setSelectedStudentId(student.id);
    setTheme(account.theme ?? defaultTheme);
    const nextAuth: AuthSession = {
      accountId: account.id,
      role: "student",
      email: normalizedEmail,
      name: student?.name ?? account.name,
      studentId: student?.id,
      demo: account.demo,
      multiDevicePending: cloudPreparation.pending,
      pendingCloudEmail: cloudPreparation.pendingEmail,
    };
    setAuth(nextAuth);
    appendAudit("login", "Student signed in.", {
      accountId: account.id,
      role: "student",
      email: normalizedEmail,
      name: student?.name ?? account.name,
      studentId: student?.id,
      demo: account.demo,
    });
    navigate("student");
    if (account.demo) startWalkthrough();
    return { ok: true };
  };

  const roleFromCloudSession = (session: NonNullable<CloudAuthResult["session"]>, fallbackRole: AuthRole): AuthRole => {
    const rawRole = (session.user.user_metadata as Record<string, unknown> | undefined)?.role;
    return rawRole === "teacher" || rawRole === "student" || rawRole === "individual" ? rawRole : fallbackRole;
  };

  const nameFromCloudSession = (session: NonNullable<CloudAuthResult["session"]>, fallbackEmail: string) => {
    const metadata = session.user.user_metadata as Record<string, unknown> | undefined;
    const metadataName = typeof metadata?.name === "string" ? metadata.name.trim() : "";
    if (metadataName) return metadataName;
    const displayName = typeof metadata?.display_name === "string" ? metadata.display_name.trim() : "";
    if (displayName) return displayName;
    return fallbackEmail.split("@")[0] || "ClassLoop user";
  };

  const finishLocalAccountCreation = async (
    role: AuthRole,
    name: string,
    email: string,
    password: string,
    options?: { startWalkthrough?: boolean; multiDevicePending?: boolean; pendingCloudEmail?: string },
  ) => {
    const startWalkthroughAfterCreate = options?.startWalkthrough ?? role !== "individual";
    const account: Account = {
      id: makeAccountId(role),
      role,
      email,
      name,
      passwordHash: await hashSecret(password),
      createdAt: new Date().toISOString(),
      theme: defaultTheme,
      cloudVerificationPending: Boolean(options?.multiDevicePending),
      pendingCloudEmail: options?.pendingCloudEmail,
    };
    setAccounts((current) => mergeAccounts([...current, account]));
    localAuthSecretRef.current = {
      accountId: account.id,
      role,
      email,
      password,
    };
    setTheme(defaultTheme);
    setAuth({
      accountId: account.id,
      role,
      email,
      name,
      multiDevicePending: options?.multiDevicePending,
      pendingCloudEmail: options?.pendingCloudEmail,
    });
    if (role === "teacher") navigateTeacherHome(route);
    else navigate(role === "individual" ? "personal-dashboard" : "student");
    if (startWalkthroughAfterCreate) startWalkthrough();
    return { ok: true };
  };

  const signInCloudBackedAccount = async (
    requestedRole: AuthRole,
    email: string,
    password: string,
    session: NonNullable<CloudAuthResult["session"]>,
  ): Promise<AuthResult> => {
    const passwordHash = await hashSecret(password);
    const pendingChangeAccount = accounts.find((item) => normalizeEmail(item.pendingCloudEmail ?? "") === email);
    const existingAccount =
      accounts.find((item) => normalizeEmail(item.email) === email) ??
      // A confirmed cloud email change: adopt the local account only when the password proves it is the same person.
      (pendingChangeAccount && (await verifySecret(password, pendingChangeAccount.passwordHash))
        ? pendingChangeAccount
        : undefined);
    if (existingAccount && normalizeEmail(existingAccount.email) !== email) {
      migrateOwnerEmail(existingAccount.email, email);
    }
    const role = existingAccount?.role ?? roleFromCloudSession(session, requestedRole);
    const name = existingAccount?.name ?? nameFromCloudSession(session, email);
    const account: Account = existingAccount
      ? {
          ...existingAccount,
          email,
          role,
          name,
          passwordHash,
          cloudVerificationPending: false,
          pendingCloudEmail: undefined,
          cloudLinked: true,
        }
      : {
          id: makeAccountId(role),
          role,
          email,
          name,
          passwordHash,
          createdAt: new Date().toISOString(),
          theme: defaultTheme,
          cloudVerificationPending: false,
          pendingCloudEmail: undefined,
          cloudLinked: true,
        };
    setAccounts((current) =>
      mergeAccounts([
        ...current.filter((item) => item.id !== account.id && normalizeEmail(item.email) !== email),
        account,
      ]),
    );
    localAuthSecretRef.current = {
      accountId: account.id,
      role: account.role,
      email,
      password,
    };
    appendAudit("cloud_connect", `Signed in with cloud account for ${email}.`, {
      accountId: account.id,
      role: account.role,
      email,
      name: account.name,
    });
    return signInAccount(account);
  };

  const handleLogin = async (role: AuthRole, email: string, password: string): Promise<AuthResult> => {
    const normalizedEmail = normalizeEmail(email);
    const account = accounts.find((item) => normalizeEmail(item.email) === normalizedEmail);

    if (account && account.role !== role) {
      return {
        ok: false,
        message: `That email belongs to a ClassLoop ${account.role} account. Choose ${account.role} and sign in.`,
        nextMode: "signin",
        role: account.role,
        email: normalizedEmail,
      };
    }

    if (!account) {
      if (getBackendStatus().supabaseConfigured) {
        const cloudResult = await signIntoCloud(normalizedEmail, password);
        if (cloudResult.code === "email_confirmation_required") {
          return {
            ok: false,
            code: "email_confirmation_required",
            message: cloudResult.message,
            nextMode: "signin",
            role,
            email: normalizedEmail,
            redirectUrl: cloudResult.redirectUrl,
          };
        }
        if (cloudResult.ok && cloudResult.session) {
          return signInCloudBackedAccount(role, normalizedEmail, password, cloudResult.session);
        }
        // An outage or typo must not read as "no account here", which pushes people to create a duplicate.
        if (cloudResult.code === "signin_failed" || cloudResult.code === "network_error") {
          return { ok: false, message: "ClassLoop could not reach cloud sync to check this account. Check your connection and try again." };
        }
      }
      return { ok: false, message: incorrectLoginMessage };
    }

    if (!(await verifySecret(password, account.passwordHash))) {
      if (!account.demo && getBackendStatus().supabaseConfigured) {
        const cloudResult = await signIntoCloud(normalizedEmail, password);
        if (cloudResult.code === "email_confirmation_required") {
          return {
            ok: false,
            code: "email_confirmation_required",
            message: cloudResult.message,
            nextMode: "signin",
            role,
            email: normalizedEmail,
            redirectUrl: cloudResult.redirectUrl,
          };
        }
        if (cloudResult.ok && cloudResult.session) {
          return signInCloudBackedAccount(role, normalizedEmail, password, cloudResult.session);
        }
        if (cloudResult.code === "signin_failed" || cloudResult.code === "network_error") {
          return {
            ok: false,
            message: `${incorrectLoginMessage} ClassLoop also could not reach cloud sync to check for a password changed on another device.`,
          };
        }
      }
      return { ok: false, message: incorrectLoginMessage };
    }

    if (!account.demo) {
      if (secretNeedsUpgrade(account.passwordHash)) {
        const upgradedHash = await hashSecret(password);
        setAccounts((current) => current.map((item) => (item.id === account.id ? { ...item, passwordHash: upgradedHash } : item)));
      }
      localAuthSecretRef.current = {
        accountId: account.id,
        role: account.role,
        email: normalizedEmail,
        password,
      };
    }
    return signInAccount(account, password);
  };

  const handleCreateAccount = async (role: AuthRole, name: string, email: string, password: string): Promise<AuthResult> => {
    if (publicDemoOnly) {
      return { ok: false, message: "This demo is sample-only. Open the full ClassLoop app to create your own account." };
    }

    const normalizedEmail = normalizeEmail(email);
    const trimmedName = name.trim();

    if (!isValidAccountEmail(normalizedEmail)) {
      return { ok: false, message: "Enter a valid email address." };
    }
    const existingAccount = accounts.find((account) => normalizeEmail(account.email) === normalizedEmail);
    if (existingAccount) {
      return {
        ok: false,
        message: "That email already has a ClassLoop account. Sign in instead or reset the password.",
        nextMode: "signin",
        role: existingAccount.role,
        email: normalizedEmail,
      };
    }
    if (!trimmedName) return { ok: false, message: "Enter a name for the account." };
    if (password.length < 8) return { ok: false, message: "Use at least 8 characters for the password." };

    await wait(420);
    if (getBackendStatus().supabaseConfigured) {
        const cloudResult = await createCloudAccount(normalizedEmail, password, {
          role,
          name: trimmedName,
          redirectRoute: "dashboard",
        });
        if (cloudResult.code === "email_confirmation_required") {
          return {
            ok: false,
            code: "email_confirmation_required",
            message: cloudResult.message,
            nextMode: "signin",
            role,
            email: normalizedEmail,
            redirectUrl: cloudResult.redirectUrl,
          };
        }
        if (!cloudResult.ok) {
          if (isLocalWorkspaceHost()) {
            return finishLocalAccountCreation(role, trimmedName, normalizedEmail, password, {
              startWalkthrough: false,
              multiDevicePending: true,
            });
          }
          return { ok: false, message: cloudResult.message };
        }
    } else if (!isLocalWorkspaceHost()) {
      return { ok: false, message: hostedLocalAccountMessage };
    }
    return finishLocalAccountCreation(role, trimmedName, normalizedEmail, password, {
      startWalkthrough: false,
    });
  };

  const handleCreateLocalAccount = async (role: AuthRole, name: string, email: string, password: string): Promise<AuthResult> => {
    if (publicDemoOnly) {
      return { ok: false, message: "This demo is sample-only. Open the full ClassLoop app to create your own account." };
    }
    // Hosted pages keep only cloud-confirmed accounts; local-only accounts belong in the downloaded app.
    if (!isLocalWorkspaceHost()) return { ok: false, message: hostedLocalAccountMessage };

    const normalizedEmail = normalizeEmail(email);
    const trimmedName = name.trim();

    if (!isValidAccountEmail(normalizedEmail)) {
      return { ok: false, message: "Enter a valid email address." };
    }
    if (!trimmedName) return { ok: false, message: "Enter a name for the account." };
    if (password.length < 8) return { ok: false, message: "Use at least 8 characters for the password." };

    const existingAccount = accounts.find((account) => normalizeEmail(account.email) === normalizedEmail);
    if (existingAccount) {
      return {
        ok: false,
        message: "That email already has a ClassLoop account. Sign in instead or reset the password.",
        nextMode: "signin",
        role: existingAccount.role,
        email: normalizedEmail,
      };
    }

    appendAudit("cloud_connect", `Continued locally while cloud email confirmation is pending for ${normalizedEmail}.`, {
      role,
      email: normalizedEmail,
      name: trimmedName,
      multiDevicePending: true,
    });
    return finishLocalAccountCreation(role, trimmedName, normalizedEmail, password, {
      startWalkthrough: false,
      multiDevicePending: true,
      pendingCloudEmail: normalizedEmail,
    });
  };

  const handleUpdateAccount = async (settings: AccountSettingsInput) => {
    if (!auth) return { ok: false, message: "Sign in again before changing account settings." };
    const account = accounts.find((item) => item.id === auth.accountId);
    if (!account) return { ok: false, message: "This account could not be found." };

    const nextName = settings.name.trim();
    const nextEmail = normalizeEmail(settings.email);
    if (!nextName) return { ok: false, message: "Enter a name for the account." };
    if (!isValidAccountEmail(nextEmail)) {
      return { ok: false, message: "Enter a valid email address." };
    }
    if (
      accounts.some(
        (item) =>
          item.id !== account.id &&
          normalizeEmail(item.email) === nextEmail,
      )
    ) {
      return { ok: false, message: "Another account already uses that email." };
    }
    if (auth.demo && (nextName !== account.name || nextEmail !== normalizeEmail(account.email) || settings.newPassword)) {
      return { ok: false, message: "Sample account settings reset after the demo. Download the app to save your own profile." };
    }

    const emailChanged = nextEmail !== normalizeEmail(account.email);
    const needsPasswordCheck = emailChanged || Boolean(settings.newPassword);
    let passwordHash = account.passwordHash;
    if (needsPasswordCheck) {
      if (!(await verifySecret(settings.currentPassword, account.passwordHash))) {
        return { ok: false, message: "Current password is incorrect." };
      }
      if (!account.demo && !settings.newPassword && secretNeedsUpgrade(passwordHash)) {
        passwordHash = await hashSecret(settings.currentPassword);
      }
    }
    let cloudPasswordMessage = "";
    let cloudPasswordUpdated = false;
    if (settings.newPassword) {
      if (settings.newPassword.length < 8) {
        return { ok: false, message: "Use at least 8 characters for the new password." };
      }
      const cloudSession = getBackendStatus().supabaseConfigured ? await getCloudSession().catch(() => null) : null;
      const sessionMatches = normalizeEmail(cloudSession?.user.email ?? "") === normalizeEmail(account.email);
      // Cloud first, so a failed cloud update never leaves the cloud and local passwords out of step.
      if (!account.demo && !account.cloudVerificationPending && (account.cloudLinked || sessionMatches)) {
        const signIn = sessionMatches ? null : await signIntoCloud(account.email, settings.currentPassword);
        if (signIn?.code === "invalid_credentials") {
          cloudPasswordMessage = " Your cloud password was different and was not changed.";
        } else if (signIn && !signIn.ok) {
          return { ok: false, message: "ClassLoop could not reach cloud sync, so your password was not changed. Try again." };
        } else {
          const cloudUpdate = await updateCloudPassword(settings.newPassword);
          if (!cloudUpdate.ok) {
            return { ok: false, message: "ClassLoop could not update your cloud password, so nothing was changed. Try again." };
          }
          cloudPasswordMessage = " Your cloud password was updated too.";
          cloudPasswordUpdated = true;
        }
      }
      passwordHash = await hashSecret(settings.newPassword);
    }

    let emailChangeMessage = "";
    let emailChangeError = "";
    let pendingCloudEmail = "";
    let applyEmailLocally = !getBackendStatus().supabaseConfigured;
    if (emailChanged && !account.demo) {
      if (getBackendStatus().supabaseConfigured) {
        // Still confirming its own address (not an email change) and never linked: no confirmed cloud user to move.
        const neverLinked =
          account.cloudVerificationPending &&
          !account.cloudLinked &&
          normalizeEmail(account.pendingCloudEmail ?? account.email) === normalizeEmail(account.email);
        const result = neverLinked
          ? null
          : await requestCloudEmailChange(normalizeEmail(account.email), settings.currentPassword, nextEmail);
        if (result && !result.ok && result.code !== "email_confirmation_required") {
          // The cloud already has the new password, so the local hash must follow it even though the email change failed.
          if (!cloudPasswordUpdated) return { ok: false, message: result.message };
          emailChangeError = result.message;
        } else if (!result || normalizeEmail(result.email ?? "") === normalizeEmail(account.email)) {
          // The old address was never confirmed (a typo at sign-up), so nothing in the cloud owns it: change it here
          // and start the cloud account at the new address (the next sign-in retries if this cannot reach the cloud).
          applyEmailLocally = true;
          pendingCloudEmail = nextEmail;
          const created = await ensureCloudAccount(nextEmail, settings.newPassword || settings.currentPassword, {
            role: account.role,
            name: nextName,
            source: "classloop_email_change",
          }).catch(() => null);
          emailChangeMessage =
            created?.code === "email_confirmation_required"
              ? `Email changed to ${nextEmail}. Confirm it from the email ClassLoop sent there to connect cloud sync.`
              : `Email changed to ${nextEmail} on this device. Sign in with it next time to connect cloud sync.`;
        } else {
          emailChangeMessage = result.message || `Confirmation sent to ${nextEmail}. Confirm it before signing in with that address.`;
          pendingCloudEmail = nextEmail;
        }
      } else {
        emailChangeMessage = "Cloud email confirmation is unavailable in this build, so only this device was updated.";
      }
    }

    const nextAccount = {
      ...account,
      name: nextName,
      email: emailChanged && !applyEmailLocally ? account.email : nextEmail,
      passwordHash,
      cloudVerificationPending: account.cloudVerificationPending || Boolean(pendingCloudEmail),
      pendingCloudEmail: pendingCloudEmail || account.pendingCloudEmail,
    };
    const appliedEmailChanged = normalizeEmail(nextAccount.email) !== normalizeEmail(account.email);
    if (appliedEmailChanged) migrateOwnerEmail(account.email, nextAccount.email);
    setAccounts((current) => current.map((item) => (item.id === account.id ? nextAccount : item)));
    if (localAuthSecretRef.current?.accountId === account.id) {
      localAuthSecretRef.current = {
        accountId: account.id,
        role: account.role,
        email: normalizeEmail(nextAccount.email),
        password: settings.newPassword || localAuthSecretRef.current.password,
      };
    }
    setAuth((current) =>
      current
        ? {
            ...current,
            name: nextName,
            email: normalizeEmail(nextAccount.email),
            multiDevicePending: current.multiDevicePending || Boolean(pendingCloudEmail),
            pendingCloudEmail: pendingCloudEmail || current.pendingCloudEmail,
          }
        : current,
    );
    if (emailChangeError) {
      return { ok: false, message: `${emailChangeError} Your email was not changed, but your new password is saved here and in the cloud.` };
    }
    return {
      ok: true,
      message:
        emailChangeMessage ||
        (settings.newPassword
          ? `Password updated on this device. No email confirmation is needed.${cloudPasswordMessage}`
          : "Settings saved."),
    };
  };

  const handleRequestPasswordReset = async (_role: AuthRole, email: string) => {
    const normalizedEmail = normalizeEmail(email);
    if (!isValidAccountEmail(normalizedEmail)) {
      return { ok: false, message: "Enter a valid email for the account you want to recover." };
    }
    return requestCloudPasswordReset(normalizedEmail);
  };

  const logout = async () => {
    const wasDemo = Boolean(auth?.demo);
    appendAudit("logout", "Signed out.");
    setAuthLoading(true);
    try {
      await signOutCloud();
    } catch {
      // Supabase may be unreachable, but its local session is still cleared by the client.
    } finally {
      if (wasDemo) resetDemoWorkspaceAfterUse();
      demoSessionRef.current = false;
      localAuthSecretRef.current = null;
      setPendingIntegrationImport(null);
      setIntegrationImportForm(emptyIntegrationImportForm);
      setIntegrationImportReceipts([]);
      clearCloudNotice();
      setAuth(null);
      setTheme(defaultTheme);
      navigate("dashboard");
      setAuthLoading(false);
    }
  };

  // Offered with the read-failure notice: without it, an unreadable key could never be saved again in this browser.
  const startFreshForUnreadableData =
    workspaceNotice === localReadFailureNotice && unreadableLocalKeys.size
      ? () => {
          if (
            !window.confirm(
              "Save over the unreadable browser data with what is open now? The unreadable copy cannot be recovered afterwards.",
            )
          ) {
            return;
          }
          unreadableLocalKeys = new Set();
          lastWrittenLocalJson.clear();
          pendingSharedJsonRef.current = "";
          setWorkspaceNotice(null);
          void enqueueLocalStateWrite(currentState()).catch(() => undefined);
        }
      : undefined;

  if (landingMode && !auth && getParam("cloud") !== "recovery") {
    return (
      <LandingPage
        page={landingPage}
        onNavigate={(page) => {
          setLandingPage(page);
          window.location.hash = page === "home" ? "/home" : `/${page}`;
        }}
        onUpgrade={() => {
          setPublicDemoOnly(false);
          setLandingMode(false);
          setRoute("billing");
          navigate("billing");
        }}
        onOpenApp={() => {
          setPublicDemoOnly(true);
          setLandingMode(false);
          navigate("dashboard", { demoOnly: "1" });
        }}
      />
    );
  }

  if (!sharedReady || authLoading) {
    return (
      <AppLoader
        message={authLoading ? "Opening your workspace" : "Loading ClassLoop"}
        steps={authLoading ? authBootSteps() : workspaceBootSteps(bootPhase, workspaceNotice)}
        notice={workspaceNotice}
      />
    );
  }

  if (!auth && getParam("cloud") === "recovery" && !publicDemoOnly) {
    return <CloudPasswordRecoveryPage />;
  }

  if (!auth) {
    return (
      <LoginPage
        onLogin={handleLogin}
        onCreateAccount={handleCreateAccount}
        onCreateLocalAccount={handleCreateLocalAccount}
        onRequestPasswordReset={handleRequestPasswordReset}
        demoOnly={publicDemoOnly}
        workspaceNotice={workspaceNotice}
        onStartFresh={startFreshForUnreadableData}
      />
    );
  }

  return (
    <div className="app-shell">
      <Sidebar
        route={effectiveRoute}
        auth={auth}
        onLogout={logout}
        showDemoCard={Boolean(auth.demo && demoLoaded)}
      />
      <main className="main-area">
        {auth.demo && <DemoAccountBanner />}
        <Topbar
          route={effectiveRoute}
          latestSession={latestPublished}
          auth={auth}
          savedOnDevice={localStorageTarget === "desktop"}
          onUpdateAccount={handleUpdateAccount}
          onStartWalkthrough={startWalkthrough}
        />
        {workspaceNotice && <WorkspaceRecoveryNotice notice={workspaceNotice} onStartFresh={startFreshForUnreadableData} />}
        {auth.multiDevicePending && auth.pendingCloudEmail && (
          <p className="settings-message warning" role="status">
            Check your email inbox for the ClassLoop confirmation link sent to {auth.pendingCloudEmail ?? auth.email}. Click it to connect cloud
            sync; you can keep using this local workspace now.
          </p>
        )}
        {effectiveRoute === "dashboard" && (
          <TeacherDashboard sessions={teacherSessions} draft={visibleDraft} freeLimitReached={freeLimitReached} />
        )}
        {effectiveRoute === "personal-dashboard" && auth.role === "individual" && (
          <PersonalDashboard meetings={individualMeetings} />
        )}
        {effectiveRoute === "new-personal-meeting" && auth.role === "individual" && (
          <NewPersonalMeeting
            onCreate={createPersonalMeeting}
            personalTemplateCopyUrl={templateLinks.personalTemplateCopyUrl}
          />
        )}
        {effectiveRoute === "personal-meetings" && auth.role === "individual" && (
          <PersonalMeetingsPage
            meetings={individualMeetings}
            onUpdateTask={updatePersonalTask}
            onDeleteMeeting={deletePersonalMeeting}
          />
        )}
        {effectiveRoute === "classes" && auth.role === "teacher" && (
          <ClassGroupsPage
            groups={teacherClassGroups}
            rosterTemplates={teacherRosterTemplates}
            sessions={teacherSessions}
            ownerEmail={auth.email}
            onCreateFromTemplate={createClassGroupFromTemplate}
            onCreateTemplateFromGroup={(group) => {
              const now = new Date().toISOString();
              setRosterTemplates((current) => [
                {
                  id: `roster-template-${Date.now().toString(36)}`,
                  ownerEmail: auth.email,
                  name: `${group.name} roster`,
                  sessionType: group.defaultSessionType,
                  students: group.students,
                  createdAt: now,
                  updatedAt: now,
                },
                ...current,
              ]);
              appendAudit("create_roster_template", `Saved ${group.name} as a reusable roster.`);
            }}
            onCreateBlank={(group) => {
              setClassGroups((current) => [group, ...current]);
              appendAudit("create_class_group", `Created class group ${group.name}.`);
            }}
            onUpdate={updateClassGroup}
            onDelete={deleteClassGroup}
          />
        )}
        {effectiveRoute === "rosters" && auth.role === "teacher" && (
          <RosterTemplatesPage
            templates={teacherRosterTemplates}
            classGroups={teacherClassGroups}
            ownerEmail={auth.email}
            onCreate={(template) => {
              setRosterTemplates((current) => [template, ...current]);
              appendAudit("create_roster_template", `Created ${template.name}.`);
            }}
            onUpdate={updateRosterTemplate}
            onDelete={deleteRosterTemplate}
            onCreateClassGroup={createClassGroupFromTemplate}
            onUpdateClassGroup={updateClassGroup}
          />
        )}
        {effectiveRoute === "new-session" && (
          <ImportSession
            ownerEmail={auth.email}
            setDraft={setDraft}
            confirmReplaceDraft={confirmReplaceDraft}
            onDraftCreated={(session) => {
              setGenerationLog((current) => withGenerationRecorded(current, auth.email));
              setPendingIntegrationImport(null);
              setIntegrationImportForm(emptyIntegrationImportForm);
              setIntegrationImportReceipts([]);
              triggerCelebration("New session draft created", `${session.title} is ready for teacher review.`);
            }}
            onUseDemo={() => setDemoLoaded(true)}
            recordingConsentRequired={privacySettings.recordingConsentRequired}
            rosterTemplates={teacherRosterTemplates}
            classGroups={teacherClassGroups}
            canCreateSession={!freeLimitReached}
            canUseLiveCapture={hasPaidAccess}
            dailySessionsUsed={freeSessionsToday}
            planName={billingProfile.tier === "free" ? "Free" : "Pro"}
            classTemplateCopyUrl={templateLinks.classTemplateCopyUrl}
            initialFormState={integrationImportForm}
            onFormStateChange={setIntegrationImportForm}
            pendingIntegrationImport={pendingIntegrationImport}
            onClearPendingIntegrationImport={() => setPendingIntegrationImport(null)}
            integrationImportReceipts={integrationImportReceipts}
            onIntegrationImportApplied={(receipt) =>
              setIntegrationImportReceipts((current) =>
                current.some((candidate) => candidate.id === receipt.id)
                  ? current
                  : [...current, receipt]
              )
            }
          />
        )}
        {effectiveRoute === "processing" && <Processing draft={visibleDraft} />}
        {effectiveRoute === "review" && (
          <ReviewDraft
            draft={visibleDraft}
            setDraft={setDraft}
            ownerEmail={auth.email}
            studentAccountEmails={accounts
              .filter((account) => account.role === "student")
              .map((account) => normalizeEmail(account.email))}
          />
        )}
        {effectiveRoute === "publish-preview" && (
          <PublishPreview
            draft={visibleDraft}
            ownerEmail={auth.email}
            selectedStudentId={selectedStudentId}
            setSelectedStudentId={setSelectedStudentId}
            setDraft={setDraft}
            updateSession={updateSessionById}
            publishDraft={publishDraft}
          />
        )}
        {effectiveRoute === "report" && (
          <SessionReport
            sessions={teacherSessions}
            fallback={latestPublished}
            editSession={(session) => {
              // The slot already holds this session's unpublished edits, so reopen them instead of a fresh copy.
              if (visibleDraft?.status === "draft" && visibleDraft.id === session.id) {
                navigate("review");
                return;
              }
              if (!confirmReplaceDraft(session.id)) return;
              setDraft({ ...session, ownerEmail: auth.email, status: "draft" });
              navigate("review");
            }}
            deleteSession={deleteTeacherSession}
          />
        )}
        {effectiveRoute === "student" && (
          <StudentDashboard
            sessions={studentPortalSessions}
            selectedStudentId={auth.role === "student" ? auth.studentId ?? selectedStudentId : selectedStudentId}
            setSelectedStudentId={setSelectedStudentId}
            markFollowUpComplete={markFollowUpComplete}
            auth={auth}
            updateSession={auth.role === "teacher" ? updateSessionById : undefined}
            submitProductFeedback={auth.role === "student" ? submitProductFeedback : undefined}
            submittedProductFeedbackKeys={activeAccount?.submittedProductFeedbackKeys ?? []}
          />
        )}
        {effectiveRoute === "student-session" && (
          <StudentSessionDetail
            sessions={studentPortalSessions}
            selectedStudentId={auth.role === "student" ? auth.studentId ?? selectedStudentId : selectedStudentId}
            markFollowUpComplete={markFollowUpComplete}
            auth={auth}
            updateSession={auth.role === "teacher" ? updateSessionById : undefined}
            submitProductFeedback={auth.role === "student" ? submitProductFeedback : undefined}
            submittedProductFeedbackKeys={activeAccount?.submittedProductFeedbackKeys ?? []}
          />
        )}
        {effectiveRoute === "analytics" && <TeacherAnalytics sessions={teacherSessions} />}
        {internalIntegrationUiEnabled && effectiveRoute === "integrations" && auth.role === "teacher" && (
          <IntegrationsPage
            auth={auth}
            onPreparedImport={(prepared) => {
              setPendingIntegrationImport(prepared);
              navigate("new-session");
            }}
            onManualImport={() => navigate("new-session")}
          />
        )}
        {(effectiveRoute === "billing" || effectiveRoute === "checkout") && auth.role === "teacher" && (
          <SyncBillingPage
            auth={auth}
            billingProfile={billingProfile}
            setBillingProfile={setBillingProfile}
            currentState={currentOwnerView}
            applyCloudState={applyCloudState}
            appendAudit={appendAudit}
            localAuthSecret={localAuthSecretRef.current}
          />
        )}
        {effectiveRoute === "tutorial" && <TutorialPage auth={auth} />}
        {effectiveRoute === "appearance" && <DesignSystemPage theme={activeTheme} setTheme={handleThemeChange} />}
        {effectiveRoute === "privacy" && auth.role === "teacher" && (
          <PrivacyControlsPage
            auth={auth}
            sessions={teacherSessions}
            draft={visibleDraft}
            classGroups={teacherClassGroups}
            rosterTemplates={teacherRosterTemplates}
            account={activeAccount}
            privacySettings={privacySettings}
            setPrivacySettings={setPrivacySettings}
            auditLog={activeAuditLog}
            appendAudit={appendAudit}
            purgeExpiredSessions={async () => {
              const result = partitionSessionsAndDraftByRetention(
                teacherSessions,
                visibleDraft,
                privacySettings.retentionDays,
              );
              const expiredIds = new Set(result.expired.map((session) => session.id));
              const ownerEmail = normalizeEmail(auth.email);
              // The cloud copy can hold expired sessions this device never downloaded, so apply the window there too.
              const withoutExpiredCloudSessions = (remote: Partial<CloudWorkspaceState>) => {
                const remoteExpired = partitionSessionsAndDraftByRetention(
                  remote.sessions ?? [],
                  remote.draft ?? null,
                  privacySettings.retentionDays,
                ).expired;
                return withoutCloudSessions(new Set([...expiredIds, ...remoteExpired.map((session) => session.id)]))(remote);
              };
              if (!result.expired.length) {
                void syncOwnerStateToCloud(ownerEmail, "Retention applied on this device", withoutExpiredCloudSessions);
                return { deleted: 0, cloud: "skipped" as const };
              }
              const nextSessions = sessions.filter(
                (session) =>
                  !(
                    sessionOwnerEmail(session) === ownerEmail &&
                    expiredIds.has(session.id)
                  ),
              );
              const nextDrafts = draft && expiredIds.has(draft.id) ? withOwnerDraft(drafts, ownerEmail, null) : drafts;
              const nextState = {
                ...currentState(),
                sessions: nextSessions,
                drafts: nextDrafts,
              };
              await enqueueLocalStateWrite(nextState);
              setSessions(nextSessions);
              setDrafts(nextDrafts);
              const cloud = await syncOwnerStateToCloud(ownerEmail, "Retention applied on this device", withoutExpiredCloudSessions);
              return { deleted: result.expired.length, cloud };
            }}
            clearClassData={async () => {
              const ownerEmail = normalizeEmail(auth.email);
              const nextSessions = sessions.filter(
                (session) => sessionOwnerEmail(session) !== ownerEmail,
              );
              const nextDrafts = withOwnerDraft(drafts, ownerEmail, null);
              const nextClassGroups = classGroups.filter(
                (group) => normalizeEmail(group.ownerEmail) !== ownerEmail,
              );
              const nextRosterTemplates = rosterTemplates.filter(
                (template) => normalizeEmail(template.ownerEmail) !== ownerEmail,
              );
              const nextAuditLog = auditLog.filter(
                (entry) => normalizeEmail(entry.actorEmail) !== ownerEmail,
              );
              const nextState = {
                ...currentState(),
                sessions: nextSessions,
                drafts: nextDrafts,
                classGroups: nextClassGroups,
                rosterTemplates: nextRosterTemplates,
                auditLog: nextAuditLog,
              };
              await enqueueLocalStateWrite(nextState);
              setSessions(nextSessions);
              setDrafts(nextDrafts);
              setClassGroups(nextClassGroups);
              setRosterTemplates(nextRosterTemplates);
              setAuditLog(nextAuditLog);
              return syncOwnerStateToCloud(ownerEmail, "Class data deleted on this device", (remote) =>
                remote.sessions?.length || remote.draft || remote.classGroups?.length || remote.rosterTemplates?.length || remote.auditLog?.length
                  ? { ...remote, sessions: [], draft: null, classGroups: [], rosterTemplates: [], auditLog: [] }
                  : null,
              );
            }}
          />
        )}
      </main>
      {rosterPromptSession && auth.role === "teacher" && (
        <SaveRosterTemplatePrompt
          session={rosterPromptSession}
          onSave={(name) => {
            saveRosterTemplateFromSession(rosterPromptSession, name);
            setRosterPromptSession(null);
          }}
          onSkip={() => setRosterPromptSession(null)}
        />
      )}
      {walkthroughOpen && (
        <GuidedWalkthroughOverlay
          auth={auth}
          stepIndex={walkthroughStepIndex}
          setStepIndex={setWalkthroughStepIndex}
          onClose={() => {
            setWalkthroughOpen(false);
            navigate(auth.role === "teacher" ? "dashboard" : "student");
          }}
        />
      )}
      {celebrationMoment && (
        <CelebrationMomentToast
          moment={celebrationMoment}
          onDone={() => setCelebrationMoment(null)}
        />
      )}
    </div>
  );
}

function CloudPasswordRecoveryPage() {
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [sessionReady, setSessionReady] = useState<boolean | null>(null);
  const [message, setMessage] = useState("");
  const [completed, setCompleted] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    const checkRecoverySession = () => {
      setSessionReady(null);
      getCloudPasswordRecoverySession()
        .then((session) => {
          if (active) setSessionReady(Boolean(session));
        })
        .catch(() => {
          if (active) setSessionReady(false);
        });
    };
    checkRecoverySession();
    window.addEventListener("hashchange", checkRecoverySession);
    return () => {
      active = false;
      window.removeEventListener("hashchange", checkRecoverySession);
    };
  }, []);

  const submitRecovery = async (event: FormEvent) => {
    event.preventDefault();
    setMessage("");
    if (password !== confirmPassword) {
      setMessage("Passwords do not match.");
      return;
    }
    setSubmitting(true);
    try {
      const result = await updateCloudPassword(password);
      setMessage(result.message);
      setCompleted(result.ok);
    } finally {
      setSubmitting(false);
    }
  };

  const returnToSignIn = async () => {
    await signOutCloud().catch(() => undefined);
    window.history.replaceState({}, "", window.location.pathname);
    navigate("dashboard");
  };

  return (
    <main className="login-page">
      <section className="login-panel">
        <div className="login-brand">
          <span className="brand-mark">
            <BrainCircuit size={26} />
          </span>
          <div>
            <strong>ClassLoop</strong>
            <small>Secure account recovery</small>
          </div>
        </div>
        <div className="login-copy">
          <span className="eyebrow">Cloud password recovery</span>
          <h1>
            {completed
              ? "Password updated."
              : sessionReady === false
                ? "Recovery link unavailable."
                : "Choose a new password."}
          </h1>
          <p>
            {completed
              ? "Your Supabase cloud password is ready. Return to sign in and use the new password."
              : "This page only works from the secure recovery link sent to your email."}
          </p>
        </div>
        {sessionReady === null ? (
          <p className="settings-message" role="status">Checking the recovery link...</p>
        ) : !sessionReady ? (
          <div className="settings-stack">
            <p className="settings-message">
              This recovery link is invalid or expired. Return to sign in and request a fresh reset email.
            </p>
            <button className="primary-button full" type="button" onClick={() => void returnToSignIn()}>
              Return to sign in
            </button>
          </div>
        ) : completed ? (
          <button className="primary-button full" type="button" onClick={() => void returnToSignIn()}>
            Return to sign in
          </button>
        ) : (
          <form className="login-form" onSubmit={submitRecovery}>
            <label className="field compact">
              <span>New password</span>
              <div className="input-with-icon password-control">
                <KeyRound size={17} />
                <input
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((current) => !current)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </label>
            <label className="field compact">
              <span>Confirm new password</span>
              <div className="input-with-icon">
                <KeyRound size={17} />
                <input
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                />
              </div>
            </label>
            <button className="primary-button full" type="submit" disabled={submitting}>
              {submitting ? "Updating..." : "Update password"}
            </button>
          </form>
        )}
        {message && (
          <p className={completed ? "settings-message success" : "settings-message"} role="status">
            {message}
          </p>
        )}
      </section>
      <section className="login-side">
        <div className="security-card">
          <span>
            <ShieldCheck size={22} />
          </span>
          <strong>Email-verified recovery</strong>
          <p>ClassLoop never displays or accepts a local reset code. Password changes require the Supabase recovery session from your inbox.</p>
        </div>
      </section>
    </main>
  );
}

function CelebrationMomentToast({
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

function LandingPage({
  page,
  onNavigate,
  onUpgrade,
  onOpenApp,
}: {
  page: LandingPageKey;
  onNavigate: (page: LandingPageKey) => void;
  onUpgrade: () => void;
  onOpenApp: () => void;
}) {
  // One status at a time, shown in the band whose button produced it, so it sits next to that button.
  const [landingStatus, setLandingStatus] = useState<{ text: string; band: "mobile" | "download" } | null>(null);
  const setDownloadMessage = (text: string) => setLandingStatus({ text, band: "download" });
  const setMobileMessage = (text: string, band: "mobile" | "download" = "mobile") => setLandingStatus({ text, band });
  const landingStatusFor = (band: "mobile" | "download") =>
    landingStatus?.band === band && (
      <p className="landing-message" role="status" aria-live="polite">
        {landingStatus.text}
      </p>
    );
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandaloneMobile, setIsStandaloneMobile] = useState(false);
  const [showDesktopInstallerChoices, setShowDesktopInstallerChoices] = useState(false);
  const [detectedInstallerId] = useState<DesktopInstallerId | null>(() => detectDesktopInstallerFromBrowser());
  const [releaseDownloads, setReleaseDownloads] = useState<ReleaseDownloadManifest>({});
  const [releaseManifestStatus, setReleaseManifestStatus] = useState<ReleaseManifestStatus>("loading");
  const routeFrameRef = useRef<HTMLDivElement>(null);
  const lastLandingPageRef = useRef(page);
  useEffect(() => {
    // Announce public page changes: new document title, and focus moves to the new page content (not on first load).
    const previousTitle = document.title;
    document.title = page === "home" ? "ClassLoop" : `${page === "eula" ? "EULA" : page[0].toUpperCase() + page.slice(1)} - ClassLoop`;
    if (lastLandingPageRef.current !== page) {
      lastLandingPageRef.current = page;
      routeFrameRef.current?.focus({ preventScroll: true });
    }
    return () => {
      document.title = previousTitle;
    };
  }, [page]);
  const cleanUrl = (value: string | undefined) => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
  };
  const cleanExternalReleaseUrl = (value: string | undefined) => {
    const url = cleanUrl(value);
    return releaseUrlIsBlocked(url) ? undefined : url;
  };

  const supportEmail = cleanUrl(import.meta.env.VITE_CLASSLOOP_SUPPORT_EMAIL as string | undefined) || "rushilcpm02@gmail.com";
  const checksumUrl = cleanExternalReleaseUrl(releaseDownloads.checksumsUrl);

  type DesktopDownloadOption = {
    id: DesktopInstallerId;
    label: string;
    helper: string;
    badge?: string;
    url?: string;
    kind?: "installer" | "source";
  };

  const macArm64Url = cleanExternalReleaseUrl(releaseDownloads.macos?.arm64Url);
  const macUrl = cleanExternalReleaseUrl(releaseDownloads.macos?.url);
  const macArm64ZipUrl = cleanExternalReleaseUrl(releaseDownloads.macos?.arm64ZipUrl);
  const macZipUrl = cleanExternalReleaseUrl(releaseDownloads.macos?.zipUrl);
  const macSwiftSourceUrl = cleanExternalReleaseUrl(releaseDownloads.macos?.sourceUrl);
  const macOptions: DesktopDownloadOption[] = [];
  if (macArm64Url) {
    macOptions.push({
      id: "macos",
      label: "macOS Swift app (Apple silicon DMG)",
      helper: "Native Swift macOS app for M-series Macs",
      badge: "Recommended default",
      url: macArm64Url,
    });
  }
  if (macArm64ZipUrl) {
    macOptions.push({
      id: "macos",
      label: "macOS Swift app (Apple silicon ZIP)",
      helper: "Native Swift macOS app archive",
      url: macArm64ZipUrl,
    });
  }
  if (!macArm64ZipUrl && macZipUrl) {
    macOptions.push({
      id: "macos",
      label: "macOS ZIP",
      helper: "Apple silicon archive when available",
      url: macZipUrl,
    });
  }
  if (!macOptions.length) {
    macOptions.push({
      id: "macos",
      label: "macOS",
      helper: "Apple silicon Macs",
      url: macUrl,
    });
  }
  if (macSwiftSourceUrl) {
    macOptions.push({
      id: "macos",
      label: "macOS Swift source",
      helper: "Native Swift macOS source; build locally with npm run package:mac.",
      badge: "Preview source",
      url: macSwiftSourceUrl,
      kind: "source",
    });
  }

  const windowsX64Url = cleanExternalReleaseUrl(releaseDownloads.windows?.x64Url);
  const windowsArm64Url = cleanExternalReleaseUrl(releaseDownloads.windows?.arm64Url);
  const windowsUrl = cleanExternalReleaseUrl(releaseDownloads.windows?.url);
  const windowsX64ZipUrl = cleanExternalReleaseUrl(releaseDownloads.windows?.x64ZipUrl);
  const windowsArm64ZipUrl = cleanExternalReleaseUrl(releaseDownloads.windows?.arm64ZipUrl);
  const windowsZipUrl = cleanExternalReleaseUrl(releaseDownloads.windows?.zipUrl);
  const windowsOptions: DesktopDownloadOption[] = [];
  if (windowsX64Url) {
    windowsOptions.push({
      id: "windows",
      label: "Windows (x64 EXE)",
      helper: "Windows 10+ installer",
      url: windowsX64Url,
    });
  }
  if (windowsArm64Url) {
    windowsOptions.push({
      id: "windows",
      label: "Windows (arm64)",
      helper: "Windows on ARM installer",
      url: windowsArm64Url,
    });
  }
  if (windowsX64ZipUrl) {
    windowsOptions.push({
      id: "windows",
      label: "Windows (x64 ZIP)",
      helper: "Windows 10+ archive",
      url: windowsX64ZipUrl,
    });
  }
  if (windowsArm64ZipUrl) {
    windowsOptions.push({
      id: "windows",
      label: "Windows (arm64 ZIP)",
      helper: "Windows on ARM archive",
      url: windowsArm64ZipUrl,
    });
  }
  if (!windowsX64ZipUrl && !windowsArm64ZipUrl && windowsZipUrl) {
    windowsOptions.push({
      id: "windows",
      label: "Windows ZIP",
      helper: "Portable archive when available",
      url: windowsZipUrl,
    });
  }
  if (!windowsOptions.length) {
    windowsOptions.push({
      id: "windows",
      label: "Windows",
      helper: "Windows 10 or newer",
      url: windowsUrl,
    });
  }

  const linuxX64Url = cleanExternalReleaseUrl(releaseDownloads.linux?.x64Url);
  const linuxArm64Url = cleanExternalReleaseUrl(releaseDownloads.linux?.arm64Url);
  const linuxUrl = cleanExternalReleaseUrl(releaseDownloads.linux?.url);
  const linuxOptions: DesktopDownloadOption[] = [];
  if (linuxX64Url) {
    linuxOptions.push({
      id: "linux",
      label: "Linux (x64 AppImage)",
      helper: "AppImage for amd64/x86_64",
      url: linuxX64Url,
    });
  }
  if (linuxArm64Url) {
    linuxOptions.push({
      id: "linux",
      label: "Linux (arm64 AppImage)",
      helper: "AppImage for arm64",
      url: linuxArm64Url,
    });
  }
  if (!linuxOptions.length) {
    linuxOptions.push({
      id: "linux",
      label: "Linux",
      helper: "AppImage or Debian package",
      url: linuxUrl,
    });
  }

  const downloadOptions: DesktopDownloadOption[] = [...macOptions, ...windowsOptions, ...linuxOptions];
  const availableDownloads = downloadOptions.filter((option) => option.url);
  const detectedDownload = downloadOptions.find((option) => option.id === detectedInstallerId) ?? null;
  const fallbackDownload = detectedDownload ?? downloadOptions[0];
  const downloadButtonLabel = (option: (typeof downloadOptions)[number]) =>
    option.url
      ? option.kind === "source"
        ? `Open ${option.label}`
        : `Download ${option.label}`
      : `${option.label} packaging pending`;
  const releaseManifestMessage: string | null =
    releaseManifestStatus === "unavailable"
      ? "Desktop installer manifest is unavailable, so installers stay Packaging pending until the tiny download manifest can be fetched."
      : releaseManifestStatus === "invalid"
        ? "Desktop installer manifest could not be read, so installers stay Packaging pending instead of showing uncertain links."
        : releaseManifestStatus === "blocked"
          ? "Installer links that are not external https downloads (such as Vercel Blob or files on this site) are ignored, so those installers stay Packaging pending."
          : null;
  const detectedInstallerCopy = detectedDownload
    ? detectedDownload.id === "macos" && macArm64Url
      ? "ClassLoop detected macOS. The Swift Apple silicon DMG is the default Mac app for M-series Macs."
      : `ClassLoop detected ${detectedDownload.label} from browser hints. Use the detected installer or reveal the full desktop list.`
    : "This device looks best for the web/PWA path. You can still open desktop installers when downloading ClassLoop for another computer.";
  const publicNav: Array<{ page: LandingPageKey; label: string }> = [
    { page: "home", label: "Home" },
    { page: "features", label: "Features" },
    { page: "screenshots", label: "Screenshots" },
    { page: "docs", label: "Docs" },
    { page: "privacy", label: "Privacy" },
    { page: "support", label: "Support" },
    { page: "download", label: "Download" },
  ];

  const goToPage = (nextPage: LandingPageKey) => {
    onNavigate(nextPage);
    window.setTimeout(() => window.scrollTo({ top: 0, behavior: "smooth" }), 0);
  };

  const handleDownload = (option = fallbackDownload) => {
    if (option.url) {
      window.location.href = option.url;
      return;
    }
    setDownloadMessage(
      `${option.label} packaging pending: the desktop installer has not been uploaded yet. You can try the hosted web demo now.`,
    );
  };

  const handleMobileInstall = async (band: "mobile" | "download" = "mobile") => {
    if (installPrompt) {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      setInstallPrompt(null);
      setMobileMessage(
        choice.outcome === "accepted"
          ? "ClassLoop is ready to open from your phone home screen."
          : "You can still add ClassLoop from your browser share menu or install menu.",
        band,
      );
      return;
    }
    setMobileMessage(
      isStandaloneMobile
        ? "ClassLoop is already running like an app on this device."
        : "On iPhone, tap Share then Add to Home Screen. On Android, open the browser menu and choose Install app.",
      band,
    );
  };

  useEffect(() => {
    let cancelled = false;
    setReleaseManifestStatus("loading");
    fetch("/classloop-downloads.json", { cache: "no-cache" })
      .then(async (response) => {
        if (!response.ok) {
          if (!cancelled) setReleaseManifestStatus("unavailable");
          return {};
        }
        try {
          const manifest = normalizeReleaseDownloadManifest(await response.json());
          if (!cancelled) setReleaseManifestStatus(releaseManifestHasBlockedUrls(manifest) ? "blocked" : "ready");
          return manifest;
        } catch {
          if (!cancelled) setReleaseManifestStatus("invalid");
          return {};
        }
      })
      .then((manifest) => {
        if (!cancelled) setReleaseDownloads(manifest);
      })
      .catch(() => {
        if (!cancelled) {
          setReleaseDownloads({});
          setReleaseManifestStatus("unavailable");
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const displayModeQuery = window.matchMedia("(display-mode: standalone)");
    const updateDisplayMode = () => {
      setIsStandaloneMobile(
        displayModeQuery.matches ||
          (window.navigator as Navigator & { standalone?: boolean }).standalone === true,
      );
    };
    const beforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as BeforeInstallPromptEvent);
      setMobileMessage("ClassLoop can be added to this device for faster access.");
    };
    const installed = () => {
      setInstallPrompt(null);
      setMobileMessage("ClassLoop was added to this device.");
      updateDisplayMode();
    };
    updateDisplayMode();
    window.addEventListener("beforeinstallprompt", beforeInstallPrompt);
    window.addEventListener("appinstalled", installed);
    displayModeQuery.addEventListener("change", updateDisplayMode);
    return () => {
      window.removeEventListener("beforeinstallprompt", beforeInstallPrompt);
      window.removeEventListener("appinstalled", installed);
      displayModeQuery.removeEventListener("change", updateDisplayMode);
    };
  }, []);

  const showPublicNav = page !== "home";

  return (
    <main className={`landing-page landing-page-${page}`}>
      {showPublicNav && (
        <nav className="landing-nav" aria-label="ClassLoop public navigation">
          <div className="landing-brand-block">
            <button className="landing-brand" type="button" onClick={() => goToPage("download")}>
              <span className="brand-mark">
                <BrainCircuit size={24} />
              </span>
              <span>ClassLoop</span>
            </button>
            {classLoopBuildMarker() && (
              <span className="landing-build-marker">
                {classLoopBuildMarker()}
              </span>
            )}
          </div>
          <div className="landing-links">
            {publicNav.slice(1).map((item) => (
              <button
                key={item.page}
                className={`landing-nav-link${page === item.page ? " active" : ""}`}
                type="button"
                onClick={() => goToPage(item.page)}
                aria-current={page === item.page ? "page" : undefined}
              >
                {item.label}
              </button>
            ))}
            <button className="landing-link-button" type="button" onClick={onOpenApp}>
              Open demo
            </button>
          </div>
        </nav>
      )}

      <div className="landing-route-frame" ref={routeFrameRef} tabIndex={-1}>
        {page === "home" && (
          <section className="landing-hero landing-home-upgrade" aria-labelledby="landing-home-title">
            <h1 id="landing-home-title">ClassLoop</h1>
            <button className="landing-primary landing-upgrade-button" type="button" onClick={onUpgrade}>
              <ShieldCheck size={20} />
              Upgrade to Pro
            </button>
          </section>
        )}

        {page === "features" && (
          <>
            <header className="landing-page-header">
              <h1>Features for follow-through.</h1>
              <p>
                ClassLoop can organize many learning and meeting records, while the classroom path stays teacher-first:
                gather the messy record, clean it up, publish specific follow-through, and see what needs attention next.
              </p>
            </header>
            <section className="landing-feature-matrix" aria-label="ClassLoop feature matrix">
              {([
                ["Transcript intelligence", "Speaker cleanup, roster matching, unmatched participants, participation confidence, and teacher review states.", MessageSquare],
                ["Reusable rosters", "Saved class groups and roster templates reduce repeated setup across sessions.", Users],
                ["Draft review", "Editable recaps, essential questions, student-specific tasks, resources, and publish audit details.", ClipboardCheck],
                ["Student portal", "Personalized recap, assignments, resources, due dates, and completion check-ins.", GraduationCap],
                ["Analytics", "Quiet students, overdue work, attendance status, and class-level follow-through trends.", LineChart],
                ["Controlled sharing", "Teachers review class-wide recaps, resources, and tasks before copying or exporting them; personalized follow-ups stay inside ClassLoop.", Send],
              ] as Array<[string, string, typeof MessageSquare]>).map(([title, body, Icon]) => (
                <article key={title}>
                  <Icon size={24} />
                  <h2>{title}</h2>
                  <p>{body}</p>
                </article>
              ))}
            </section>
            <section className="landing-workflow-list" aria-label="ClassLoop workflow">
              {[
                ["Import", "Paste transcript, roster, notes, and links."],
                ["Normalize", "ClassLoop extracts speakers, resources, tasks, and likely student matches."],
                ["Review", "Teacher edits before anything reaches students."],
                ["Publish", "Student dashboards update with only the relevant follow-up."],
              ].map(([title, body], index) => (
                <article key={title}>
                  <strong>{index + 1}</strong>
                  <div>
                    <h2>{title}</h2>
                    <p>{body}</p>
                  </div>
                </article>
              ))}
            </section>
          </>
        )}

        {page === "screenshots" && (
          <>
            <header className="landing-page-header compact">
              <h1>Screenshots: how ClassLoop works.</h1>
              <p>
                Three focused views show the core product story: teachers import class records, students receive
                clear next steps, and teachers use private analytics to decide who needs support.
              </p>
            </header>
            <section className="landing-screenshot-gallery" aria-label="ClassLoop screenshots">
              {[
                {
                  title: "Teacher import and review",
                  meta: "Teacher workflow",
                  body: "ClassLoop turns a transcript, roster, notes, and links into a reviewable draft. The teacher edits the recap, confirms tasks, and publishes only when it is ready.",
                  src: "/screenshots/classloop-import-review.svg",
                  alt: "ClassLoop teacher import and review screen with transcript inputs, roster matching, and follow-up cards",
                },
                {
                  title: "Student follow-up dashboard",
                  meta: "Student workspace",
                  body: "Students see the recap, tasks, resources, due dates, and completion check-ins that apply to them—without the full teacher workspace.",
                  src: "/screenshots/classloop-student-dashboard.svg",
                  alt: "ClassLoop student dashboard with recap, assigned next steps, resources, and check-in progress",
                },
                {
                  title: "Private teacher analytics",
                  meta: "Support signals",
                  body: "Teachers can review participation, quiet students, overdue work, and resource engagement as support signals, not public rankings.",
                  src: "/screenshots/classloop-analytics.svg",
                  alt: "ClassLoop teacher analytics screen showing participation, quiet students, overdue tasks, and resource signals",
                },
              ].map((shot) => (
                <article key={shot.title} className="landing-screenshot-card">
                  <img src={shot.src} alt={shot.alt} />
                  <div>
                    <span className="landing-card-kicker">{shot.meta}</span>
                    <h2>{shot.title}</h2>
                    <p>{shot.body}</p>
                  </div>
                </article>
              ))}
            </section>
            <section className="landing-workflow-strip" aria-label="ClassLoop workflow summary">
              {[
                ["Import", "Paste or upload transcript, roster, notes, and resources."],
                ["Review", "Approve speaker matching, recap, action items, and resources."],
                ["Publish", "Send student-specific follow-ups and completion check-ins."],
                ["Support", "Use private analytics to decide who needs attention next."],
              ].map(([title, body], index) => (
                <article key={title}>
                  <strong>{index + 1}</strong>
                  <h2>{title}</h2>
                  <p>{body}</p>
                </article>
              ))}
            </section>
          </>
        )}

        {page === "docs" && (
          <>
            <header className="landing-page-header">
              <h1>ClassLoop docs.</h1>
              <p>
                Practical setup notes for teachers and pilots. Start with reliable classroom inputs,
                then use cloud sync and Pro features when they are available for your account.
              </p>
            </header>
            <section className="landing-docs-layout" aria-label="ClassLoop documentation">
              <aside className="landing-docs-index" aria-label="Documentation index">
                {[
                  "Quick start",
                  "Import formats",
                  "Publishing",
                  "Business model",
                  "Launch gates",
                  "Mobile access",
                  "Free install",
                  "Release setup",
                ].map((item) => (
                  <span key={item}>{item}</span>
                ))}
              </aside>
              <div className="landing-doc-stack">
                <article className="landing-doc-section">
                  <h2>Quick start</h2>
                  <p>Open the sample demo to explore with safe data, or create your own ClassLoop account in the app. The desktop app keeps an encrypted local copy on this device.</p>
                  <code>Sample demo - review draft - publish approved follow-ups</code>
                </article>
                <article className="landing-doc-section">
                  <h2>Import formats</h2>
                  <p>ClassLoop accepts Zoom-style transcript lines, pasted rosters, CSV rows, compressed numbered rosters, notes, and resource URLs.</p>
                  <code>Student (Aaliyah Carter): Wait do we write it in a doc?</code>
                </article>
                <article className="landing-doc-section">
                  <h2>Publishing model</h2>
                  <p>
                    Teachers review generated drafts first. The student portal shows only the recap, tasks, resources, due dates, and
                    status intended for that student. Local accounts on one shared device share one encrypted store, so give students
                    their own device or cloud account when they must not reach teacher data.
                  </p>
                </article>
                <article className="landing-doc-section">
                  <h2>Business model</h2>
                  <p>
                    ClassLoop follows a predictable teacher subscription path: Free proves the classroom workflow, Pro
                    unlocks weekly-use depth, and school/team pilots come later with admin and privacy controls.
                  </p>
                  <ul className="landing-doc-list">
                    <li><strong>Free:</strong> one generated session per day, transcript import, roster tools, student preview, and local encrypted storage.</li>
                    <li><strong>Teacher Pro:</strong> $3.99/month for unlimited sessions, online meeting capture, multi-device cloud sync, analytics, delivery proof, and exports.</li>
                    <li><strong>School/team later:</strong> per-teacher seats with SSO, retention controls, audit/export, admin policy, and reviewed student-data agreements.</li>
                  </ul>
                  <p>No per-minute transcript pricing. Long classes and messy transcripts should not punish teachers.</p>
                  <code>Free trust -&gt; Teacher Pro habit -&gt; School pilot governance</code>
                </article>
                <article className="landing-doc-section">
                  <h2>Launch gates</h2>
                  <p>
                    Demo routes use sample accounts only. Real public accounts should open only after privacy,
                    support, installer, payment, and teacher rehearsal checks are complete.
                  </p>
                  <code>Sample data stays separate from real classroom work.</code>
                </article>
                <article className="landing-doc-section">
                  <h2>Mobile access</h2>
                  <p>The hosted shell includes a manifest and service worker, so students can add ClassLoop to a phone home screen from the browser menu.</p>
                </article>
                <article className="landing-doc-section">
                  <h2>Free desktop install</h2>
                  <p>ClassLoop desktop installers include platform notes and checksums so teachers can verify the download before opening the app.</p>
                  <code>Verify checksum - open app - start with sample data</code>
                </article>
                <article className="landing-doc-section">
                  <h2>Release setup</h2>
                  <p>Download buttons appear only for installers that are ready. If a platform is still being packaged, ClassLoop says that plainly.</p>
                  <code>Installers appear when verified.</code>
                </article>
              </div>
            </section>
          </>
        )}

        {page === "privacy" && (
          <>
            <header className="landing-page-header">
              <h1>ClassLoop Privacy Policy.</h1>
              <p>
                ClassLoop handles classroom records, so privacy starts with teacher review, local-first encrypted storage,
                demo-only sample workspaces, and cloud sync only when it is intentionally enabled.
              </p>
            </header>
            <section className="landing-feature-band" aria-label="ClassLoop privacy principles">
              <article>
                <ShieldCheck size={24} />
                <h2>Local desktop data</h2>
                <p>Desktop state is encrypted locally without OS password prompts and stays in the user's app data directory, not inside the app bundle.</p>
              </article>
              <article>
                <KeyRound size={24} />
                <h2>No training on student records</h2>
                <p>ClassLoop's default posture is no training on student data unless a school-authorized workflow explicitly permits it.</p>
              </article>
              <article>
                <SlidersHorizontal size={24} />
                <h2>Retention and exports</h2>
                <p>Teachers can tune retention days, consent requirements, audit logging, and student export access.</p>
              </article>
              <article>
                <MessageSquare size={24} />
                <h2>Creator product feedback</h2>
                <p>Optional student usefulness ratings go to ClassLoop support for product improvement, not to teacher analytics.</p>
              </article>
            </section>
            <section className="landing-policy-panel">
              <h2>What ClassLoop processes</h2>
              <p>
                ClassLoop may process account profiles, transcripts, notes, rosters, aliases, resource links, generated
                recaps, action items, participation events, completion states, audit history, billing metadata, support
                messages, installer reports, and optional product feedback.
              </p>
              <p>
                Cloud sync uses account sign-in and workspace authorization. Billing uses a payment processor.
                Support and installer feedback should include only the information needed to resolve the issue.
              </p>
            </section>
            <section className="landing-policy-panel">
              <h2>Hosted demo boundary and school readiness</h2>
              <p>
                Demo-only routes use sample accounts only. Durable saved workspaces can sync through ClassLoop
                cloud accounts when retention, deletion, support, and school data terms are in place.
              </p>
              <p>
                Retention is teacher-controlled in the app. For hosted pilots, classroom workspace data should
                be deleted on request, demo-only data remains sample-only, and product feedback is retained only while it is
                useful for support, security, billing, or required records.
              </p>
              <p>
                ClassLoop should not invite children to create unsupervised public accounts. Real student data should use
                teacher- or school-authorized setup that accounts for COPPA, FERPA, PPRA, district policy, and parent or
                guardian requirements.
              </p>
              <button className="landing-secondary" type="button" onClick={onOpenApp}>
                Open sample demo
              </button>
              <div className="landing-actions compact">
                <button className="landing-secondary" type="button" onClick={() => goToPage("terms")}>
                  Terms
                </button>
                <button className="landing-secondary" type="button" onClick={() => goToPage("eula")}>
                  EULA
                </button>
                <button className="landing-secondary" type="button" onClick={() => goToPage("support")}>
                  Support
                </button>
              </div>
            </section>
          </>
        )}

        {page === "terms" && (
          <>
            <header className="landing-page-header">
              <h1>ClassLoop Terms of Use.</h1>
              <p>
                These founder-authored terms cover the ClassLoop demo, desktop downloads, support, billing paths, and
                future cloud sync. They are not legal advice and should be reviewed before durable public signups
                use real student data.
              </p>
            </header>
            <section className="landing-legal-grid" aria-label="ClassLoop Terms of Use">
              {[
                ["Service scope", "ClassLoop turns teacher-provided transcripts, notes, rosters, resource links, and completion check-ins into reviewable classroom follow-up workflows. It is not an official gradebook, student information system, emergency service, or substitute for school judgment."],
                ["Sample hosted demo", "The public hosted site is for sample ClassLoop accounts and demonstration data. Do not paste real student records into the hosted demo unless a separate pilot agreement is in place."],
                ["Authorized users", "Teachers, tutors, school staff, and authorized pilots may use ClassLoop. Students may use student-facing views only when a teacher or school has approved and published follow-ups to them."],
                ["Teacher review responsibility", "ClassLoop generates drafts. A teacher or authorized school staff member must review, edit, and approve generated recaps, matches, tasks, resources, and follow-ups before sharing them with students."],
                ["Acceptable use", "Do not use ClassLoop to harass, shame, rank publicly, surveil, discriminate, collect unnecessary sensitive data, bypass school policy, or make automated high-stakes decisions about students."],
                ["Content and permissions", "Only upload records you are allowed to process for classroom follow-up. You keep ownership of your classroom content and give ClassLoop limited permission to operate the app, save workspace state, provide support, and protect the service."],
                ["Accounts and billing", "Free desktop use remains useful without paid services. Pro billing is handled by a payment processor, and plan changes apply after payment confirmation."],
                ["Support and feedback", "Installer reports, pilot feedback, and optional student usefulness ratings may be sent to ClassLoop support for product improvement. Avoid sending unnecessary student data in support notes."],
                ["Changes and suspension", "ClassLoop may update these terms or suspend hosted access for abuse, security risk, payment failure, legal compliance, or operational risk. Material changes should be reflected before broad school or district-managed hosted signups open."],
              ].map(([title, body]) => (
                <article key={title}>
                  <h2>{title}</h2>
                  <p>{body}</p>
                </article>
              ))}
            </section>
            <section className="landing-policy-panel">
              <h2>Contact</h2>
              <p>Questions about these terms or classroom data handling can be sent to {supportEmail}.</p>
              <div className="landing-actions compact">
                <button className="landing-secondary" type="button" onClick={() => goToPage("privacy")}>
                  Privacy
                </button>
                <button className="landing-secondary" type="button" onClick={() => goToPage("eula")}>
                  Desktop EULA
                </button>
              </div>
            </section>
          </>
        )}

        {page === "eula" && (
          <>
            <header className="landing-page-header">
              <h1>ClassLoop Desktop EULA.</h1>
              <p>
                This desktop license covers downloaded ClassLoop installers for macOS, Windows, and Linux. It is written
                for early launch use and should be reviewed before broad school distribution.
              </p>
            </header>
            <section className="landing-legal-grid" aria-label="ClassLoop desktop EULA">
              {[
                ["License", "ClassLoop grants a limited, revocable, non-exclusive, non-transferable license to install and use the desktop app for classroom follow-up, review, pilot, and personal teaching workflows."],
                ["Restrictions", "Do not redistribute modified installers as official ClassLoop builds, remove legal notices, violate student privacy, bypass school policy, or reverse engineer the app except where law allows."],
                ["Local storage", "The desktop app stores account and classroom workspace data on the local device. Local data is encrypted where the app supports it, and deleting app data or using in-app deletion tools removes that local workspace."],
                ["Backups", "Users are responsible for backups before deleting workspaces, replacing devices, or reinstalling the app. Backup/restore flows should preserve encrypted desktop data where supported."],
                ["Unsigned builds", "Free builds may be unsigned or ad-hoc signed. Verify SHA256 checksums and only install files from the official ClassLoop download page or GitHub Release."],
                ["Updates", "Desktop updates are manual install-over-replace until an automatic updater is intentionally added. User data is stored outside the app bundle so normal replacement should not erase the workspace."],
                ["No warranty", "ClassLoop is provided as-is for early use and pilots. You are responsible for checking generated follow-ups before relying on them in a classroom setting."],
                ["Termination", "Stop using ClassLoop and delete local app data if you no longer accept the license, your school policy does not allow the workflow, or you are no longer authorized to process imported records."],
              ].map(([title, body]) => (
                <article key={title}>
                  <h2>{title}</h2>
                  <p>{body}</p>
                </article>
              ))}
            </section>
            <section className="landing-policy-panel">
              <h2>Installer help</h2>
              <p>
                If an installer fails on a clean machine, send the platform, filename, OS version, and the exact error.
                Do not include real student records in installer support notes.
              </p>
              <div className="landing-actions compact">
                <button className="landing-secondary" type="button" onClick={() => goToPage("support")}>
                  Get support
                </button>
                <button className="landing-secondary" type="button" onClick={() => goToPage("download")}>
                  Downloads
                </button>
              </div>
            </section>
          </>
        )}

        {page === "support" && (
          <>
            <header className="landing-page-header">
              <h1>ClassLoop support.</h1>
              <p>
                Send installer failures, checkout problems, import bugs, and privacy/deletion requests directly to
                ClassLoop support. Keep real student data out of support notes unless a specific pilot agreement or
                support flow says otherwise.
              </p>
            </header>
            <section className="landing-support-layout" aria-label="ClassLoop support options">
              <article className="landing-policy-panel">
                <Mail size={24} />
                <h2>Support contact</h2>
                <p>{supportEmail}</p>
                <button
                  className="landing-secondary"
                  type="button"
                  onClick={() => {
                    window.location.href = `mailto:${supportEmail}?subject=${encodeURIComponent("ClassLoop support request")}`;
                  }}
                >
                  Email support
                </button>
              </article>
              <article className="landing-policy-panel">
                <Trash2 size={24} />
                <h2>Retention and deletion</h2>
                <p>
                  Desktop users can export and delete local workspace data in the app. Hosted pilot users can request
                  deletion by email; support feedback is retained only as long as needed for support, safety, billing,
                  or required records.
                </p>
              </article>
              <article className="landing-policy-panel">
                <ShieldCheck size={24} />
                <h2>School data and child safety</h2>
                <p>
                  Do not send raw transcripts or full rosters in normal support. For real student data, use teacher- or
                  school-authorized workflows and confirm COPPA, FERPA, PPRA, district, and parent or guardian requirements.
                </p>
              </article>
            </section>
            <InstallerFeedbackForm supportEmail={supportEmail} defaultPlatform={detectedInstallerId ?? "web/mobile"} />
          </>
        )}

        {page === "download" && (
          <>
            <header className="landing-page-header">
              <h1>Download ClassLoop.</h1>
              <p>
                Start with the hosted PWA for the sample workflow, add it to a phone, then move real daily classroom
                work to the Swift macOS app, desktop app, or a reviewed cloud pilot.
              </p>
            </header>
            <section className="landing-mobile-band" aria-label="ClassLoop on mobile">
              <div className="landing-mobile-card">
                <Smartphone size={26} />
                <h2>Use the PWA for fast after-class cleanup.</h2>
                <p>
                  The hosted web shell is installable on modern mobile browsers, so teachers can check the sample
                  recap flow from a phone without downloading the desktop app first.
                </p>
                <button className="landing-primary" type="button" onClick={() => void handleMobileInstall("mobile")}>
                  <Smartphone size={18} />
                  Add to phone
                </button>
              </div>
              {landingStatusFor("mobile")}
              <div className="mobile-step-grid">
                <article className="mobile-step">
                  <strong>1</strong>
                  <span>Open the hosted ClassLoop link after class.</span>
                </article>
                <article className="mobile-step">
                  <strong>2</strong>
                  <span>Choose Add to Home Screen or Install app from the browser menu.</span>
                </article>
                <article className="mobile-step">
                  <strong>3</strong>
                  <span>Use sample data in the PWA; keep real rosters in desktop or an approved cloud pilot.</span>
                </article>
              </div>
            </section>

            <section className="landing-pwa-checklist" aria-label="Hosted PWA launch checklist">
              {([
                ["Zoom transcript first", "The launch flow starts from pasted or uploaded Zoom transcripts so teachers always have a reliable fallback.", FileText],
                ["Teacher review stays central", "ClassLoop drafts the recap, resources, and class-wide tasks; the teacher approves before anything is shared.", ClipboardCheck],
                ["Manual sharing stays explicit", "Teachers copy or export only the reviewed class recap, resources, and shared tasks. Personalized student follow-ups stay inside ClassLoop.", Send],
              ] as Array<[string, string, typeof FileText]>).map(([title, body, Icon]) => (
                <article key={title}>
                  <Icon size={22} />
                  <div>
                    <h2>{title}</h2>
                    <p>{body}</p>
                  </div>
                </article>
              ))}
            </section>

            <section className="landing-download-band">
              <div>
                <h2>Desktop installers</h2>
                <p>{detectedInstallerCopy}</p>
                {releaseManifestMessage && (
                  <p className="landing-message warning" role="status" aria-live="polite">
                    {releaseManifestMessage}
                  </p>
                )}
              </div>
              <div className="landing-detected-download">
                {detectedDownload ? (
                  <>
                    <button className="landing-primary" type="button" onClick={() => handleDownload(detectedDownload)}>
                      <Download size={18} />
                      {downloadButtonLabel(detectedDownload)}
                    </button>
                    <button
                      className="landing-secondary installer-choice-toggle"
                      type="button"
                      onClick={() => setShowDesktopInstallerChoices((current) => !current)}
                      aria-expanded={showDesktopInstallerChoices}
                    >
                      Not your system?
                    </button>
                  </>
                ) : (
                  <div className="landing-installer-fallback">
                    <strong>Use the web app on this device.</strong>
                    <span>Add ClassLoop to a phone or open the sample workspace now. Desktop installers stay one click away.</span>
                    <div className="landing-actions compact">
                      <button className="landing-primary" type="button" onClick={() => void handleMobileInstall("download")}>
                        <Smartphone size={18} />
                        Add to phone
                      </button>
                      <button
                        className="landing-secondary installer-choice-toggle"
                        type="button"
                        onClick={() => setShowDesktopInstallerChoices((current) => !current)}
                        aria-expanded={showDesktopInstallerChoices}
                      >
                        View desktop installers
                      </button>
                    </div>
                  </div>
                )}
              </div>
              {showDesktopInstallerChoices && (
                <div className="landing-platform-list" aria-label="Desktop download options">
                  {downloadOptions.map((option) => (
                    <button key={`${option.id}-${option.label}`} type="button" onClick={() => handleDownload(option)}>
                      <Download size={16} />
                      <span>
                        <strong>{option.label}</strong>
                        <small>{option.url ? (option.kind === "source" ? "Source ready" : "Download ready") : "Packaging pending"}</small>
                        <em>{option.badge ? `${option.badge} - ${option.helper}` : option.helper}</em>
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {landingStatusFor("download")}
            </section>
            <section className="landing-policy-panel">
              <h2>Free desktop install notes</h2>
              <p>ClassLoop's free macOS build is the Swift app and may be unsigned or ad-hoc signed. Verify the checksum, then use the normal OS trust prompt only when the file came from the official ClassLoop download page.</p>
              <div className="mobile-step-grid">
                <article className="mobile-step">
                  <strong>1</strong>
                  <span>Download the installer for your platform and the SHA256 checksum file.</span>
                </article>
                <article className="mobile-step">
                  <strong>2</strong>
                  <span>On macOS, right-click the app or installer and choose Open, or use Privacy & Security, then Open Anyway.</span>
                </article>
                <article className="mobile-step">
                  <strong>3</strong>
                  <span>On Windows or Linux, expect unsigned-app warnings until paid code signing is added.</span>
                </article>
              </div>
              {checksumUrl && (
                <div className="landing-actions compact">
                  <button className="landing-secondary" type="button" onClick={() => { window.location.href = checksumUrl; }}>
                    Download checksums
                  </button>
                </div>
              )}
            </section>
            <section className="landing-policy-panel">
              <h2>Safe demo path</h2>
              <p>Demo data is sample-only and resettable. Real teacher or student accounts use ClassLoop account sign-in when cloud accounts are enabled.</p>
              <div className="landing-actions compact">
                <button className="landing-secondary" type="button" onClick={onOpenApp}>
                  Open web demo
                </button>
                <button
                  className="landing-secondary"
                  type="button"
                  onClick={() => setShowDesktopInstallerChoices(true)}
                >
                  View desktop installers
                </button>
              </div>
            </section>
            <InstallerFeedbackForm supportEmail={supportEmail} defaultPlatform={detectedInstallerId ?? "web/mobile"} />
          </>
        )}
      </div>
    </main>
  );
}

function InstallerFeedbackForm({
  supportEmail,
  defaultPlatform,
}: {
  supportEmail: string;
  defaultPlatform: string;
}) {
  const [platform, setPlatform] = useState(defaultPlatform);
  const [issueType, setIssueType] = useState("installer_failed");
  const [contactEmail, setContactEmail] = useState("");
  const [details, setDetails] = useState("");
  const [status, setStatus] = useState<"idle" | "submitting" | "sent" | "saved" | "error">("idle");
  const [message, setMessage] = useState("");
  const submitDisabled = status === "submitting" || !details.trim();

  const submitFeedback = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!details.trim()) return;
    setStatus("submitting");
    setMessage("");
    const note = [
      `Platform: ${platform}`,
      `Issue: ${issueType}`,
      contactEmail.trim() ? `Contact: ${contactEmail.trim()}` : "",
      "",
      details.trim().slice(0, 1200),
    ]
      .filter(Boolean)
      .join("\n");
    try {
      const response = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rating: issueType === "checksum_mismatch" ? 1 : 2,
          note,
          role: "teacher",
          source: "download_install_feedback",
          transcript: "",
          metadata: {
            platform,
            issueType,
            contactEmail: contactEmail.trim().slice(0, 180),
            page: "download",
            build: classLoopBuildMarker(),
            userAgent: window.navigator.userAgent.slice(0, 200),
          },
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(result.error || "Unable to send installer feedback.");
      }
      setStatus(result.notified === false ? "saved" : "sent");
      setMessage(
        result.notified === false
          ? `Report saved. Email ${supportEmail} for urgent installer problems.`
          : "Thanks, installer report sent to ClassLoop support.",
      );
      setDetails("");
    } catch (error) {
      setStatus("error");
      setMessage(
        error instanceof Error
          ? `${error.message} Email ${supportEmail} if this keeps happening.`
          : `Unable to send installer feedback. Email ${supportEmail} if this keeps happening.`,
      );
    }
  };

  return (
    <section className="landing-feedback-panel" aria-label="ClassLoop installer feedback">
      <div>
        <span className="landing-card-kicker">Installer feedback</span>
        <h2>Tell me what failed on your machine.</h2>
        <p>
          Reports go to ClassLoop support for clean-machine installer issues, blocked downloads, checksum mismatches,
          checkout problems, and confusing first-run behavior.
        </p>
      </div>
      <form className="landing-feedback-form" onSubmit={submitFeedback}>
        <label>
          Platform
          <select value={platform} onChange={(event) => setPlatform(event.target.value)}>
            <option value="macos">macOS</option>
            <option value="windows">Windows</option>
            <option value="linux">Linux</option>
            <option value="web/mobile">Web or mobile</option>
            <option value="unknown">Not sure</option>
          </select>
        </label>
        <label>
          Problem
          <select value={issueType} onChange={(event) => setIssueType(event.target.value)}>
            <option value="installer_failed">Installer failed</option>
            <option value="os_blocked">OS blocked the app</option>
            <option value="checksum_mismatch">Checksum mismatch</option>
            <option value="app_wont_open">App will not open</option>
            <option value="checkout_problem">Checkout problem</option>
            <option value="sync_problem">Cloud sync problem</option>
            <option value="other">Something else</option>
          </select>
        </label>
        <label>
          Email for follow-up
          <input
            type="email"
            value={contactEmail}
            onChange={(event) => setContactEmail(event.target.value)}
            placeholder="you@example.com"
            autoComplete="email"
          />
        </label>
        <label className="feedback-details-field">
          What happened?
          <textarea
            value={details}
            onChange={(event) => setDetails(event.target.value)}
            placeholder="Include the filename, OS version, and exact error. Please do not paste real student data."
            maxLength={1200}
            required
          />
        </label>
        <div className="landing-actions compact">
          <button className="landing-primary" type="submit" disabled={submitDisabled}>
            <Send size={18} />
            {status === "submitting" ? "Sending..." : "Send report"}
          </button>
          <button
            className="landing-secondary"
            type="button"
            onClick={() => {
              window.location.href = `mailto:${supportEmail}?subject=${encodeURIComponent("ClassLoop installer issue")}`;
            }}
          >
            <Mail size={18} />
            Email instead
          </button>
        </div>
        {message && (
          <p className={`landing-message${status === "error" ? " warning" : ""}`} role="status" aria-live="polite">
            {message}
          </p>
        )}
      </form>
    </section>
  );
}

function LoginPage({
  onLogin,
  onCreateAccount,
  onCreateLocalAccount,
  onRequestPasswordReset,
  demoOnly,
  workspaceNotice,
  onStartFresh,
}: {
  onLogin: (role: AuthRole, email: string, password: string) => Promise<AuthResult>;
  onCreateAccount: (
    role: AuthRole,
    name: string,
    email: string,
    password: string,
  ) => Promise<AuthResult>;
  onCreateLocalAccount: (
    role: AuthRole,
    name: string,
    email: string,
    password: string,
  ) => Promise<AuthResult>;
  onRequestPasswordReset: (
    role: AuthRole,
    email: string,
  ) => Promise<{ ok: boolean; message?: string }>;
  demoOnly: boolean;
  workspaceNotice?: WorkspaceNotice | null;
  onStartFresh?: () => void;
}) {
  // The cloud confirmation link lands here; a lenient match, as the auth provider may append its own fragment.
  const [emailConfirmed] = useState(() => (getParam("cloud") ?? "").startsWith("confirmed"));
  const [authScreen, setAuthScreen] = useState<"entry" | "form">(emailConfirmed ? "form" : "entry");
  const [mode, setMode] = useState<"signin" | "create">("signin");
  const [role, setRole] = useState<AuthRole>("teacher");
  const [accountPath, setAccountPath] = useState<"individual" | "class">("class");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetMessage, setResetMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [resetSubmitting, setResetSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState(emailConfirmed ? "Email confirmed. Sign in with the same email and password." : "");
  const [cloudConfirmation, setCloudConfirmation] = useState<CloudConfirmationPrompt | null>(null);
  const [pendingLocalAccount, setPendingLocalAccount] = useState<PendingLocalAccount | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const classRole = role === "student" ? "student" : "teacher";
  const cloudRecoveryAvailable = getBackendStatus().supabaseConfigured;
  const selectedAccountLabel = role === "individual" ? "Individual" : role === "teacher" ? "Teacher" : "Student";
  const alternateMode = mode === "signin" ? "create" : "signin";
  const alternateModeLabel = mode === "signin" ? "Create account" : "Sign in";
  const alternateModePrompt = mode === "signin" ? "New to ClassLoop?" : "Already have an account?";

  const chooseRole = (nextRole: AuthRole) => {
    setRole(nextRole);
    setAccountPath(nextRole === "individual" ? "individual" : "class");
    setError("");
    setNotice("");
    setCloudConfirmation(null);
    setPendingLocalAccount(null);
    setResetMessage(null);
  };

  const chooseAccountPath = (nextPath: "individual" | "class") => {
    setAccountPath(nextPath);
    setRole(nextPath === "individual" ? "individual" : "teacher");
    setError("");
    setNotice("");
    setCloudConfirmation(null);
    setPendingLocalAccount(null);
    setResetMessage(null);
  };

  // Switching between sign in and create keeps the chosen account type and email, so nobody lands on the wrong role.
  const chooseMode = (nextMode: "signin" | "create") => {
    setAuthScreen("form");
    setMode(nextMode);
    setError("");
    setNotice("");
    setCloudConfirmation(null);
    setPendingLocalAccount(null);
    setPassword("");
    setConfirmPassword("");
    setShowPassword(false);
    setResetOpen(false);
    setName("");
  };

  const fillDemo = (nextRole: "teacher" | "student" = classRole) => {
    setAuthScreen("form");
    setMode("signin");
    setAccountPath("class");
    setRole(nextRole);
    setEmail(nextRole === "teacher" ? demoTeacherEmail : demoStudentEmail);
    setPassword(nextRole === "teacher" ? "classloop-teacher" : "classloop-student");
    setShowPassword(false);
    setError("");
    setNotice("");
    setCloudConfirmation(null);
    setPendingLocalAccount(null);
  };

  const closeCloudConfirmation = () => {
    setCloudConfirmation(null);
    setPendingLocalAccount(null);
  };

  const backToSignInFromCloudConfirmation = () => {
    setCloudConfirmation(null);
    setPendingLocalAccount(null);
    setAuthScreen("form");
    setMode("signin");
    setName("");
    setConfirmPassword("");
  };

  const closeResetModal = () => {
    setResetOpen(false);
    setResetMessage(null);
    setShowPassword(false);
  };
  const resetDialogRef = useModalFocus(closeResetModal);

  const requestReset = async () => {
    setResetMessage(null);
    setResetSubmitting(true);
    try {
      const result = await onRequestPasswordReset(role, email);
      setResetMessage({ ok: result.ok, text: result.message ?? (result.ok ? "Reset request received." : "Unable to send a reset email.") });
    } catch {
      setResetMessage({ ok: false, text: "Unable to send a reset email. Try again." });
    } finally {
      setResetSubmitting(false);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setIsSubmitting(true);
    setError("");
    setNotice("");
    setPendingLocalAccount(null);
    if (mode === "create" && password !== confirmPassword) {
      setError("Passwords do not match.");
      setIsSubmitting(false);
      return;
    }
    try {
      const result =
        mode === "signin"
          ? await onLogin(role, email, password)
          : await onCreateAccount(role, name, email, password);
      if (result.nextMode === "signin") {
        setMode("signin");
        setName("");
        setConfirmPassword("");
        setResetOpen(false);
        if (result.email) setEmail(result.email);
        if (result.role) {
          setRole(result.role);
          setAccountPath(result.role === "individual" ? "individual" : "class");
        }
      }
      if (result.code === "email_confirmation_required") {
        if (mode === "create") {
          setPendingLocalAccount({
            role,
            name: name.trim(),
            email: result.email || normalizeEmail(email),
            password,
          });
        }
        setCloudConfirmation({
          email: result.email || normalizeEmail(email),
          redirectUrl: result.redirectUrl || getCloudEmailRedirectUrl("dashboard"),
          context: mode === "create" ? "account-create" : "cloud-login",
        });
        setNotice(result.message ?? "Confirm your email, then sign in to ClassLoop.");
        return;
      }
      if (!result.ok) {
        if (result.nextMode === "signin") {
          setNotice(result.message ?? "That email already has a ClassLoop account. Sign in instead.");
        } else {
          setError(result.message ?? "Unable to sign in.");
        }
      }
    } catch {
      setError("Unable to verify credentials in this browser.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const continueOnThisDevice = async () => {
    if (!pendingLocalAccount) {
      setCloudConfirmation(null);
      setError("Start account creation again if you want to continue without confirming email.");
      return;
    }
    setIsSubmitting(true);
    setError("");
    setNotice("");
    try {
      const result = await onCreateLocalAccount(
        pendingLocalAccount.role,
        pendingLocalAccount.name,
        pendingLocalAccount.email,
        pendingLocalAccount.password,
      );
      if (result.ok) {
        setCloudConfirmation(null);
        setPendingLocalAccount(null);
        return;
      }
      if (result.nextMode === "signin") {
        setMode("signin");
        setName("");
        setConfirmPassword("");
        if (result.email) setEmail(result.email);
        if (result.role) {
          setRole(result.role);
          setAccountPath(result.role === "individual" ? "individual" : "class");
        }
        setNotice(result.message ?? "That email already has a ClassLoop account. Sign in instead.");
      } else {
        setError(result.message ?? "Unable to continue on this device.");
      }
    } catch {
      setError("Unable to continue on this device.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const startDemo = async (nextRole: AuthRole) => {
    setIsSubmitting(true);
    setError("");
    setNotice("");
    try {
      const result = await onLogin(
        nextRole,
        nextRole === "teacher" ? demoTeacherEmail : demoStudentEmail,
        nextRole === "teacher" ? "classloop-teacher" : "classloop-student",
      );
      if (!result.ok) setError(result.message ?? "Unable to open the demo.");
    } catch {
      setError("Unable to open the demo in this browser.");
    } finally {
      setIsSubmitting(false);
    }
  };

  if (demoOnly) {
    return (
      <main className="login-page demo-choice-page">
        <section className="login-panel demo-choice-panel">
          <div className="login-brand">
            <span className="brand-mark">
              <BrainCircuit size={26} />
            </span>
            <div>
              <strong>ClassLoop</strong>
              <small>Web demo workspace</small>
            </div>
          </div>
          {workspaceNotice && <WorkspaceRecoveryNotice notice={workspaceNotice} />}
          <div className="login-copy demo-choice-copy">
            <span className="eyebrow">Choose a demo</span>
            <h1>Try ClassLoop as a teacher or student.</h1>
            <p>
              Pick a side to explore. This web demo resets sample work, so download the desktop app when
              you are ready to create your own account and save data.
            </p>
          </div>
          <div className="demo-choice-grid" aria-label="Choose demo side">
            <button type="button" className="demo-choice-card" onClick={() => startDemo("teacher")} disabled={isSubmitting}>
              <span>
                <UserRound size={24} />
              </span>
              <strong>{isSubmitting ? "Opening..." : "Demo teacher side"}</strong>
              <p>Review class records, publish follow-ups, and see completion insights with sample data.</p>
            </button>
            <button type="button" className="demo-choice-card" onClick={() => startDemo("student")} disabled={isSubmitting}>
              <span>
                <GraduationCap size={24} />
              </span>
              <strong>{isSubmitting ? "Opening..." : "Demo student side"}</strong>
              <p>See how a student receives recaps, tasks, resources, and progress check-ins.</p>
            </button>
          </div>
          {error && <p className="login-error" role="alert">{error}</p>}
          <div className="demo-download-card">
            <div>
              <strong>Want your own saved workspace?</strong>
              <span>Create real accounts and keep data in the downloaded app.</span>
            </div>
            <button type="button" className="ghost-button" onClick={() => { window.location.href = "/#/download"; }}>
              <Download size={17} />
              Download app
            </button>
          </div>
        </section>
      </main>
    );
  }

  if (authScreen === "entry") {
    return (
      <main className="login-page auth-entry-page">
        <section className="auth-entry-panel" aria-labelledby="auth-entry-title">
          <div className="auth-entry-mark" aria-hidden="true">
            <BrainCircuit size={54} />
          </div>
          <div className="auth-entry-copy">
            <span className="eyebrow">Personal and classroom continuity</span>
            <h1 id="auth-entry-title">ClassLoop</h1>
            {classLoopBuildMarker() && (
              <small className="login-build-marker">{classLoopBuildMarker()}</small>
            )}
          </div>
          <div className="auth-entry-actions" aria-label="Choose how to enter ClassLoop">
            <button type="button" className="primary-button" onClick={() => chooseMode("create")}>
              <UserPlus size={18} />
              Create account
            </button>
            <button type="button" className="ghost-button" onClick={() => chooseMode("signin")}>
              <KeyRound size={18} />
              Log in
            </button>
          </div>
          {workspaceNotice && <WorkspaceRecoveryNotice notice={workspaceNotice} onStartFresh={onStartFresh} />}
        </section>
      </main>
    );
  }

  return (
    <main className="login-page">
      <section className="login-panel">
        <div className="login-header">
          <div className="login-brand">
            <span className="brand-mark">
              <BrainCircuit size={26} />
            </span>
            <div>
              <strong>ClassLoop</strong>
              <small>Personal and classroom continuity</small>
              {classLoopBuildMarker() && (
                <small className="login-build-marker">{classLoopBuildMarker()}</small>
              )}
            </div>
          </div>
          <button
            type="button"
            className="auth-mode-link"
            aria-label={`${alternateModePrompt} ${alternateModeLabel}`}
            onClick={() => chooseMode(alternateMode)}
          >
            <span>{alternateModePrompt}</span>
            {alternateModeLabel}
          </button>
        </div>
        {workspaceNotice && <WorkspaceRecoveryNotice notice={workspaceNotice} onStartFresh={onStartFresh} />}
        <div className="login-copy">
          <span className="eyebrow">{mode === "signin" ? "Welcome back" : "Welcome to ClassLoop"}</span>
          <h1>{mode === "signin" ? "Sign in to ClassLoop." : "Create your ClassLoop account."}</h1>
          <p>
            {mode === "signin"
              ? "Choose your account type first, then use the email and password for that workspace."
              : "Start with personal meetings for your own follow-through, or class workflows for teacher-reviewed student updates."}
          </p>
        </div>
        <form className="login-form" onSubmit={submit} noValidate>
          <div className="role-tabs account-path-tabs" role="tablist" aria-label="Choose workspace type" onKeyDown={moveTabFocusWithArrows}>
            <button
              type="button"
              role="tab"
              aria-selected={accountPath === "individual"}
              className={accountPath === "individual" ? "active" : ""}
              onClick={() => chooseAccountPath("individual")}
            >
              <UserRound size={17} />
              Individual
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={accountPath === "class"}
              className={accountPath === "class" ? "active" : ""}
              onClick={() => chooseAccountPath("class")}
            >
              <BookOpen size={17} />
              Class
            </button>
          </div>
          {accountPath === "class" && (
            <div className="role-tabs" role="tablist" aria-label="Choose class role" onKeyDown={moveTabFocusWithArrows}>
              <button
                type="button"
                role="tab"
                aria-selected={role === "teacher"}
                className={role === "teacher" ? "active" : ""}
                onClick={() => chooseRole("teacher")}
              >
                <UserRound size={17} />
                Teacher
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={role === "student"}
                className={role === "student" ? "active" : ""}
                onClick={() => chooseRole("student")}
              >
                <GraduationCap size={17} />
                Student
              </button>
            </div>
          )}
          {accountPath === "individual" && (
            <p className="demo-login-note">
              Individual accounts are free and focused on your own pasted meeting minutes, recap, and tasks.
            </p>
          )}
            <>
              {mode === "create" && (
                <label className="field compact">
                  <span>Name</span>
                  <div className="input-with-icon">
                    <UserRound size={17} />
                    <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Your name" autoComplete="name" />
                  </div>
                </label>
              )}
              <label className="field compact">
                <span>Email</span>
                <div className="input-with-icon">
                  <Mail size={17} />
                  <input
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    spellCheck={false}
                    required
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="name@example.com"
                  />
                </div>
              </label>
              <label className="field compact">
                <span>Password</span>
                <div className="input-with-icon password-control">
                  <KeyRound size={17} />
                  <input
                    type={showPassword ? "text" : "password"}
                    autoComplete={mode === "signin" ? "current-password" : "new-password"}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder="Enter password"
                  />
                  <button type="button" onClick={() => setShowPassword((show) => !show)} aria-label={showPassword ? "Hide password" : "Show password"}>
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </label>
              {mode === "signin" && (
                <button
                  type="button"
                  className="text-button forgot-password-link"
                  onClick={() => {
                    setResetOpen(true);
                    setResetMessage(null);
                  }}
                >
                  Forgot password?
                </button>
              )}
              {mode === "create" && (
                <label className="field compact">
                  <span>Confirm password</span>
                  <div className="input-with-icon password-control">
                    <KeyRound size={17} />
                    <input
                      type={showPassword ? "text" : "password"}
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(event) => setConfirmPassword(event.target.value)}
                      placeholder="Re-enter password"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((show) => !show)}
                      aria-label={showPassword ? "Hide password" : "Show password"}
                    >
                      {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </label>
              )}
            </>
          {error && <p className="login-error" role="alert">{error}</p>}
          {notice && <p className="login-success" role="status">{notice}</p>}
          <button className="primary-button full" type="submit" disabled={isSubmitting}>
            <KeyRound size={17} />
            {isSubmitting ? "Working..." : mode === "signin" ? "Sign in" : "Create account"}
          </button>
        </form>
        {cloudConfirmation && (
          <CloudEmailConfirmationOverlay
            prompt={cloudConfirmation}
            actionLabel="Back to sign in"
            onClose={closeCloudConfirmation}
            onAction={backToSignInFromCloudConfirmation}
            secondaryActionLabel={
              pendingLocalAccount && isLocalWorkspaceHost() ? (isSubmitting ? "Continuing..." : "Continue on this device") : undefined
            }
            secondaryActionHelper="You can use ClassLoop locally now. Multi-device sync stays unavailable until this email is confirmed."
            onSecondaryAction={continueOnThisDevice}
            onResend={() => resendCloudConfirmation(cloudConfirmation.email, cloudConfirmation.redirectUrl)}
          />
        )}
        {mode === "create" && (
          <div className="login-help sample-account-panel">
            <strong>Want to look around first?</strong>
            <span>Sample accounts open with demo classroom data and do not replace your real account.</span>
            <div className="sample-account-actions">
              <button type="button" className="text-button sample-account-button" onClick={() => fillDemo("teacher")}>
                Use sample teacher account
                <ChevronRight size={16} />
              </button>
              <button type="button" className="text-button sample-account-button" onClick={() => fillDemo("student")}>
                Use sample student account
                <ChevronRight size={16} />
              </button>
            </div>
          </div>
        )}
      </section>
      {mode === "signin" && resetOpen && (
        <div ref={resetDialogRef} tabIndex={-1} className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Reset password">
          <section className="password-reset-modal">
            <div className="modal-header">
              <div>
                <span className="eyebrow">Account recovery</span>
                <h2>Reset password</h2>
                <p>ClassLoop will send a secure Supabase recovery link when cloud account recovery is available.</p>
              </div>
              <button type="button" className="text-button" onClick={closeResetModal}>
                Close
              </button>
            </div>
            <div className="reset-account-row">
              <span>{selectedAccountLabel} account</span>
              <strong>{email || "Enter email on the sign-in form"}</strong>
            </div>
            {cloudRecoveryAvailable ? (
              <button
                type="button"
                className="primary-button full"
                onClick={() => void requestReset()}
                disabled={resetSubmitting}
              >
                <Mail size={17} />
                {resetSubmitting ? "Sending..." : "Send reset email"}
              </button>
            ) : (
              <p className="settings-message" role="status">
                This build cannot email reset links, and passwords saved only on this device cannot be recovered. Create a
                new account if you no longer know the password.
              </p>
            )}
            {resetMessage && (
              <p className={resetMessage.ok ? "settings-message success" : "settings-message error"} role="status">
                {resetMessage.text}
              </p>
            )}
          </section>
        </div>
      )}
      <section className="login-side">
        <div className="security-card">
          <span>
            <ShieldCheck size={22} />
          </span>
          <strong>Private by default</strong>
          <p>Class notes, participation signals, and follow-ups stay in your workspace until you publish them.</p>
        </div>
        <div className="security-card">
          <span>
            <KeyRound size={22} />
          </span>
          <strong>Student-specific sharing</strong>
          <p>Students only receive the recap, resources, and tasks connected to their own roster account.</p>
        </div>
      </section>
    </main>
  );
}

function WorkspaceRecoveryNotice({ notice, onStartFresh }: { notice: WorkspaceNotice; onStartFresh?: () => void }) {
  const Icon = notice.severity === "error" ? CircleAlert : notice.severity === "warning" ? AlertTriangle : CheckCircle2;
  return (
    <section
      className={`workspace-recovery-notice ${notice.severity}`}
      role={notice.severity === "error" ? "alert" : "status"}
      aria-live="polite"
    >
      <Icon size={18} />
      <div>
        <strong>{notice.title}</strong>
        <span>{notice.message}</span>
        {onStartFresh && (
          <button type="button" className="ghost-button" onClick={onStartFresh}>
            Start fresh for unreadable data
          </button>
        )}
      </div>
    </section>
  );
}

function AppLoader({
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

const MODAL_FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

// Callback ref for a modal dialog: focuses into it on mount, keeps Tab inside, runs onClose on Escape
// (pass undefined while closing is unsafe) and returns focus to the previously focused control on unmount.
function useModalFocus(onClose?: () => void) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const cleanupRef = useRef<(() => void) | null>(null);
  return useCallback((node: HTMLElement | null) => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    if (!node) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusable = () =>
      Array.from(node.querySelectorAll<HTMLElement>(MODAL_FOCUSABLE)).filter((element) => element.getClientRects().length > 0);
    if (!node.contains(document.activeElement)) (focusable()[0] ?? node).focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (!onCloseRef.current) return;
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusable();
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (!first) {
        event.preventDefault();
      } else if (event.shiftKey && (active === first || active === node)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    node.addEventListener("keydown", onKeyDown);
    cleanupRef.current = () => {
      node.removeEventListener("keydown", onKeyDown);
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
}

// Left/Right arrows move to and select the neighbouring tab, as the ARIA tabs pattern expects.
function moveTabFocusWithArrows(event: ReactKeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]:not([disabled])'));
  const index = tabs.indexOf(document.activeElement as HTMLElement);
  if (index < 0) return;
  event.preventDefault();
  const next = tabs[(index + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
  next.focus();
  next.click();
}

function MeetingCaptureHelpModal({ onClose, onStart }: { onClose: () => void; onStart: () => void }) {
  const dialogRef = useModalFocus(onClose);
  return createPortal(
    <div ref={dialogRef} tabIndex={-1} className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="meeting-capture-title">
      <section className="password-reset-modal capture-help-modal">
        <div className="modal-header">
          <div>
            <span className="eyebrow">Online meeting capture</span>
            <h2 id="meeting-capture-title">Share the meeting tab or window with audio.</h2>
            <p>
              Your browser will ask what to capture. Choose the tab or window where Zoom, Meet, or Teams is running, enable audio sharing if it appears, then keep ClassLoop open.
            </p>
          </div>
          <button className="icon-button" type="button" onClick={onClose} aria-label="Close meeting capture help">
            <X size={18} />
          </button>
        </div>
        <ol className="tutorial-steps">
          <li>
            <strong>Click Start capture</strong>
            <span>ClassLoop will request screen or tab audio if your browser supports it.</span>
          </li>
          <li>
            <strong>Pick the meeting source</strong>
            <span>Select the meeting tab/window and turn on shared audio when prompted.</span>
          </li>
          <li>
            <strong>Paste the platform transcript after class</strong>
            <span>Live text comes from this device's microphone, so it misses student voices in the meeting. The platform transcript is the source for student speech.</span>
          </li>
        </ol>
        <div className="modal-actions">
          <button className="ghost-button" type="button" onClick={onClose}>
            Not now
          </button>
          <button className="primary-button" type="button" onClick={onStart}>
            <PlayCircle size={17} />
            Start capture
          </button>
        </div>
      </section>
    </div>,
    document.body,
  );
}

function GuidedWalkthroughOverlay({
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

function Sidebar({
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

function DemoAccountBanner() {
  return (
    <div className="demo-account-banner" role="status">
      <div>
        <strong>You are on a demo account.</strong>
        <span>Please download the app to create your own account, save data, and keep your classroom workspace.</span>
      </div>
    </div>
  );
}

function Topbar({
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

function TeacherDashboard({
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

function PersonalDashboard({ meetings }: { meetings: PersonalMeeting[] }) {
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

function NewPersonalMeeting({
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

function PersonalMeetingsPage({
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

// Memoised: meeting and draft updaters keep the transcript object, so typing in nearby fields skips every row.
const StructuredTranscriptPanel = memo(function StructuredTranscriptPanel({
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

function Panel({
  title,
  icon: Icon,
  children,
  action,
  onAction,
}: {
  title: string;
  icon: typeof LayoutDashboard;
  children: React.ReactNode;
  action?: string;
  onAction?: () => void;
}) {
  return (
    <section className="panel">
      <div className="panel-header">
        <div>
          <Icon size={18} />
          <h3>{title}</h3>
        </div>
        {action && (
          <button className="text-button" onClick={onAction}>
            {action}
            <ChevronRight size={16} />
          </button>
        )}
      </div>
      {children}
    </section>
  );
}

function TemplateLinkCard({
  title,
  detail,
  url,
}: {
  title: string;
  detail: string;
  url?: string;
}) {
  // Operators configure the URL in public/classloop-template-links.json; end users never see a card without one.
  if (!url?.trim()) return null;
  return (
    <section className="template-link-card" aria-label={title}>
      <div>
        <strong>{title}</strong>
        <small>{detail}</small>
      </div>
      <a className="ghost-button" href={url} target="_blank" rel="noreferrer">
        <FileText size={17} />
        Make a copy
      </a>
    </section>
  );
}

function StatusPill({ status }: { status: TaskStatus }) {
  return <span className={`status-pill ${status}`}>{statusLabel(status)}</span>;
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

function CloudEmailConfirmationOverlay({
  prompt,
  actionLabel,
  onClose,
  onAction,
  secondaryActionLabel,
  secondaryActionHelper,
  onSecondaryAction,
  onResend,
}: CloudEmailConfirmationOverlayProps) {
  const isAccountCreation = prompt.context === "account-create";
  const isEmailChange = prompt.context === "email-change";
  const [resendStatus, setResendStatus] = useState("");
  const [resending, setResending] = useState(false);
  const dialogRef = useModalFocus(onClose);

  const resendConfirmation = async () => {
    if (!onResend) return;
    setResending(true);
    setResendStatus("");
    try {
      const result = await onResend();
      setResendStatus(result.message);
    } catch (error) {
      setResendStatus(error instanceof Error ? error.message : "Unable to resend the confirmation email right now.");
    } finally {
      setResending(false);
    }
  };

  return createPortal(
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="modal-backdrop cloud-confirmation-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cloud-confirmation-title"
    >
      <section className="cloud-confirmation-modal">
        <div className="modal-header">
          <div>
            <span className="eyebrow">Cloud account confirmation</span>
            <h2 id="cloud-confirmation-title">
              {isAccountCreation
                ? "Check your email to finish your account."
                : isEmailChange
                  ? "Check your new email to finish the change."
                  : "Check your email to link your cloud account."}
            </h2>
            <p>
              {isAccountCreation
                ? `ClassLoop is waiting for email confirmation for ${prompt.email}. If this email already has an account, sign in or request a password reset instead.`
                : isEmailChange
                  ? `ClassLoop sent a confirmation email to ${prompt.email}. Confirm the address before signing in with the new email.`
                : `ClassLoop sent a confirmation email to ${prompt.email}. Confirm the address to finish linking this account.`}
            </p>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close email confirmation instructions">
            <X size={18} />
          </button>
        </div>

        <ol className="cloud-confirmation-steps">
          <li>
            <span>
              <Mail size={18} aria-hidden="true" />
            </span>
            <div>
              <strong>Open the inbox for {prompt.email}</strong>
              <small>Look for a ClassLoop confirmation email. Check Updates, Promotions, Spam, and school-filtered mail if it is not in the main inbox.</small>
            </div>
          </li>
          <li>
            <span>
              <ShieldCheck size={18} aria-hidden="true" />
            </span>
            <div>
              <strong>Click the confirmation button in that email</strong>
              <small>
                {isAccountCreation
                  ? "The email verifies your address so multi-device sign-in works with the same ClassLoop account. The same ClassLoop account can sign in on desktop, browser, and phone."
                  : isEmailChange
                    ? "The email verifies that you own the new address before ClassLoop moves the cloud account to it."
                  : "The email verifies your address so ClassLoop can safely link this login to your cloud account."}
              </small>
            </div>
          </li>
          <li>
            <span>
              <RefreshCw size={18} aria-hidden="true" />
            </span>
            <div>
              <strong>Return to ClassLoop and continue</strong>
              <small>After confirming your email, return here and use the same email and password to continue.</small>
            </div>
          </li>
        </ol>

        <p className="cloud-confirmation-note">
          If the email opens the wrong page, return to ClassLoop and request a fresh confirmation email.
        </p>
        {resendStatus && <p className="cloud-confirmation-note" role="status">{resendStatus}</p>}

        {secondaryActionLabel && (
          <p className="cloud-confirmation-note">
            Need to keep working now? Continue on this device stores the account locally. Multi-device cloud sync will stay unavailable until you confirm the email and sign in again.
          </p>
        )}

        <div className="button-row">
          <button type="button" className="ghost-button" onClick={onClose}>
            Close
          </button>
          {onResend && (
            <button type="button" className="ghost-button" onClick={resendConfirmation} disabled={resending}>
              <Mail size={17} />
              {resending ? "Resending..." : "Resend confirmation email"}
            </button>
          )}
          {secondaryActionLabel && onSecondaryAction && (
            <button type="button" className="ghost-button" onClick={onSecondaryAction} title={secondaryActionHelper}>
              <Smartphone size={17} />
              {secondaryActionLabel}
            </button>
          )}
          <button type="button" className="primary-button" onClick={onAction}>
            <RefreshCw size={17} />
            {actionLabel}
          </button>
        </div>
      </section>
    </div>,
    document.body,
  );
}

function IntegrationsPage({
  auth,
  onPreparedImport,
  onManualImport,
}: {
  auth: AuthSession;
  onPreparedImport: (prepared: PreparedIntegrationImport) => void;
  onManualImport: () => void;
}) {
  const [integrationStatus, setIntegrationStatus] = useState<IntegrationStatus | null>(null);
  const [connectionRefreshNonce, setConnectionRefreshNonce] = useState(0);
  const [integrationStatusMessage, setIntegrationStatusMessage] = useState("");
  const [connectionMessage, setConnectionMessage] = useState("");
  const [connectionsById, setConnectionsById] = useState<Record<string, IntegrationConnection>>({});
  const [connectingIds, setConnectingIds] = useState<string[]>([]);
  const connectingIdsRef = useRef<Set<string>>(new Set());
  const [actionMessagesById, setActionMessagesById] = useState<Record<string, string>>({});
  const [activeToolkitId, setActiveToolkitId] = useState("");

  useEffect(() => {
    let active = true;
    setIntegrationStatus(null);
    setIntegrationStatusMessage("");
    setConnectionMessage("");
    setConnectionsById({});
    setConnectingIds([]);
    connectingIdsRef.current = new Set();
    setActionMessagesById({});

    void (async () => {
      try {
        const status = await apiJson<IntegrationStatus>("/api/integrations/status");
        let connections: IntegrationConnection[] = [];
        try {
          const response = await cloudRequest<IntegrationConnectionsResponse>(
            "/api/integrations/connections",
            {},
            auth.email,
          );
          connections = Array.isArray(response.connections) ? response.connections : [];
        } catch (error) {
          if (active) setConnectionMessage(integrationCloudGuidance(error, auth));
        }
        if (!active) return;
        setIntegrationStatus(status);
        setConnectionsById(
          connections.reduce<Record<string, IntegrationConnection>>(
            (byId, connection) => ({ ...byId, [connection.integrationId]: connection }),
            {},
          ),
        );
      } catch (error) {
        if (!active) return;
        setIntegrationStatus(null);
        setIntegrationStatusMessage(error instanceof Error ? error.message : "Unable to load integration status.");
      }
    })();

    return () => {
      active = false;
    };
  }, [auth.email, connectionRefreshNonce]);

  useEffect(() => {
    setActiveToolkitId("");
  }, [auth.accountId]);

  const composioToolkits = integrationStatus?.composio?.toolkits ?? [];
  const activeToolkit = composioToolkits.find((toolkit) => toolkit.id === activeToolkitId);
  const serverConfiguredToolkitCount = composioToolkits.filter((toolkit) => toolkit.authConfigured).length;
  const connectedToolkitCount = composioToolkits.filter(
    (toolkit) => toolkit.authConfigured && connectionsById[toolkit.id]?.connected,
  ).length;
  const coreToolkitCount = integrationStatus?.composio?.coreToolkitCount ?? composioToolkits.filter((toolkit) => toolkit.priority === "core").length;
  const connectedCoreToolkitCount = composioToolkits.filter(
    (toolkit) =>
      toolkit.priority === "core" &&
      toolkit.authConfigured &&
      connectionsById[toolkit.id]?.connected,
  ).length;
  const localMcpToolCount = integrationStatus?.localMcp?.tools.length ?? 0;
  const groupedToolkits = ["core", "high", "optional"]
    .map((priority) => ({
      priority,
      label: integrationPriorityLabels[priority],
      items: composioToolkits.filter((toolkit) => toolkit.priority === priority),
    }))
    .filter((group) => group.items.length > 0);

  const workflowBuckets = [
    {
      title: "Easier imports",
      icon: UploadCloud,
      detail: "Zoom, Google Meet, Classroom, Drive, Docs, and Sheets make transcript, roster, and material context reviewable before a teacher imports it.",
      connectors: ["Zoom", "Google Meet", "Google Classroom", "Drive", "Docs", "Sheets"],
    },
    {
      title: "Review context",
      icon: CheckCircle2,
      detail: "Calendar, Classroom, Docs, Sheets, Tasks, Forms, and Outlook provide read-only records for teacher review.",
      connectors: ["Google Calendar", "Google Classroom", "Google Docs", "Google Sheets", "Google Tasks", "Google Forms", "Outlook"],
    },
    {
      title: "School ecosystem",
      icon: Link2,
      detail: "Canvas, Blackboard, Outlook, Teams, Slack, and Notion keep ClassLoop useful across school-specific systems.",
      connectors: ["Canvas", "Blackboard", "Outlook", "Teams", "Slack", "Notion"],
    },
  ];

  const setActionMessage = (integrationId: string, message: string) => {
    setActionMessagesById((current) => ({ ...current, [integrationId]: message }));
  };

  const handleConnect = async (toolkit: ComposioToolkitStatus) => {
    if (!toolkit.authConfigured || connectingIdsRef.current.has(toolkit.id)) return;
    connectingIdsRef.current = new Set([...connectingIdsRef.current, toolkit.id]);
    setConnectingIds((current) => [...current.filter((id) => id !== toolkit.id), toolkit.id]);
    setActionMessage(toolkit.id, "Starting a secure Composio connection…");

    try {
      const response = await cloudRequest<IntegrationConnectResponse>(
        "/api/integrations/connect",
        {
          method: "POST",
          body: JSON.stringify({ integrationId: toolkit.id }),
        },
        auth.email,
      );
      if (response.integrationId !== toolkit.id) {
        throw new Error("The connection response did not match the requested integration.");
      }
      if (response.redirectUrl !== undefined && !isTrustedComposioRedirect(response.redirectUrl)) {
        setActionMessage(
          toolkit.id,
          "ClassLoop rejected an untrusted Composio redirect. The connection page was not opened.",
        );
        return;
      }

      const nextConnection: IntegrationConnection = {
        integrationId: response.integrationId,
        toolkit: toolkit.toolkit ?? toolkit.id,
        connectionStatus: response.connectionStatus,
        connected: response.connected,
      };
      setConnectionsById((current) => ({ ...current, [toolkit.id]: nextConnection }));

      if (response.redirectUrl) {
        setActionMessage(toolkit.id, "Opening the trusted Composio connection page in this tab…");
        window.location.assign(response.redirectUrl);
        return;
      }
      setActionMessage(
        toolkit.id,
        response.connected
          ? `${toolkit.label} is connected for this teacher.`
          : `${toolkit.label} connection started. Finish the provider approval before previewing records.`,
      );
    } catch (error) {
      setActionMessage(toolkit.id, integrationCloudGuidance(error, auth));
    } finally {
      connectingIdsRef.current = new Set(
        [...connectingIdsRef.current].filter((id) => id !== toolkit.id),
      );
      setConnectingIds((current) => current.filter((id) => id !== toolkit.id));
    }
  };

  return (
    <div
      className="page-stack"
      data-testid="integration-page"
      aria-busy={!integrationStatus && !integrationStatusMessage}
    >
      <section className="review-banner">
        <div>
          <span className="eyebrow">Composio integrations</span>
          <h2>Connect ClassLoop to the places teachers already work.</h2>
          <p>
            These connectors are built around CSB's ClassLoop direction: transcript-first imports, teacher-reviewed drafts, and no silent external posting.
          </p>
        </div>
        <div className="integration-summary-strip" aria-label="Integration setup summary">
          <span>
            <strong>{connectedCoreToolkitCount}/{coreToolkitCount || 3}</strong>
            <small>core teacher connections</small>
          </span>
          <span>
            <strong>{connectedToolkitCount}/{composioToolkits.length || classLoopIntegrationWorkflows.length}</strong>
            <small>teacher connections</small>
          </span>
          <span>
            <strong>{localMcpToolCount}</strong>
            <small>local MCP tools</small>
          </span>
        </div>
      </section>

      <section className="content-grid two-columns align-start">
        <Panel title="What integrations unlock" icon={Sparkles}>
          <div className="integration-workflow-buckets">
            {workflowBuckets.map((bucket) => {
              const BucketIcon = bucket.icon;
              return (
                <article className="integration-bucket-card" key={bucket.title}>
                  <BucketIcon size={18} aria-hidden="true" />
                  <span>
                    <strong>{bucket.title}</strong>
                    <small>{bucket.detail}</small>
                  </span>
                  <div className="connector-chip-row" aria-label={`${bucket.title} connectors`}>
                    {bucket.connectors.map((connector) => (
                      <span className="connector-chip" key={connector}>
                        {connector}
                      </span>
                    ))}
                  </div>
                </article>
              );
            })}
          </div>
        </Panel>

        <Panel title="Setup status" icon={Settings2}>
          <div className="settings-stack">
            <div className={`integration-card ${integrationStatus?.composio?.configured ? "active" : ""}`}>
              <span>
                <strong>Composio API</strong>
                <small>
                  {integrationStatus?.composio?.configured
                    ? `Server setup is ready for ${integrationStatus.composio.serverName}; each teacher still connects their own provider account.`
                    : "Set COMPOSIO_API_KEY before creating the ClassLoop MCP config."}
                </small>
              </span>
            </div>
            <div
              className={`integration-card ${integrationStatus?.email?.configured ? "active" : ""}`}
              data-testid="email-delivery-status"
            >
              <span>
                <strong>Email delivery (not Composio)</strong>
                <small>
                  {integrationStatus?.email?.configured
                    ? `${integrationStatus.email.provider} is configured server-side. The sender address stays private.`
                    : "Configure CLASSLOOP_GMAIL_* or CLASSLOOP_SMTP_* server variables for recap email delivery."}
                </small>
              </span>
            </div>
            <div className={`integration-card ${integrationStatus?.composio?.mcpConfigIdConfigured ? "active" : ""}`}>
              <span>
                <strong>MCP config id</strong>
                <small>
                  {integrationStatus?.composio?.mcpConfigIdConfigured
                    ? "COMPOSIO_CLASSLOOP_MCP_CONFIG_ID is present."
                    : "Run npm run mcp:setup:composio -- --apply after adding auth config ids."}
                </small>
              </span>
            </div>
            <div className="integration-card">
              <span>
                <strong>Server auth configurations</strong>
                <small>{serverConfiguredToolkitCount}/{composioToolkits.length} connector auth configs are present.</small>
                <small>Auth configuration only enables the Connect button; it is not a teacher connection.</small>
              </span>
            </div>
            <div className={`integration-card ${connectedToolkitCount > 0 ? "active" : ""}`}>
              <span>
                <strong>Teacher OAuth</strong>
                <small>
                  {connectionMessage ||
                    `${connectedToolkitCount} provider account${connectedToolkitCount === 1 ? "" : "s"} connected for ${auth.email}.`}
                </small>
              </span>
              <button
                className="ghost-button"
                type="button"
                onClick={() => setConnectionRefreshNonce((current) => current + 1)}
              >
                Refresh connections
              </button>
            </div>
            <div className={`integration-card ${integrationStatus?.localMcp?.available ? "active" : ""}`}>
              <span>
                <strong>Local ClassLoop MCP</strong>
                <small>
                  {integrationStatus?.localMcp?.available
                    ? `${localMcpToolCount} tools over ${integrationStatus.localMcp.transport}; redaction defaults to ${integrationStatus.localMcp.redactionDefault}.`
                    : "Build the local MCP server with npm run build:mcp."}
                </small>
              </span>
            </div>
            {integrationStatusMessage && (
              <div className="settings-message danger" role="alert" data-testid="integration-page-status">
                <span>{integrationStatusMessage}</span>
                <button
                  className="text-button"
                  type="button"
                  onClick={() => setConnectionRefreshNonce((current) => current + 1)}
                >
                  Try again
                </button>
              </div>
            )}
            {!integrationStatus && !integrationStatusMessage && (
              <p className="settings-message" role="status" data-testid="integration-page-status">
                Loading integration status…
              </p>
            )}
          </div>
        </Panel>
      </section>

      {activeToolkit && (
        <IntegrationImportWizard
          key={activeToolkit.id}
          toolkit={activeToolkit}
          connection={connectionsById[activeToolkit.id]}
          authEmail={auth.email}
          queryField={
            integrationQueryField(activeToolkit)
              ? {
                  ...integrationQueryField(activeToolkit)!,
                  required: ["googledocs", "googlesheets", "googleforms"].includes(activeToolkit.id),
                }
              : undefined
          }
          connecting={connectingIds.includes(activeToolkit.id)}
          onConnect={() => handleConnect(activeToolkit)}
          onRefresh={() => setConnectionRefreshNonce((current) => current + 1)}
          onClose={() => setActiveToolkitId("")}
          onManualImport={onManualImport}
          onPrepared={onPreparedImport}
        />
      )}

      {groupedToolkits.map((group) => (
        <Panel title={group.label} icon={Link2} key={group.priority}>
          <div className="integration-workflow-grid" data-testid="integration-catalog">
            {group.items.map((toolkit) => {
              const workflow = workflowForToolkit(toolkit);
              const WorkflowIcon = workflow.icon;
              const connection = connectionsById[toolkit.id];
              const isConnecting = connectingIds.includes(toolkit.id);
              const lifecycleLabel = integrationConnectionLabel(toolkit.authConfigured, connection, isConnecting);
              const isConnected = lifecycleLabel === "Connected";
              const actionMessage = actionMessagesById[toolkit.id];
              return (
                <article
                  className={`integration-workflow-card ${isConnected ? "active" : ""}`}
                  data-integration-id={toolkit.id}
                  key={toolkit.id}
                >
                  <div className="integration-workflow-card-header">
                    <span className="integration-workflow-icon">
                      <WorkflowIcon size={19} aria-hidden="true" />
                    </span>
                    <span>
                      <strong>{workflow.label}</strong>
                      <small>{toolkit.category ?? "ClassLoop connector"}</small>
                    </span>
                    <span className={isConnected ? "status-pill complete" : "status-pill"}>
                      {lifecycleLabel}
                    </span>
                  </div>
                  <p>{workflow.summary}</p>
                  <div className="integration-workflow-detail">
                    {workflow.importUse && (
                      <span>
                        <strong>Import</strong>
                        <small>{workflow.importUse}</small>
                      </span>
                    )}
                    {workflow.followUpUse && (
                      <span>
                        <strong>Follow-up</strong>
                        <small>{workflow.followUpUse}</small>
                      </span>
                    )}
                  </div>
                  <div className="connector-chip-row">
                    {workflow.unlocks.map((unlock) => (
                      <span className="connector-chip" key={unlock}>
                        {unlock}
                      </span>
                    ))}
                  </div>
                  <div className="integration-workflow-footer">
                    <small>
                      {toolkit.authConfigured
                        ? `Server setup ready · ${integrationModeLabel(toolkit.mode)} · ${toolkit.allowedTools.length} allowlisted tools; previews are read-only`
                        : `Set ${toolkit.authConfigEnv}`}
                    </small>
                    <button
                      className={isConnected ? "ghost-button" : "primary-button"}
                      type="button"
                      onClick={() => setActiveToolkitId(toolkit.id)}
                    >
                      {isConnected ? `Browse ${workflow.label}` : `Set up ${workflow.label}`}
                    </button>
                  </div>
                  <small className="integration-review-rule">{workflow.reviewRule}</small>
                  {actionMessage && (
                    <p className="settings-message" role="status">
                      {actionMessage}
                    </p>
                  )}
                </article>
              );
            })}
          </div>
        </Panel>
      ))}

      {integrationStatus?.composio && composioToolkits.length === 0 && (
        <Panel title="No Composio connector manifest loaded" icon={CircleAlert}>
          <p className="settings-message">The integration status endpoint responded, but no connector toolkit list was returned.</p>
        </Panel>
      )}
    </div>
  );
}

function hasOwnerWorkspaceData(workspace: Pick<CloudWorkspaceState, "sessions" | "personalMeetings" | "draft" | "classGroups" | "rosterTemplates">) {
  return (
    workspace.sessions.length > 0 ||
    workspace.personalMeetings.length > 0 ||
    Boolean(workspace.draft) ||
    workspace.classGroups.length > 0 ||
    workspace.rosterTemplates.length > 0
  );
}

// Null when the cloud copy holds none of these sessions: a no-op upload would still change the cloud version
// and make other devices see a false conflict.
function withoutCloudSessions(ids: Set<string>) {
  return (remote: Partial<CloudWorkspaceState>): Partial<CloudWorkspaceState> | null => {
    const touchesCloud = (remote.sessions ?? []).some((session) => ids.has(session.id)) || Boolean(remote.draft && ids.has(remote.draft.id));
    return touchesCloud
      ? {
          ...remote,
          sessions: (remote.sessions ?? []).filter((session) => !ids.has(session.id)),
          draft: remote.draft && ids.has(remote.draft.id) ? null : remote.draft ?? null,
        }
      : null;
  };
}

function SyncBillingPage({
  auth,
  billingProfile,
  setBillingProfile,
  currentState,
  applyCloudState,
  appendAudit,
  localAuthSecret,
}: {
  auth: AuthSession;
  billingProfile: BillingProfile;
  setBillingProfile: (profile: BillingProfile) => void;
  currentState: () => OwnerWorkspaceView;
  applyCloudState: (state: Partial<CloudWorkspaceState>) => Promise<void>;
  appendAudit: (action: string, detail: string, actor?: AuthSession | null) => void;
  localAuthSecret: LocalAuthSecret | null;
}) {
  const backendStatus = getBackendStatus();
  const [syncMessage, setSyncMessage] = useState("");
  const [billingMessage, setBillingMessage] = useState("");
  const [connectedEmail, setConnectedEmail] = useState("");
  const [cloudConfirmation, setCloudConfirmation] = useState<CloudConfirmationPrompt | null>(null);
  const [showCancellationSafety, setShowCancellationSafety] = useState(false);
  const [cancellationOpening, setCancellationOpening] = useState(false);
  const cancellationDialogRef = useModalFocus(cancellationOpening ? undefined : () => setShowCancellationSafety(false));
  const [paymentCheckRun, setPaymentCheckRun] = useState(0);
  const isDemoAccount = Boolean(auth.demo);
  const hasPaidAccess = isPaidPlan(billingProfile);
  const billingReturnStatus = getParam("billing");
  const demoBillingMessage =
    "Demo account upgrades are disabled. Create your own ClassLoop account to upgrade.";
  const stripeHandoffMessage = "Finish in the Stripe page that opened. ClassLoop checks your plan again when you return here.";

  useEffect(() => {
    let active = true;
    let inFlight = false;
    const refreshPlan = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const session = await getCloudSession();
        if (!active) return;
        const sessionEmail = normalizeEmail(session?.user.email ?? "");
        if (!session || sessionEmail !== normalizeEmail(auth.email)) {
          setConnectedEmail("");
          if (session && !isDemoAccount) {
            setSyncMessage(
              "The connected cloud account does not match this ClassLoop login. Sign out, then use the main ClassLoop sign-in page with the matching email.",
            );
          }
          return;
        }
        setConnectedEmail(sessionEmail);
        if (isDemoAccount) return;
        const profile = await getCloudProfile(auth.email);
        if (!active) return;
        const verifiedProfile = normalizeTrustedBillingProfile(profile.billingProfile);
        setBillingProfile(verifiedProfile);
        if (isPaidPlan(verifiedProfile)) {
          setBillingMessage((current) =>
            current === stripeHandoffMessage || current.startsWith("Opening Stripe") ? "" : current,
          );
        }
      } catch {
        // Keep the current plan: a network blip must not drop a verified Pro account to Free (login stays fail-closed).
        if (active) setSyncMessage("ClassLoop could not refresh your plan status. Check your connection and try again.");
      } finally {
        inFlight = false;
      }
    };
    void refreshPlan();
    // Desktop shells finish Stripe in the system browser, so re-check the plan when the teacher comes back.
    const onFocus = () => void refreshPlan();
    window.addEventListener("focus", onFocus);
    return () => {
      active = false;
      window.removeEventListener("focus", onFocus);
    };
  }, [auth.email, isDemoAccount, setBillingProfile]);

  useEffect(() => {
    if (isDemoAccount) return;
    if (billingReturnStatus === "canceled") {
      setBillingMessage("Checkout was canceled. Your plan was not changed.");
      return;
    }
    if (billingReturnStatus === "subscription-updated") {
      let active = true;
      let retryTimer: number | null = null;
      const verifyCancellation = async (attempt = 1) => {
        if (!active) return;
        setBillingMessage("Stripe received the cancellation. Checking the server-owned subscription status...");
        try {
          const profile = await getCloudProfile(auth.email);
          const verifiedProfile = normalizeTrustedBillingProfile(profile.billingProfile);
          if (!active) return;
          setBillingProfile(verifiedProfile);
          if (verifiedProfile.status === "canceling") {
            setBillingMessage(
              `Cancellation confirmed. Pro stays active through ${billingPeriodEndLabel(verifiedProfile.currentPeriodEnd)}, then this account automatically returns to Free.`,
            );
            return;
          }
          if (!isPaidPlan(verifiedProfile)) {
            setBillingMessage("Cancellation confirmed. Pro access has ended. The Free plan is active.");
            return;
          }
          if (attempt < 5) {
            setBillingMessage("Cancellation submitted. Waiting for Stripe to confirm the subscription status...");
            retryTimer = window.setTimeout(() => void verifyCancellation(attempt + 1), 1500);
            return;
          }
          setBillingMessage(
            "Stripe is still processing the cancellation. Pro remains unchanged until the verified subscription status updates.",
          );
        } catch (error) {
          if (!active) return;
          if (attempt < 5) {
            retryTimer = window.setTimeout(() => void verifyCancellation(attempt + 1), 1500);
            return;
          }
          setBillingMessage(error instanceof Error ? error.message : "Unable to verify the cancellation yet.");
        }
      };
      void verifyCancellation();
      return () => {
        active = false;
        if (retryTimer) window.clearTimeout(retryTimer);
      };
    }
    if (billingReturnStatus !== "success") return;

    let active = true;
    let retryTimer: number | null = null;

    const verifyPaidProfile = async (attempt = 1) => {
      if (!active) return;
      setBillingMessage("Payment complete. Checking your plan before Pro turns on...");
      try {
        const profile = await getCloudProfile(auth.email);
        const verifiedProfile = normalizeTrustedBillingProfile(profile.billingProfile);
        if (!active) return;
        setBillingProfile(verifiedProfile);
        if (isPaidPlan(verifiedProfile)) {
          setBillingMessage("Payment confirmed. Pro is active.");
          return;
        }
        if (attempt < 5) {
          setBillingMessage("Payment was submitted. Waiting for confirmation before Pro turns on...");
          retryTimer = window.setTimeout(() => void verifyPaidProfile(attempt + 1), 1500);
          return;
        }
        setBillingMessage(
          "Payment is still pending. ClassLoop will stay Free until Stripe confirms it. Use Check payment status instead of paying again.",
        );
      } catch (error) {
        if (!active) return;
        if (attempt < 5) {
          retryTimer = window.setTimeout(() => void verifyPaidProfile(attempt + 1), 1500);
          return;
        }
        setBillingMessage(error instanceof Error ? error.message : "Unable to verify the payment yet.");
      }
    };

    void verifyPaidProfile();
    return () => {
      active = false;
      if (retryTimer) window.clearTimeout(retryTimer);
    };
  }, [billingReturnStatus, isDemoAccount, paymentCheckRun, setBillingProfile]);

  const uploadCloud = async () => {
    if (!hasPaidAccess) {
      setSyncMessage(cloudSyncProMessage);
      return;
    }
    try {
      const local = toOwnerCloudWorkspaceState(currentState(), auth.email);
      if (
        !hasOwnerWorkspaceData(local) &&
        !window.confirm(
          "This device has no sessions, classes, or rosters for this account. Uploading replaces the cloud copy with an empty workspace. Continue?",
        )
      ) {
        setSyncMessage("Upload canceled. The cloud copy was not changed.");
        return;
      }
      let updatedAt: string | undefined;
      try {
        updatedAt = await putCloudWorkspaceState(auth.email, local, syncedCloudVersion(auth.email));
      } catch (error) {
        if (!isCloudConflictError(error)) throw error;
        const remote = await getCloudWorkspaceState<CloudWorkspaceState>(auth.email);
        if (
          !window.confirm(
            `The cloud copy${remote?.updatedAt ? ` saved ${new Date(remote.updatedAt).toLocaleString()}` : ""} may have changes this device has not downloaded. Replace it with this device's workspace? Choose Cancel, then Download cloud copy, to keep those changes.`,
          )
        ) {
          setSyncMessage("Upload canceled. Download the cloud copy first to keep changes from other devices.");
          return;
        }
        updatedAt = await putCloudWorkspaceState(auth.email, local, remote?.updatedAt);
      }
      rememberSyncedCloudVersion(auth.email, updatedAt);
      setSyncMessage("Uploaded this account's workspace to cloud sync.");
      appendAudit("cloud_upload", "Uploaded this account's workspace to cloud sync.");
    } catch (error) {
      setSyncMessage(error instanceof Error ? error.message : "Cloud upload failed.");
    }
  };

  const downloadCloud = async () => {
    try {
      const snapshot = await getCloudWorkspaceState<CloudWorkspaceState>(auth.email);
      if (!snapshot) {
        setSyncMessage("No cloud workspace has been saved yet.");
        return;
      }
      if (
        hasOwnerWorkspaceData(toOwnerCloudWorkspaceState(currentState(), auth.email)) &&
        !window.confirm(
          `Replace this account's local workspace with the cloud copy${snapshot.updatedAt ? ` saved ${new Date(snapshot.updatedAt).toLocaleString()}` : ""}? Other local accounts and billing access stay on this device.`,
        )
      ) {
        setSyncMessage("Cloud download canceled. Local work was not changed.");
        return;
      }
      await applyCloudState(snapshot.state);
      rememberSyncedCloudVersion(auth.email, snapshot.updatedAt);
      setSyncMessage("Downloaded this account's cloud workspace to this device.");
      appendAudit("cloud_download", "Downloaded this account's workspace from cloud sync.");
    } catch (error) {
      setSyncMessage(error instanceof Error ? error.message : "Cloud download failed.");
    }
  };

  const startCheckout = async () => {
    try {
      if (isDemoAccount) {
        setBillingMessage(demoBillingMessage);
        return;
      }
      if (!backendStatus.stripePaymentLinkConfigured || !backendStatus.supabaseConfigured) {
        setBillingMessage("Online upgrades are unavailable right now. Try again later or contact ClassLoop support.");
        return;
      }
      setBillingMessage("Preparing your ClassLoop account for payment...");
      const checkout = await resolveStripeCheckoutIdentity(auth, localAuthSecret);
      if (checkout.kind === "confirmation") {
        setCloudConfirmation(cloudConfirmationFromResult(checkout.result, auth.email, "checkout"));
        setBillingMessage("Confirm your email before checkout continues.");
        return;
      }
      if (checkout.kind === "error") throw new Error(checkout.message);
      const profile = await getCloudProfile(auth.email);
      const verifiedProfile = normalizeTrustedBillingProfile(profile.billingProfile);
      setBillingProfile(verifiedProfile);
      if (isPaidPlan(verifiedProfile)) {
        setBillingMessage("Pro is already active for this account.");
        return;
      }
      setConnectedEmail(checkout.identity.email);
      appendAudit("cloud_connect", `Prepared payment account for ${checkout.identity.email}.`);
      setBillingMessage("Opening Stripe Payment Link. Pro turns on after payment is confirmed.");
      openStripePaymentLink(checkout.identity);
    } catch (error) {
      setBillingMessage(error instanceof Error ? error.message : "Online payment is not available right now.");
    }
  };

  // The server picks the portal flow: cancellation for a paid subscription, payment update for a past-due one.
  const openBillingPortal = async (openingMessage: string) => {
    try {
      setCancellationOpening(true);
      setBillingMessage(openingMessage);
      const response = await cloudRequest<{ url?: unknown }>(
        "/api/billing/portal",
        { method: "POST" },
        auth.email,
      );
      if (!isStripeBillingPortalUrl(response.url)) {
        throw new Error("Stripe returned an invalid billing portal link.");
      }
      window.location.href = response.url;
      // Desktop shells open Stripe in the system browser and keep this page, so release the modal here.
      setShowCancellationSafety(false);
      setCancellationOpening(false);
      setBillingMessage(stripeHandoffMessage);
    } catch (error) {
      setCancellationOpening(false);
      setBillingMessage(error instanceof Error ? error.message : "Unable to open the Stripe billing portal.");
    }
  };

  const disconnect = async () => {
    let remoteSignOutFailed = false;
    try {
      await signOutCloud();
    } catch {
      remoteSignOutFailed = true;
    } finally {
      setConnectedEmail("");
      setSyncMessage(
        remoteSignOutFailed
          ? "Cloud sync disconnected on this device. The server could not be reached, but local cloud credentials were cleared."
          : "Cloud sync disconnected on this device.",
      );
    }
  };

  const hasStripeSubscription = isPaidPlan(billingProfile) && !isManualProBillingProfile(billingProfile);
  const hasIncludedProAccess = isPaidPlan(billingProfile) && isManualProBillingProfile(billingProfile);
  const cancellationScheduled = hasStripeSubscription && billingProfile.status === "canceling";
  // A failed renewal keeps the Stripe subscription; paying again through the Payment Link would start a second one.
  const paymentNeedsAttention =
    Boolean(billingProfile.customerId) &&
    !isManualProBillingProfile(billingProfile) &&
    ["past_due", "unpaid", "incomplete", "paused"].includes(billingProfile.status);

  return (
    <div className="page-stack">
      <section className="review-banner">
        <div>
          <span className="eyebrow">Account</span>
          <h2>Plan options.</h2>
        </div>
      </section>

      <section className="content-grid two-columns align-start">
        <Panel title="Cloud sync" icon={RefreshCw}>
            <div className="settings-stack">
              <div className={`integration-card ${connectedEmail ? "active" : ""}`}>
                <strong>
                  {connectedEmail
                    ? "Cloud sync connected"
                    : backendStatus.supabaseConfigured && !isDemoAccount
                      ? "Sign in to connect cloud sync"
                      : "Cloud sync unavailable"}
                </strong>
                <small>
                  {connectedEmail
                    ? hasPaidAccess
                      ? "Use the same ClassLoop account on desktop, browser, and phone."
                      : "Cloud sync is a Pro feature. Upgrade to Pro in Plan options to upload this device; you can still download an existing cloud copy."
                    : backendStatus.supabaseConfigured && !isDemoAccount
                      ? "Cloud login is available only from the main ClassLoop sign-in page. Sign out, then sign in with this account."
                      : "This workspace stays on this device."}
                </small>
              </div>
              {connectedEmail && <p className="settings-message success">Connected as {connectedEmail}</p>}
              <div className="settings-options-list">
                <details className="settings-options-panel">
                  <summary>
                    <span>
                      <strong>Cloud workspace</strong>
                      <small>Upload this device or pull the latest cloud copy.</small>
                    </span>
                    <ChevronDown size={18} aria-hidden="true" />
                  </summary>
                  <div className="settings-option-actions">
                    <button
                      className="settings-option-button"
                      type="button"
                      onClick={uploadCloud}
                      disabled={!connectedEmail || !hasPaidAccess}
                    >
                      <UploadCloud size={18} aria-hidden="true" />
                      <span>
                        <strong>Upload this device</strong>
                        <small>
                          {hasPaidAccess
                            ? "Replace the cloud workspace with this device."
                            : "Pro feature. Upgrade in Plan options to upload and sync this device."}
                        </small>
                      </span>
                      <ChevronRight size={16} aria-hidden="true" />
                    </button>
                    <button className="settings-option-button" type="button" onClick={downloadCloud} disabled={!connectedEmail}>
                      <Download size={18} aria-hidden="true" />
                      <span>
                        <strong>Download cloud copy</strong>
                        <small>Bring the cloud workspace onto this device.</small>
                      </span>
                      <ChevronRight size={16} aria-hidden="true" />
                    </button>
                    <button className="settings-option-button" type="button" onClick={disconnect} disabled={!connectedEmail}>
                      <LogOut size={18} aria-hidden="true" />
                      <span>
                        <strong>Disconnect cloud sync</strong>
                        <small>Sign out of cloud sync on this device only.</small>
                      </span>
                      <ChevronRight size={16} aria-hidden="true" />
                    </button>
                  </div>
                </details>
              </div>
              {syncMessage && <p className="settings-message">{syncMessage}</p>}
            </div>
          </Panel>

        <Panel title="Plan options" icon={ShieldCheck}>
          {isDemoAccount ? (
            <div className="integration-card" role="status">
              <span>
                <strong>Demo account</strong>
                <small>{demoBillingMessage}</small>
              </span>
            </div>
          ) : cancellationScheduled ? (
            <div className="settings-stack">
              <button className="ghost-button full" type="button" disabled>
                <ShieldCheck size={17} />
                Cancellation scheduled
              </button>
              <small>
                Pro stays active through {billingPeriodEndLabel(billingProfile.currentPeriodEnd)}, then ClassLoop returns this account to Free.
              </small>
            </div>
          ) : hasStripeSubscription ? (
            <div className="settings-stack">
              <button className="ghost-button full" type="button" onClick={() => setShowCancellationSafety(true)}>
                <LogOut size={17} />
                Unsubscribe
              </button>
              <small>Stripe will show the cancellation date and ask you to confirm before changing the subscription.</small>
            </div>
          ) : hasIncludedProAccess ? (
            <div className="settings-stack">
              <button className="ghost-button full" type="button" disabled>
                <ShieldCheck size={17} />
                Pro access included
              </button>
              <small>This account has included Pro access and no Stripe subscription to cancel.</small>
            </div>
          ) : billingReturnStatus === "success" ? (
            <div className="settings-stack">
              <button className="primary-button full" type="button" onClick={() => setPaymentCheckRun((run) => run + 1)}>
                <RefreshCw size={17} />
                Check payment status
              </button>
              <small>Stripe is confirming your payment. Check again instead of paying a second time.</small>
            </div>
          ) : paymentNeedsAttention ? (
            <div className="settings-stack">
              <button
                className="primary-button full"
                type="button"
                onClick={() => void openBillingPortal("Opening Stripe to update your payment method...")}
                disabled={cancellationOpening}
              >
                <ShieldCheck size={17} />
                Update payment in Stripe
              </button>
              <small>Your subscription payment did not go through. Update the payment method in Stripe to keep Pro.</small>
            </div>
          ) : (
            <div className="settings-stack">
              <button className="primary-button full" type="button" onClick={() => void startCheckout()}>
                <ShieldCheck size={17} />
                Upgrade to Pro
              </button>
            </div>
          )}
          <div className="integration-card plan-card">
            <span>
              <strong>Current account</strong>
              <small>
                {billingProfileLabel(billingProfile)}
              </small>
            </span>
          </div>
          {billingMessage && <p className="settings-message" role="status">{billingMessage}</p>}
        </Panel>
      </section>

      {showCancellationSafety && createPortal(
        <div
          ref={cancellationDialogRef}
          tabIndex={-1}
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="subscription-cancellation-title"
        >
          <section className="password-reset-modal">
            <div className="modal-header">
              <div>
                <span className="eyebrow">Subscription safety check</span>
                <h2 id="subscription-cancellation-title">Review subscription cancellation.</h2>
                <p>No subscription change happens until you review and confirm it on Stripe.</p>
              </div>
              <button
                type="button"
                className="icon-button"
                onClick={() => setShowCancellationSafety(false)}
                aria-label="Keep Pro and close cancellation review"
                disabled={cancellationOpening}
              >
                <X size={18} />
              </button>
            </div>
            <div className="settings-stack">
              <div className="integration-card">
                <span>
                  <strong>Paid-through access is protected</strong>
                  <small>Pro stays active until Stripe's cancellation date. ClassLoop does not remove paid access early.</small>
                </span>
              </div>
              <div className="integration-card">
                <span>
                  <strong>Your ClassLoop workspace stays intact</strong>
                  <small>When paid access ends, ClassLoop returns this account to Free. Sessions and local records are not deleted.</small>
                </span>
              </div>
              <p className="settings-message">
                Stripe will show the cancellation date, terms, and a final confirmation screen. You can leave Stripe without confirming to keep Pro unchanged.
              </p>
            </div>
            <div className="modal-actions">
              <button
                className="ghost-button"
                type="button"
                onClick={() => setShowCancellationSafety(false)}
                disabled={cancellationOpening}
              >
                Keep Pro
              </button>
              <button
                className="primary-button"
                type="button"
                onClick={() => void openBillingPortal("Opening Stripe subscription cancellation...")}
                disabled={cancellationOpening}
              >
                {cancellationOpening ? "Opening Stripe..." : "Continue to Stripe"}
              </button>
            </div>
          </section>
        </div>,
        document.body,
      )}

      {cloudConfirmation && (
        <CloudEmailConfirmationOverlay
          prompt={cloudConfirmation}
          actionLabel="Try checkout again"
          onClose={() => setCloudConfirmation(null)}
          onAction={() => {
            setCloudConfirmation(null);
            void startCheckout();
          }}
          onResend={() => resendCloudConfirmation(cloudConfirmation.email, cloudConfirmation.redirectUrl)}
        />
      )}
    </div>
  );
}

function ImportSession({
  ownerEmail,
  setDraft,
  confirmReplaceDraft,
  onDraftCreated,
  onUseDemo,
  recordingConsentRequired,
  rosterTemplates,
  classGroups,
  canCreateSession,
  canUseLiveCapture,
  dailySessionsUsed,
  planName,
  classTemplateCopyUrl,
  initialFormState,
  onFormStateChange,
  pendingIntegrationImport,
  onClearPendingIntegrationImport,
  integrationImportReceipts,
  onIntegrationImportApplied,
}: {
  ownerEmail: string;
  setDraft: (session: Session) => void;
  confirmReplaceDraft: () => boolean;
  onDraftCreated: (session: Session) => void;
  onUseDemo: () => void;
  recordingConsentRequired: boolean;
  rosterTemplates: RosterTemplate[];
  classGroups: ClassGroup[];
  canCreateSession: boolean;
  canUseLiveCapture: boolean;
  dailySessionsUsed: number;
  planName: string;
  classTemplateCopyUrl?: string;
  initialFormState: ImportFormState;
  onFormStateChange: (state: ImportFormState) => void;
  pendingIntegrationImport: PreparedIntegrationImport | null;
  onClearPendingIntegrationImport: () => void;
  integrationImportReceipts: IntegrationImportReceipt[];
  onIntegrationImportApplied: (receipt: IntegrationImportReceipt) => void;
}) {
  const [title, setTitle] = useState(initialFormState.title);
  const [template, setTemplate] = useState<SessionType>(initialFormState.template);
  const [transcript, setTranscript] = useState(initialFormState.transcript);
  const [notes, setNotes] = useState(initialFormState.notes);
  const [roster, setRoster] = useState(initialFormState.roster);
  const [resources, setResources] = useState(initialFormState.resources);
  const [fileName, setFileName] = useState("");
  const [templateDetails, setTemplateDetails] = useState<Record<string, string>>(initialFormState.templateDetails);
  const [integrationStatus, setIntegrationStatus] = useState<IntegrationStatus | null>(null);
  const [integrationConnectionsById, setIntegrationConnectionsById] = useState<
    Record<string, IntegrationConnection>
  >({});
  const [integrationStatusMessage, setIntegrationStatusMessage] = useState("");
  const [integrationActionMessage, setIntegrationActionMessage] = useState("");
  const [captureMode, setCaptureMode] = useState<SessionCaptureMode>("transcript");
  const [captureStatus, setCaptureStatus] = useState<"idle" | "recording" | "stopped">("idle");
  const [captureMessage, setCaptureMessage] = useState("");
  const [planMessage, setPlanMessage] = useState("");
  const [recordedSeconds, setRecordedSeconds] = useState(0);
  const [recordedAudioUrl, setRecordedAudioUrl] = useState("");
  const [recordedAudioLabel, setRecordedAudioLabel] = useState("");
  const [structuredTranscript, setStructuredTranscript] = useState<StructuredTranscript | undefined>();
  const [whisperStatus, setWhisperStatus] = useState("");
  const [showMeetingHelp, setShowMeetingHelp] = useState(false);
  const [transcriptionAvailable, setTranscriptionAvailable] = useState(true);
  const [recordingConsent, setRecordingConsent] = useState(!recordingConsentRequired);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<BlobPart[]>([]);
  const speechRecognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const captureTimerRef = useRef<number | null>(null);
  const captureStartedAtRef = useRef<number | null>(null);
  const liveSegmentCountRef = useRef(0);
  const activeTemplateFields = templateDetailFields[template];
  const integrationToolkits = integrationStatus?.composio?.toolkits ?? [];
  const composioConfigured = Boolean(integrationStatus?.composio?.configured);
  const zoomToolkit = integrationToolkits.find((toolkit) => toolkit.id === "zoom");
  const calendarToolkit = integrationToolkits.find((toolkit) => toolkit.id === "googlecalendar");
  const classroomToolkit = integrationToolkits.find((toolkit) => toolkit.id === "google_classroom");
  const meetToolkit = integrationToolkits.find((toolkit) => toolkit.id === "googlemeet");
  const driveToolkit = integrationToolkits.find((toolkit) => toolkit.id === "googledrive");
  const docsToolkit = integrationToolkits.find((toolkit) => toolkit.id === "googledocs");
  const sheetsToolkit = integrationToolkits.find((toolkit) => toolkit.id === "googlesheets");
  const tasksToolkit = integrationToolkits.find((toolkit) => toolkit.id === "googletasks");
  const formsToolkit = integrationToolkits.find((toolkit) => toolkit.id === "googleforms");
  const connectorHasReadConnection = (toolkit?: ComposioToolkitStatus) =>
    Boolean(
      composioConfigured &&
        toolkit?.authConfigured &&
        toolkitHasReadCapability(toolkit) &&
        integrationConnectionsById[toolkit.id]?.connected,
    );
  const zoomConnectorReady = connectorHasReadConnection(zoomToolkit);
  const calendarConnectorReady = connectorHasReadConnection(calendarToolkit);
  const classroomConnectorReady = connectorHasReadConnection(classroomToolkit);
  const meetConnectorReady = connectorHasReadConnection(meetToolkit);
  const driveConnectorReady = connectorHasReadConnection(driveToolkit);
  const docsConnectorReady = connectorHasReadConnection(docsToolkit);
  const sheetsConnectorReady = connectorHasReadConnection(sheetsToolkit);
  const tasksConnectorReady = connectorHasReadConnection(tasksToolkit);
  const formsConnectorReady = connectorHasReadConnection(formsToolkit);
  const workspaceImportReady = driveConnectorReady || docsConnectorReady || sheetsConnectorReady;
  const matchingRosterTemplates = useMemo(
    () => rosterTemplates.filter((templateItem) => templateItem.sessionType === template),
    [rosterTemplates, template],
  );
  const [loadedRosterTemplateId, setLoadedRosterTemplateId] = useState("");
  const matchingClassGroups = useMemo(
    () => classGroups.filter((group) => group.defaultSessionType === template || !template),
    [classGroups, template],
  );
  const [loadedClassGroupId, setLoadedClassGroupId] = useState(initialFormState.loadedClassGroupId);
  const loadedTemplateRoster = rosterTemplates.find((templateItem) => templateItem.id === loadedRosterTemplateId);
  const loadedRosterStudents =
    classGroups.find((group) => group.id === loadedClassGroupId)?.students ?? loadedTemplateRoster?.students;
  // The name/email text drops revoked access, guardians and email-less students, so draft from the saved
  // students themselves while the teacher has not edited the preloaded text.
  const rosterStudentsForDraft =
    loadedRosterStudents && roster === formatRosterFromStudents(loadedRosterStudents) ? loadedRosterStudents : undefined;

  useEffect(() => {
    onFormStateChange({ title, transcript, notes, roster, resources, template, templateDetails, loadedClassGroupId });
  }, [loadedClassGroupId, notes, onFormStateChange, resources, roster, template, templateDetails, title, transcript]);
  // Speaker parsing walks every transcript line, so keep typing responsive on long pastes.
  const deferredTranscript = useDeferredValue(transcript);
  const transcriptSpeakerCount = useMemo(
    () => (deferredTranscript.trim() ? extractTranscriptSpeakers(deferredTranscript).length : 0),
    [deferredTranscript],
  );
  const transcriptFormatWarning =
    deferredTranscript.trim().length > 80 && transcriptSpeakerCount === 0
      ? "No speaker labels were detected. ClassLoop can still draft from the roster, notes, and transcript text, but review matching before publishing."
      : "";
  const hasSessionContext = Boolean(transcript.trim() || notes.trim() || Object.values(templateDetails).some((value) => value.trim()));
  const importPreflightWarnings = [
    !hasSessionContext ? "Add transcript text, meeting notes, or template details before generating a draft." : "",
    !roster.trim()
      ? "No roster is loaded yet. ClassLoop can estimate speaker names, but you will still need to confirm the roster and add student emails before publishing."
      : "",
  ].filter(Boolean);
  const malformedResourceLineCount = useMemo(
    () =>
      resources
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !/https?:\/\/[^\s)]+/i.test(line)).length,
    [resources],
  );
  const resourceFormatWarning = malformedResourceLineCount
    ? String(malformedResourceLineCount) +
      " resource " +
      (malformedResourceLineCount === 1 ? "line needs" : "lines need") +
      " http:// or https://. ClassLoop will ignore malformed links until corrected."
    : "";

  useEffect(() => {
    if (!internalIntegrationUiEnabled) {
      setIntegrationStatus(null);
      setIntegrationConnectionsById({});
      setIntegrationStatusMessage("");
      return;
    }
    let active = true;
    setIntegrationConnectionsById({});
    apiJson<IntegrationStatus>("/api/integrations/status")
      .then(async (status) => {
        if (!active) return;
        setIntegrationStatus(status);
        setIntegrationStatusMessage("");
        try {
          const response = await cloudRequest<IntegrationConnectionsResponse>(
            "/api/integrations/connections",
            {},
            ownerEmail,
          );
          if (!active) return;
          const connections = Array.isArray(response.connections) ? response.connections : [];
          setIntegrationConnectionsById(
            connections.reduce<Record<string, IntegrationConnection>>(
              (byId, connection) => ({ ...byId, [connection.integrationId]: connection }),
              {},
            ),
          );
        } catch (error) {
          if (!active) return;
          setIntegrationConnectionsById({});
          setIntegrationStatusMessage(integrationCloudGuidance(error, { email: ownerEmail }));
        }
      })
      .catch((error) => {
        if (!active) return;
        setIntegrationStatus(null);
        setIntegrationStatusMessage(error instanceof Error ? error.message : "Unable to load connector status.");
      });
    return () => {
      active = false;
    };
  }, [ownerEmail]);


  useEffect(() => {
    const matchingTemplate = rosterTemplates.find((templateItem) => templateItem.sessionType === template);
    if (!matchingTemplate) {
      setLoadedRosterTemplateId("");
      return;
    }
    const templateRoster = formatRosterFromStudents(matchingTemplate.students);
    // Also re-link on return to the page, so a preloaded roster still drafts from the saved students.
    if (!roster.trim() || roster === templateRoster) {
      setRoster(templateRoster);
      setLoadedRosterTemplateId(matchingTemplate.id);
    }
  }, [rosterTemplates, template]);

  const stopCapture = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }
    mediaRecorderRef.current = null;
    const recognition = speechRecognitionRef.current;
    speechRecognitionRef.current = null;
    recognition?.stop();
    mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    mediaStreamRef.current = null;
    if (captureTimerRef.current) window.clearInterval(captureTimerRef.current);
    captureTimerRef.current = null;

    const duration = captureStartedAtRef.current
      ? Math.max(1, Math.round((Date.now() - captureStartedAtRef.current) / 1000))
      : recordedSeconds;
    captureStartedAtRef.current = null;
    setRecordedSeconds(duration);
    setCaptureStatus("stopped");
    setCaptureMessage(
      `${captureModeLabels[captureMode]} stopped${transcriptionAvailable ? "." : ". Add notes if the browser did not create a live transcript."}`,
    );
  };
  // Track "ended" handlers outlive the render that started capture, so they call the latest stopCapture.
  const stopCaptureRef = useRef(stopCapture);
  stopCaptureRef.current = stopCapture;

  const startSpeechRecognition = () => {
    const SpeechRecognitionCtor = getSpeechRecognitionConstructor();
    if (!SpeechRecognitionCtor) {
      setTranscriptionAvailable(false);
      setCaptureMessage("Capture is active, but live transcription is not available in this browser. Paste a platform transcript or add notes before generating.");
      return;
    }

    const recognition = new SpeechRecognitionCtor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = "en-US";
    recognition.onresult = (event) => {
      let finalText = "";
      for (let index = event.resultIndex ?? 0; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (result?.isFinal && result[0]?.transcript) {
          finalText = appendCapturedText(finalText, result[0].transcript);
        }
      }
      if (finalText) {
        liveSegmentCountRef.current += 1;
        rapidEnds = 0;
        const speakerLabel = liveCaptureSpeakerLabel(liveSegmentCountRef.current);
        setTranscript((current) => appendCapturedText(current, `${speakerLabel}: ${finalText}`));
      }
    };
    const pauseTranscription = () => {
      if (speechRecognitionRef.current === recognition) speechRecognitionRef.current = null;
      setTranscriptionAvailable(false);
      setCaptureMessage("Capture is active, but transcription paused. Add short notes or paste the meeting transcript before generating.");
    };
    let startedAt = Date.now();
    let rapidEnds = 0;
    recognition.onerror = (event) => {
      // no-speech, network and aborted only end this listening session; onend restarts it.
      if (["not-allowed", "service-not-allowed", "audio-capture"].includes(event?.error ?? "")) pauseTranscription();
    };
    recognition.onend = () => {
      // Chrome ends continuous recognition after silence or a network blip; keep listening until Stop.
      // stopCapture and unmount clear the ref before stop(), so this never restarts a finished capture.
      if (speechRecognitionRef.current !== recognition) return;
      rapidEnds = Date.now() - startedAt < 1000 ? rapidEnds + 1 : 0;
      if (rapidEnds >= 3) {
        pauseTranscription();
        return;
      }
      try {
        startedAt = Date.now();
        recognition.start();
      } catch {
        pauseTranscription();
      }
    };
    recognition.start();
    speechRecognitionRef.current = recognition;
    setTranscriptionAvailable(true);
  };

  const meetingCaptureUnsupportedMessage = "This browser cannot capture a meeting tab. Paste or upload the platform transcript.";
  // The desktop shells have no tab picker or speech recognition backend, so capture there would record nothing useful.
  const meetingCaptureInDesktopShell = canUseDesktopStateApi();

  const startOnlineMeetingCapture = async () => {
    const mode: SessionCaptureMode = "online_meeting";
    if (!canUseLiveCapture) {
      setPlanMessage("Online meeting capture is a Pro feature. Upgrade to Pro to unlock it.");
      return;
    }
    if (recordingConsentRequired && !recordingConsent) {
      setCaptureMessage("Confirm recording/capture permission before starting.");
      return;
    }
    // No microphone fallback: recording the room is the removed in-person capture mode.
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setCaptureMessage(meetingCaptureUnsupportedMessage);
      return;
    }
    if (captureStatus === "recording") stopCapture();
    setCaptureMode(mode);
    setCaptureMessage("");
    setStructuredTranscript(undefined);
    liveSegmentCountRef.current = 0;

    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      const startedMessage =
        stream.getAudioTracks().length > 0
          ? "Online meeting capture is running and recording the shared audio for local playback. Live text comes from this device's microphone, so paste the platform transcript after class for student speech."
          : "Online meeting capture is running, but no meeting audio track was shared. Live text comes from this device's microphone only; paste the platform transcript after class for student speech.";

      // Track the acquired source before constructing dependent resources so
      // every later failure path can release camera/microphone/screen tracks.
      mediaStreamRef.current = stream;
      // The browser's own "Stop sharing" ends the tracks; finish the capture instead of showing Recording forever.
      // onended rather than addEventListener so simple track mocks keep working.
      stream.getTracks().forEach((track) => {
        track.onended = () => {
          if (mediaStreamRef.current === stream) stopCaptureRef.current();
        };
      });
      if (recordedAudioUrl) {
        setRecordedAudioUrl("");
        setRecordedAudioLabel("");
      }
      recordedChunksRef.current = [];
      const audioTracks = stream.getAudioTracks();
      // Without shared audio there is nothing to record; an audio recorder on the screen video would fail or buffer video.
      if (typeof MediaRecorder !== "undefined" && audioTracks.length > 0) {
        const recorderStream = new MediaStream(audioTracks);
        const mimeType = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "";
        const recorder = new MediaRecorder(recorderStream, mimeType ? { mimeType } : undefined);
        recorder.ondataavailable = (event) => {
          if (event.data.size > 0) recordedChunksRef.current.push(event.data);
        };
        const recorderStartedAt = Date.now();
        recorder.onstop = () => {
          if (!recordedChunksRef.current.length) return;
          const blob = new Blob(recordedChunksRef.current, { type: recorder.mimeType || "audio/webm" });
          const nextUrl = URL.createObjectURL(blob);
          setRecordedAudioUrl(nextUrl);
          setRecordedAudioLabel(
            `${captureModeLabels[mode]} · ${Math.max(1, Math.round((Date.now() - recorderStartedAt) / 1000))}s`,
          );
        };
        mediaRecorderRef.current = recorder;
        recorder.start();
      }

      captureStartedAtRef.current = Date.now();
      setRecordedSeconds(0);
      setCaptureStatus("recording");
      setCaptureMessage(startedMessage);

      captureTimerRef.current = window.setInterval(() => {
        if (captureStartedAtRef.current) {
          setRecordedSeconds(Math.max(1, Math.round((Date.now() - captureStartedAtRef.current) / 1000)));
        }
      }, 1000);

      startSpeechRecognition();
    } catch (error) {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // The recorder itself failed; the source tracks still need cleanup.
        }
      }
      mediaRecorderRef.current = null;
      const recognition = speechRecognitionRef.current;
      speechRecognitionRef.current = null;
      recognition?.stop();
      mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
      if (captureTimerRef.current !== null) window.clearInterval(captureTimerRef.current);
      captureTimerRef.current = null;
      captureStartedAtRef.current = null;
      setCaptureStatus("idle");
      setCaptureMessage(
        error instanceof DOMException && error.name === "NotSupportedError"
          ? meetingCaptureUnsupportedMessage
          : "Capture permission was not granted, or this browser cannot capture that source. You can still paste or upload the transcript.",
      );
    }
  };

  useEffect(() => {
    return () => {
      // Detach the handlers first: after unmount onstop would create an object URL nobody revokes.
      const recorder = mediaRecorderRef.current;
      mediaRecorderRef.current = null;
      if (recorder) {
        recorder.onstop = null;
        recorder.ondataavailable = null;
        if (recorder.state !== "inactive") recorder.stop();
      }
      recordedChunksRef.current = [];
      const recognition = speechRecognitionRef.current;
      speechRecognitionRef.current = null;
      recognition?.stop();
      const stream = mediaStreamRef.current;
      mediaStreamRef.current = null;
      stream?.getTracks().forEach((track) => track.stop());
      if (captureTimerRef.current) window.clearInterval(captureTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!recordedAudioUrl) return;
    return () => URL.revokeObjectURL(recordedAudioUrl);
  }, [recordedAudioUrl]);

  const loadSample = () => {
    if (captureStatus === "recording") stopCapture();
    setTitle("Geometry Review: Similar Triangles + Algebra");
    setTemplate("Math review");
    setCaptureMode("transcript");
    setIntegrationActionMessage("");
    setTranscript(sampleTranscript);
    setStructuredTranscript(
      createStructuredTranscriptFromText(sampleTranscript, {
        title: "Geometry Review transcript",
        source: "paste",
      }),
    );
    setNotes(sampleNotes);
    setRoster(sampleRoster);
    setResources("https://example.com/similar-triangles-review");
    setTemplateDetails({
      practiceProblems: "Problems 7-12 on the similar triangles worksheet",
      focusSkills: "AA similarity, corresponding sides, proportions, and missing side lengths",
      commonMistakes: "Cross-multiplication order and matching the wrong sides",
    });
    onUseDemo();
  };

  const openConnectorSettings = (connectorLabel: string) => {
    setIntegrationActionMessage(`${connectorLabel} setup details live in Integrations.`);
    navigate("integrations");
  };

  const applyPendingIntegrationFields = () => {
    if (!pendingIntegrationImport) return;
    const nextForm = applyIntegrationDraftPatch(
      { title, transcript, notes, roster, resources },
      pendingIntegrationImport.patch,
      pendingIntegrationImport.decisions,
    );
    setTitle(nextForm.title);
    setTranscript(nextForm.transcript);
    setNotes(nextForm.notes);
    setRoster(nextForm.roster);
    setResources(nextForm.resources);
    if (nextForm.transcript !== transcript) {
      setStructuredTranscript(undefined);
      setFileName("");
    }
    const selectedFields = Object.entries(pendingIntegrationImport.decisions)
      .filter(([, decision]) => decision.include)
      .map(([field]) => field as IntegrationImportReceipt["selectedFields"][number]);
    onIntegrationImportApplied({
      id: pendingIntegrationImport.patch.receipt?.id ?? pendingIntegrationImport.patch.importId,
      integrationId: pendingIntegrationImport.patch.integrationId,
      providerLabel: pendingIntegrationImport.patch.providerLabel,
      sourceLabel: pendingIntegrationImport.patch.sourceLabel,
      selectedFields,
      importedAt:
        pendingIntegrationImport.patch.receipt?.importedAt ??
        new Date().toISOString(),
    });
    setIntegrationActionMessage(
      `${pendingIntegrationImport.patch.providerLabel} fields applied. Review and edit them before generating the draft.`,
    );
    onClearPendingIntegrationImport();
  };

  const handleFollowUpIntegrationAction = (
    connectorLabel: string,
    ready: boolean,
    emailDelivery = false,
  ) => {
    if (emailDelivery && ready) {
      setIntegrationActionMessage(
        "Generate and review the draft first; ClassLoop can then send the approved recap through the configured email sender.",
      );
      return;
    }
    openConnectorSettings(connectorLabel);
  };

  const handleTranscriptFile = async (file?: File) => {
    if (!file) return;
    if (captureStatus === "recording") stopCapture();
    setCaptureMode("transcript");
    setIntegrationActionMessage("");
    if (!isTextTranscriptFile(file)) {
      setWhisperStatus("Upload a .txt, .vtt, or .srt transcript. ClassLoop does not send recordings to a paid transcription service.");
      return;
    }
    // A rejected, empty or unreadable file leaves the transcript already pasted or captured in place.
    try {
      const text = await readTranscriptFileText(file);
      if (!text.trim()) {
        setCaptureMessage("");
        setWhisperStatus(`${file.name} is empty. Choose another transcript or paste transcript text.`);
        return;
      }
      setFileName(file.name);
      setStructuredTranscript(
        createStructuredTranscriptFromText(text, {
          title: `${title || file.name} transcript`,
          source: "file",
        }),
      );
      setCaptureMessage(`Loaded ${file.name}.`);
      setWhisperStatus("");
      setTranscript(text);
    } catch (error) {
      setCaptureMessage("");
      setWhisperStatus(
        file.size > transcriptFileMaxBytes && error instanceof Error
          ? error.message
          : `ClassLoop could not read ${file.name}. Choose a .txt, .vtt, or .srt file, or paste the transcript.`,
      );
    }
  };

  const generateDraft = () => {
    if (!hasSessionContext) {
      setPlanMessage("Add transcript text, meeting notes, or template details before generating a draft.");
      return;
    }
    const tooLargeMessage = transcriptTooLargeMessage(transcript);
    if (tooLargeMessage) {
      setPlanMessage(tooLargeMessage);
      return;
    }
    if (!canCreateSession) {
      setPlanMessage(
        `${planName} lets you generate 1 session per day. You have used ${Math.min(
          dailySessionsUsed,
          1,
        )}/1 today. Upgrade to Pro for unlimited sessions, or come back after midnight.`,
      );
      return;
    }
    if (!confirmReplaceDraft()) return;
    setPlanMessage("");
    // Generating mid-capture unmounts this page, so measure the running capture here.
    const captureSeconds = captureStartedAtRef.current
      ? Math.max(1, Math.round((Date.now() - captureStartedAtRef.current) / 1000))
      : recordedSeconds;
    const detailNotes = activeTemplateFields
      .map((field) => {
        const value = templateDetails[field.id]?.trim();
        return value ? `${field.label}: ${value}` : "";
      })
      .filter(Boolean)
      .join("\n");
    const captureNotes =
      captureMode === "transcript"
        ? ""
        : [
            `Capture method: ${captureModeLabels[captureMode]}.`,
            captureSeconds ? `Captured duration: ${captureSeconds} seconds.` : "",
            recordingConsent ? "Audio capture consent was confirmed before capture." : "",
            captureMode === "online_meeting"
              ? "Online meeting capture recorded shared tab/window audio for local playback only. Live text came from this device's microphone, so student speech needs the platform transcript."
              : "",
            transcriptionAvailable ? "Live transcript was added when available." : "No live transcript was available; teacher notes should guide the draft.",
          ]
            .filter(Boolean)
            .join("\n");
    const transcriptSource =
      captureMode !== "transcript"
        ? transcript.trim()
          ? "live_transcription"
          : "audio_recording"
        : fileName
          ? "file"
          : "paste";
    const session = {
      ...createGeneratedSession({
        title,
        template,
        transcript,
        notes: [notes, detailNotes, captureNotes].filter(Boolean).join("\n\n"),
        roster,
        rosterStudents: rosterStudentsForDraft,
        resources,
        captureMode,
        captureSourceLabel: captureModeLabels[captureMode],
        captureDurationSeconds: captureSeconds || undefined,
        transcriptSource,
        structuredTranscript:
          structuredTranscript ??
          createStructuredTranscriptFromText(transcript, {
            title: `${title || "Class session"} transcript`,
            source: transcriptSource,
            durationSeconds: captureSeconds || undefined,
          }),
      }),
      integrationImports: [...integrationImportReceipts],
    };
    const selectedGroup = classGroups.find((group) => group.id === loadedClassGroupId);
    setDraft({
      ...session,
      ownerEmail,
      classGroupId: selectedGroup?.id,
      classGroupName: selectedGroup?.name,
    });
    onDraftCreated(session);
    navigate("processing", { session: session.id });
  };

  const updateTemplateDetail = (id: string, value: string) => {
    setTemplateDetails((current) => ({ ...current, [id]: value }));
  };

  const useSavedRoster = (templateId: string) => {
    setLoadedRosterTemplateId(templateId);
    setLoadedClassGroupId("");
    const selectedTemplate = rosterTemplates.find((templateItem) => templateItem.id === templateId);
    if (selectedTemplate) {
      setRoster(formatRosterFromStudents(selectedTemplate.students));
    }
  };

  const useClassGroup = (groupId: string) => {
    setLoadedClassGroupId(groupId);
    setLoadedRosterTemplateId("");
    const selectedGroup = classGroups.find((group) => group.id === groupId);
    if (selectedGroup) {
      setTemplate(selectedGroup.defaultSessionType);
      setRoster(formatRosterFromStudents(selectedGroup.students));
    }
  };

  const chooseTemplate = (option: SessionType) => {
    setTemplate(option);
    setTemplateDetails({});
    const savedRoster = rosterTemplates.find((templateItem) => templateItem.sessionType === option);
    // Only replace an empty roster or one still equal to the saved roster preloaded earlier, never pasted text.
    const rosterIsReplaceable =
      !roster.trim() || Boolean(loadedTemplateRoster && roster === formatRosterFromStudents(loadedTemplateRoster.students));
    if (savedRoster && rosterIsReplaceable) {
      setRoster(formatRosterFromStudents(savedRoster.students));
      setLoadedRosterTemplateId(savedRoster.id);
      setLoadedClassGroupId("");
    } else {
      setLoadedRosterTemplateId("");
    }
  };

  const importConnectorRows = [
    {
      id: "zoom",
      icon: PlayCircle,
      title: "Zoom transcripts",
      detail: zoomConnectorReady
        ? "Connected. Preview real provider records in Integrations before importing anything."
        : "Connect this teacher's Zoom account in Integrations.",
      ready: zoomConnectorReady,
      buttonLabel: zoomConnectorReady ? "Preview records" : "Connect",
      onClick: () => openConnectorSettings("Zoom"),
    },
    {
      id: "googlemeet",
      icon: PlayCircle,
      title: "Google Meet transcripts",
      detail: meetConnectorReady
        ? "Connected. Preview real Meet records in Integrations."
        : "Connect this teacher's Google Meet account in Integrations.",
      ready: meetConnectorReady,
      buttonLabel: meetConnectorReady ? "Preview records" : "Connect",
      onClick: () => openConnectorSettings("Google Meet"),
    },
    {
      id: "google_classroom",
      icon: GraduationCap,
      title: "Classroom roster/resources",
      detail: classroomConnectorReady
        ? "Connected. Preview real Classroom records in Integrations."
        : "Connect this teacher's Google Classroom account in Integrations.",
      ready: classroomConnectorReady,
      buttonLabel: classroomConnectorReady ? "Preview records" : "Connect",
      onClick: () => openConnectorSettings("Google Classroom"),
    },
    {
      id: "google_workspace",
      icon: FileText,
      title: "Drive, Docs, or Sheets",
      detail: workspaceImportReady
        ? "Connected. Preview real Workspace records in Integrations."
        : "Connect a teacher-owned Drive, Docs, or Sheets account in Integrations.",
      ready: workspaceImportReady,
      buttonLabel: workspaceImportReady ? "Preview records" : "Connect",
      onClick: () => openConnectorSettings("Google Workspace"),
    },
  ];

  const postTranscriptIntegrationRows = [
    {
      id: "calendar",
      icon: CalendarDays,
      title: "Calendar context",
      detail: calendarConnectorReady ? "Connected; preview schedule records in Integrations." : "Connect Google Calendar for schedule context.",
      ready: calendarConnectorReady,
      connectorLabel: "Google Calendar",
    },
    {
      id: "email",
      icon: Mail,
      title: "Email reminder",
      detail: integrationStatus?.email?.configured
        ? "Ready through the configured email sender."
        : "Configure CLASSLOOP_GMAIL_* or CLASSLOOP_SMTP_* for approved recap delivery.",
      ready: Boolean(integrationStatus?.email?.configured),
      connectorLabel: "email delivery",
      emailDelivery: true,
    },
    {
      id: "classroom",
      icon: Send,
      title: "Classroom context",
      detail: classroomConnectorReady ? "Connected; preview course records in Integrations." : "Set up Google Classroom OAuth before connecting course context.",
      ready: classroomConnectorReady,
      connectorLabel: "Google Classroom",
      emailDelivery: false,
    },
    {
      id: "docs",
      icon: FileText,
      title: "Docs context",
      detail: docsConnectorReady ? "Connected; preview a selected document in Integrations." : "Connect Google Docs for document context.",
      ready: docsConnectorReady,
      connectorLabel: "Google Docs",
      emailDelivery: false,
    },
    {
      id: "sheets",
      icon: ClipboardCheck,
      title: "Sheets context",
      detail: sheetsConnectorReady ? "Connected; preview roster or tracker records in Integrations." : "Connect Google Sheets for tracker context.",
      ready: sheetsConnectorReady,
      connectorLabel: "Google Sheets",
      emailDelivery: false,
    },
    {
      id: "tasks",
      icon: ListChecks,
      title: "Tasks context",
      detail: tasksConnectorReady ? "Connected; preview teacher task records in Integrations." : "Connect Google Tasks for task context.",
      ready: tasksConnectorReady,
      connectorLabel: "Google Tasks",
      emailDelivery: false,
    },
    {
      id: "forms",
      icon: MessageSquare,
      title: "Forms context",
      detail: formsConnectorReady ? "Connected; preview form records in Integrations." : "Set up Google Forms OAuth before connecting response context.",
      ready: formsConnectorReady,
      connectorLabel: "Google Forms",
      emailDelivery: false,
    },
  ];

  return (
    <div className="page-stack">
      <section className="import-layout">
        <div className="import-main">
          <div className="section-heading">
            <span className="eyebrow">New class record</span>
            <h2>Import a transcript, notes, or both.</h2>
            <p>ClassLoop will draft your review page, then wait for your approval before students see anything.</p>
          </div>

          {pendingIntegrationImport && (
            <section
              className="pending-integration-import"
              role="region"
              aria-label={`${pendingIntegrationImport.patch.providerLabel} import ready`}
            >
              <div>
                <span className="eyebrow">Provider import ready</span>
                <h3>{pendingIntegrationImport.patch.sourceLabel}</h3>
                <p>
                  Choose whether to apply the reviewed {pendingIntegrationImport.patch.providerLabel} fields. Nothing has
                  changed in this form yet.
                </p>
              </div>
              <div className="connector-chip-row">
                {Object.entries(pendingIntegrationImport.decisions)
                  .filter(([, decision]) => decision.include)
                  .map(([field]) => (
                    <span className="connector-chip" key={field}>
                      {field}
                    </span>
                  ))}
              </div>
              <div className="button-row">
                <button className="primary-button" type="button" onClick={applyPendingIntegrationFields}>
                  <CheckCircle2 size={17} />
                  Apply selected fields
                </button>
                <button className="ghost-button" type="button" onClick={onClearPendingIntegrationImport}>
                  Discard import
                </button>
              </div>
            </section>
          )}

          {integrationImportReceipts.length > 0 && (
            <section
              className="integration-import-receipt"
              data-testid="integration-import-receipt"
              role="status"
            >
              <ShieldCheck size={19} />
              <span>
                <strong>
                  {integrationImportReceipts.length} provider import
                  {integrationImportReceipts.length === 1 ? "" : "s"} applied
                </strong>
                <small>
                  {integrationImportReceipts.map((receipt) => receipt.sourceLabel).join(" · ")} · Nothing was posted back
                  to any provider. Review the form before generating the draft.
                </small>
              </span>
            </section>
          )}

          <div className="form-grid">
            <label className="field wide">
              <span>Session title</span>
              <input value={title} onChange={(event) => setTitle(event.target.value)} />
            </label>
            <label className="field wide">
              <span>Session template</span>
              <select value={template} onChange={(event) => chooseTemplate(event.target.value as SessionType)}>
                {templateOptions.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
              <small className="field-helper">{templateDescriptions[template]}</small>
            </label>
            <p className="field-helper wide">
              Drafts use a pasted roster, a saved class roster, or a saved roster template. Import and manage external
              class data from the Classes or Rosters pages.
            </p>
            {(matchingRosterTemplates.length > 0 || matchingClassGroups.length > 0) && (
              <div className="saved-roster-row wide">
                {matchingClassGroups.length > 0 && (
                  <label className="field compact">
                    <span>Preload class roster</span>
                    <select value={loadedClassGroupId} onChange={(event) => useClassGroup(event.target.value)}>
                      <option value="">Choose a saved class</option>
                      {matchingClassGroups.map((group) => (
                        <option key={group.id} value={group.id}>
                          {group.name} · {group.students.length} students
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {matchingRosterTemplates.length > 0 && (
                  <label className="field compact">
                    <span>Preload saved roster</span>
                    <select value={loadedRosterTemplateId} onChange={(event) => useSavedRoster(event.target.value)}>
                      <option value="">Choose a saved roster</option>
                      {matchingRosterTemplates.map((templateItem) => (
                        <option key={templateItem.id} value={templateItem.id}>
                          {templateItem.name} · {templateItem.students.length} students
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            )}
            {activeTemplateFields.length > 0 && (
              <div className="template-detail-card wide">
                <div>
                  <strong>{template} details</strong>
                  <small>These optional fields shape the draft without adding extra review work later.</small>
                </div>
                <div className="template-detail-grid">
                  {activeTemplateFields.map((field) => (
                    <label key={field.id} className="field compact">
                      <span>{field.label}</span>
                      <textarea
                        value={templateDetails[field.id] ?? ""}
                        onChange={(event) => updateTemplateDetail(field.id, event.target.value)}
                        placeholder={field.placeholder}
                      />
                    </label>
                  ))}
                </div>
              </div>
            )}
            <div className="capture-panel wide">
              <div>
                <span className="eyebrow">Capture source</span>
                <h3>Use a transcript or meeting audio.</h3>
                <p>
                  Transcript paste/upload stays the most reliable path. Live capture is best-effort, consent-first, and keeps speaker matching in your hands.
                </p>
              </div>
              <div className="capture-mode-grid">
                <button
                  type="button"
                  className={captureMode === "transcript" ? "capture-mode-card active" : "capture-mode-card"}
                  onClick={() => {
                    if (captureStatus === "recording") stopCapture();
                    setCaptureMode("transcript");
                  }}
                >
                  <UploadCloud size={18} />
                  <strong>Transcript</strong>
                  <small>Upload or paste Zoom, Meet, text, VTT, or notes.</small>
                </button>
                <button
                  type="button"
                  className={[
                    "capture-mode-card",
                    captureMode === "online_meeting" ? "active" : "",
                    canUseLiveCapture ? "" : "locked",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  disabled={meetingCaptureInDesktopShell}
                  onClick={() => {
                    if (!canUseLiveCapture) {
                      setPlanMessage("Online meeting capture is available with Pro.");
                      return;
                    }
                    setCaptureMode("online_meeting");
                    setShowMeetingHelp(true);
                  }}
                >
                  <PlayCircle size={18} />
                  <strong>Online meeting</strong>
                  <small>
                    {meetingCaptureInDesktopShell
                      ? "Not available in the desktop app. Paste or upload the meeting transcript, or capture from ClassLoop on the web in Chrome or Edge."
                      : "Capture a tab or window with audio when the browser supports it."}
                  </small>
                  {!canUseLiveCapture && <small className="pro-lock-note">Pro only</small>}
                </button>
              </div>
              {(captureMode !== "transcript" || captureStatus === "recording") && (
                <div className="capture-controls">
                  <div>
                    <strong>
                      {captureStatus === "recording"
                          ? "Recording now"
                          : captureModeLabels[captureMode]}
                    </strong>
                    <small>
                      {captureStatus === "recording"
                        ? `${recordedSeconds}s captured`
                        : "Start capture when the call begins. If live text is incomplete, paste the platform transcript afterward."}
                    </small>
                  </div>
                  {recordingConsentRequired && (
                    <label className="capture-consent">
                      <input
                        type="checkbox"
                        checked={recordingConsent}
                        onChange={(event) => setRecordingConsent(event.target.checked)}
                      />
                      <span>I have permission to capture audio notes for this class session.</span>
                    </label>
                  )}
                  <div className="capture-buttons">
                    <button
                      type="button"
                      className="primary-button"
                      onClick={startOnlineMeetingCapture}
                      disabled={captureStatus === "recording" || (recordingConsentRequired && !recordingConsent)}
                    >
                      <Mic2 size={17} />
                      Start capture
                    </button>
                    <button
                      type="button"
                      className="ghost-button"
                      onClick={stopCapture}
                      disabled={captureStatus !== "recording"}
                    >
                      <CheckCircle2 size={17} />
                      Stop
                    </button>
                  </div>
                </div>
              )}
              {recordedAudioUrl && (
                <div className="recording-review">
                  <div>
                    <strong>Recording ready</strong>
                    <small>{recordedAudioLabel || `${captureModeLabels[captureMode]} captured`}</small>
                  </div>
                  <audio controls src={recordedAudioUrl} />
                  <small>Playback stays local. Live browser speech segments stay reviewable in the transcript box below.</small>
                </div>
              )}
              {captureMode !== "transcript" && (
                <div className="capture-guidance">
                  <CheckCircle2 size={17} />
                  <div>
                    <strong>No voiceprints are created.</strong>
                    <small>
                      ClassLoop labels live speech as unknown voice segments. After the draft is created, link each segment to a roster student,
                      add a new student, or leave it unassigned.
                    </small>
                  </div>
                </div>
              )}
              {captureMessage && <p className="capture-message">{captureMessage}</p>}
              {whisperStatus && <p className="capture-message">{whisperStatus}</p>}
            </div>
            {captureMode === "transcript" && (
              <>
                <label className="upload-zone wide">
                  <UploadCloud size={24} />
                  <strong>{fileName || "Upload a transcript"}</strong>
                  <small>Use a .txt, .vtt, or .srt export. Audio and video are never uploaded for paid transcription.</small>
                  <input
                    type="file"
                    accept=".txt,.vtt,.srt,text/plain,text/vtt"
                    onChange={(event) => {
                      const input = event.currentTarget;
                      // Clear the picker afterwards so the same file can be chosen again.
                      void handleTranscriptFile(input.files?.[0]).finally(() => {
                        input.value = "";
                      });
                    }}
                  />
                </label>
              </>
            )}
            {/* Shown in both modes: live capture text lands here and online mode can paste the platform transcript. */}
            <label className="field paste-field large-paste wide">
              <span>Paste transcript text</span>
              <textarea
                value={transcript}
                onChange={(event) => {
                  setTranscript(event.target.value);
                  setStructuredTranscript(undefined);
                  setFileName("");
                  setIntegrationActionMessage("");
                }}
                placeholder="Paste the raw transcript here..."
              />
            </label>
            {captureMode === "transcript" && (
              <>
                {internalIntegrationUiEnabled && (
                  <div className="capture-panel wide import-integration-panel" role="group" aria-label="Connect imports and follow-up integrations">
                  <div>
                    <span className="eyebrow">Connected imports</span>
                    <h3>Connect sources when you want provider previews.</h3>
                    <p>Manual paste and upload stay available even when no external connector is set up.</p>
                  </div>
                  <div className="import-connector-grid">
                    {importConnectorRows.map((connector) => {
                      const ConnectorIcon = connector.icon;
                      return (
                        <div className={`import-connector-row ${connector.ready ? "active" : ""}`} key={connector.id}>
                          <ConnectorIcon size={18} />
                          <span>
                            <strong>{connector.title}</strong>
                            <small>{connector.detail}</small>
                          </span>
                          <button type="button" className={connector.ready ? "ghost-button" : "primary-button"} onClick={connector.onClick}>
                            {connector.buttonLabel}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                  {integrationStatusMessage && <p className="settings-message">{integrationStatusMessage}</p>}
                  {transcript.trim() && (
                    <div className="post-transcript-actions" role="group" aria-label="Post-transcript integrations">
                      <div>
                        <strong>After the transcript is in</strong>
                        <small>Preview connected provider records in Integrations before using them as read-only context.</small>
                      </div>
                      <div className="import-connector-grid">
                        {postTranscriptIntegrationRows.map((connector) => {
                          const ConnectorIcon = connector.icon;
                          return (
                            <button
                              type="button"
                              className={`import-connector-row ${connector.ready ? "active" : ""}`}
                              onClick={() =>
                                handleFollowUpIntegrationAction(
                                  connector.connectorLabel,
                                  connector.ready,
                                  connector.emailDelivery ?? false,
                                )
                              }
                              key={connector.id}
                            >
                              <ConnectorIcon size={18} />
                              <span>
                                <strong>{connector.title}</strong>
                                <small>{connector.detail}</small>
                              </span>
                            </button>
                          );
                        })}
                      </div>
                      {integrationActionMessage && <p className="settings-message">{integrationActionMessage}</p>}
                    </div>
                  )}
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        <aside className="import-summary">
          <div className="summary-card">
            <span className="summary-icon">
              <Sparkles size={22} />
            </span>
            <h3>Draft will include</h3>
            <ul>
              <li>Clean teacher recap</li>
              <li>Homework and due dates</li>
              <li>Personal student reminders</li>
              <li>Attendance and quiet flags</li>
              <li>Student dashboard updates</li>
            </ul>
            <button className="text-button sample-link" onClick={loadSample}>
              <PlayCircle size={18} />
              Use geometry sample
            </button>
            {transcriptFormatWarning && (
              <p className="settings-message" role="status">
                {transcriptFormatWarning}
              </p>
            )}
            {resourceFormatWarning && (
              <p className="settings-message" role="status">
                {resourceFormatWarning}
              </p>
            )}
            {importPreflightWarnings.map((warning) => (
              <p key={warning} className="settings-message" role="status">
                {warning}
              </p>
            ))}
            <button className="primary-button full" onClick={generateDraft} disabled={!canCreateSession || !hasSessionContext}>
              <Wand2 size={18} />
              Generate draft
            </button>
            <TemplateLinkCard
              title="Google Docs class template"
              detail="Make a copy, fill in class context, roster notes, resources, questions, and due dates, then paste or upload the meeting record here."
              url={classTemplateCopyUrl}
            />
            {!canCreateSession && !planMessage && (
              <p className="settings-message">
                Free accounts can generate 1 session per day. This unlocks again after midnight, or you can upgrade to Pro.
              </p>
            )}
            {(planMessage || !canCreateSession) && (
              <>
                {planMessage && <p className="settings-message">{planMessage}</p>}
                <button className="ghost-button full" type="button" onClick={() => navigate("billing")}>
                  View plan options
                </button>
              </>
            )}
          </div>
          <div className="summary-input-card">
            <div className="summary-fields">
              <label className="field compact">
                <span>Meeting notes</span>
                <textarea
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  placeholder="Quick reminders, homework notes, absences"
                />
              </label>
              <label className="field compact">
                <span>Roster</span>
                <textarea
                  value={roster}
                  onChange={(event) => setRoster(event.target.value)}
                  placeholder="Name, email per line"
                />
              </label>
              <label className="field compact">
                <span>Resources</span>
                <textarea
                  value={resources}
                  onChange={(event) => setResources(event.target.value)}
                  placeholder="Paste links or resources"
                />
              </label>
            </div>
          </div>
        </aside>
      </section>
      {showMeetingHelp && (
        <MeetingCaptureHelpModal
          onClose={() => setShowMeetingHelp(false)}
          onStart={() => {
            setShowMeetingHelp(false);
            void startOnlineMeetingCapture();
          }}
        />
      )}
    </div>
  );
}

const processingSteps = [
  "Reading transcript and notes",
  "Finding participation signals",
  "Drafting student follow-ups",
  "Preparing teacher review",
];

function Processing({ draft }: { draft: Session | null }) {
  const [step, setStep] = useState(0);
  const steps = processingSteps;

  useEffect(() => {
    setStep(0);
    const timers = steps.map((_, index) => window.setTimeout(() => setStep(index), index * 520));
    return () => timers.forEach(window.clearTimeout);
  }, [draft?.id, steps]);

  useEffect(() => {
    if (step < steps.length - 1) return undefined;
    // Replace, not push, so browser Back from Review skips this transient page.
    const finish = window.setTimeout(
      () => window.location.replace(`${window.location.pathname}${window.location.search}#/review`),
      650,
    );
    return () => window.clearTimeout(finish);
  }, [step, steps.length]);

  return (
    <div className="processing-page">
      <div className="processing-core">
        <span className="processing-orbit">
          <Sparkles size={34} />
        </span>
        <span className="eyebrow">Draft in progress</span>
        <h2>{draft?.title ?? "Preparing draft"}</h2>
        <p>ClassLoop is turning the messy record into a teacher-editable follow-up loop.</p>
        <div className="processing-steps">
          {steps.map((item, index) => (
            <div key={item} className={index <= step ? "processing-step active" : "processing-step"}>
              <CheckCircle2 size={17} />
              <span>{item}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function ReviewDraft({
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

function RosterManager({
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

function ClassGroupsPage({
  groups,
  rosterTemplates,
  sessions,
  ownerEmail,
  onCreateFromTemplate,
  onCreateTemplateFromGroup,
  onCreateBlank,
  onUpdate,
  onDelete,
}: {
  groups: ClassGroup[];
  rosterTemplates: RosterTemplate[];
  sessions: Session[];
  ownerEmail: string;
  onCreateFromTemplate: (template: RosterTemplate) => void;
  onCreateTemplateFromGroup: (group: ClassGroup) => void;
  onCreateBlank: (group: ClassGroup) => void;
  onUpdate: (groupId: string, changes: Partial<ClassGroup>) => void;
  onDelete: (groupId: string) => void;
}) {
  const [activeGroupId, setActiveGroupId] = useState(groups[0]?.id ?? "");
  const activeGroup = groups.find((group) => group.id === activeGroupId) ?? groups[0];
  const groupSessions = activeGroup
    ? sessions.filter((session) => session.classGroupId === activeGroup.id || session.classGroupName === activeGroup.name)
    : [];

  useEffect(() => {
    if (groups.length && !groups.some((group) => group.id === activeGroupId)) setActiveGroupId(groups[0].id);
    if (!groups.length && activeGroupId) setActiveGroupId("");
  }, [activeGroupId, groups]);

  const createBlankClass = () => {
    const now = new Date().toISOString();
    const group: ClassGroup = {
      id: `class-group-${Date.now().toString(36)}`,
      ownerEmail,
      name: "New class",
      description: "",
      defaultSessionType: "General classroom",
      students: [],
      createdAt: now,
      updatedAt: now,
    };
    onCreateBlank(group);
    setActiveGroupId(group.id);
  };

  if (!groups.length) {
    return (
      <div className="page-stack class-group-page">
        <section className="review-banner">
          <div>
            <span className="eyebrow">Class manager</span>
            <h2>Keep each class roster ready for the next session.</h2>
            <p>Create a class manually or turn an existing saved roster into a reusable class group.</p>
          </div>
          <button className="primary-button" type="button" onClick={createBlankClass}>
            <UserPlus size={17} />
            Create class
          </button>
        </section>
        <section className={rosterTemplates.length > 0 ? "content-grid two-columns align-start" : "class-empty-center"}>
          <EmptyState
            icon={BookOpen}
            title="No classes yet"
            detail="Create a class here, then manage its roster from the Rosters tab."
            action="Create class"
            onAction={createBlankClass}
          />
          {rosterTemplates.length > 0 && (
            <Panel title="Start from a saved roster" icon={Users}>
              <div className="roster-template-list">
                {rosterTemplates.map((template) => (
                  <button key={template.id} className="roster-template-card" type="button" onClick={() => onCreateFromTemplate(template)}>
                    <strong>{template.name}</strong>
                    <span>{template.sessionType}</span>
                    <small>{template.students.length} students</small>
                  </button>
                ))}
              </div>
            </Panel>
          )}
        </section>
      </div>
    );
  }

  return (
    <div className="page-stack class-group-page">
      <section className="review-banner">
        <div>
          <span className="eyebrow">Class manager</span>
          <h2>Reusable classes and course rosters.</h2>
          <p>Use this page for class details and linked sessions. Edit student rosters from the Rosters tab.</p>
        </div>
        <button className="primary-button" type="button" onClick={createBlankClass}>
          <UserPlus size={17} />
          New class
        </button>
      </section>

      <section className="content-grid roster-template-layout align-start">
        <Panel title="Classes" icon={BookOpen}>
          <div className="roster-template-list">
            {groups.map((group) => (
              <button
                key={group.id}
                className={group.id === activeGroup.id ? "roster-template-card selected" : "roster-template-card"}
                type="button"
                onClick={() => setActiveGroupId(group.id)}
              >
                <strong>{group.name}</strong>
                <span>{group.defaultSessionType}</span>
                <small>{group.students.length} students</small>
              </button>
            ))}
          </div>
        </Panel>

        <Panel title="Class details" icon={Settings2}>
          <div className="roster-template-settings">
            <label className="field compact">
              <span>Class name</span>
              <input value={activeGroup.name} onChange={(event) => onUpdate(activeGroup.id, { name: event.target.value })} />
            </label>
            <label className="field compact">
              <span>Default template</span>
              <select
                value={activeGroup.defaultSessionType}
                onChange={(event) => onUpdate(activeGroup.id, { defaultSessionType: event.target.value as SessionType })}
              >
                {templateOptions.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </label>
            <label className="field compact class-description-field">
              <span>Description</span>
              <textarea
                value={activeGroup.description ?? ""}
                onChange={(event) => onUpdate(activeGroup.id, { description: event.target.value })}
                placeholder="Period, subject, room, norms, support notes, or context for this class"
              />
            </label>
            <div className="class-history-card">
              <strong>{activeGroup.students.length}</strong>
              <span>students in roster</span>
            </div>
            <div className="class-history-card">
              <strong>{groupSessions.length}</strong>
              <span>published sessions linked to this class</span>
            </div>
            <div className="roster-template-actions">
              <button className="ghost-button danger" type="button" onClick={() => onDelete(activeGroup.id)}>
                <Trash2 size={17} />
                Delete class
              </button>
              <button className="ghost-button" type="button" onClick={() => onCreateTemplateFromGroup(activeGroup)}>
                <Save size={17} />
                Add roster template
              </button>
              <button className="text-button" type="button" onClick={() => navigate("rosters")}>
                Manage roster
                <ChevronRight size={16} />
              </button>
            </div>
          </div>
          <div className="class-session-list">
            {groupSessions.length ? (
              groupSessions.slice(0, 8).map((session) => (
                <button
                  key={session.id}
                  className="class-session-row"
                  type="button"
                  onClick={() => navigate("report", { session: session.id })}
                >
                  <span>
                    <strong>{session.title}</strong>
                    <small>{formatDate(session.date)} · {session.followUps.length} follow-ups</small>
                  </span>
                  <ChevronRight size={16} />
                </button>
              ))
            ) : (
              <div className="inline-empty compact-empty">
                <span>
                  <BookOpen size={18} />
                </span>
                <div>
                  <strong>No linked sessions yet</strong>
                  <p>Create a session from this saved class to build class history here.</p>
                </div>
              </div>
            )}
          </div>
        </Panel>
      </section>
    </div>
  );
}

function RosterTemplatesPage({
  templates,
  classGroups,
  ownerEmail,
  onCreate,
  onUpdate,
  onDelete,
  onCreateClassGroup,
  onUpdateClassGroup,
}: {
  templates: RosterTemplate[];
  classGroups: ClassGroup[];
  ownerEmail: string;
  onCreate: (template: RosterTemplate) => void;
  onUpdate: (templateId: string, changes: Partial<RosterTemplate>) => void;
  onDelete: (templateId: string) => void;
  onCreateClassGroup: (template: RosterTemplate) => void;
  onUpdateClassGroup: (groupId: string, changes: Partial<ClassGroup>) => void;
}) {
  const [activeTemplateId, setActiveTemplateId] = useState(templates[0]?.id ?? "");
  const [activeClassGroupId, setActiveClassGroupId] = useState(classGroups[0]?.id ?? "");
  const csvInputRef = useRef<HTMLInputElement | null>(null);
  const [csvMessage, setCsvMessage] = useState("");
  const activeTemplate = templates.find((template) => template.id === activeTemplateId) ?? templates[0];
  const activeClassGroup = classGroups.find((group) => group.id === activeClassGroupId) ?? classGroups[0];
  const activeAttendance =
    activeTemplate?.students.reduce<Record<string, AttendanceStatus>>((acc, student) => {
      acc[student.id] = "present";
      return acc;
    }, {}) ?? {};
  const activeClassAttendance =
    activeClassGroup?.students.reduce<Record<string, AttendanceStatus>>((acc, student) => {
      acc[student.id] = "present";
      return acc;
    }, {}) ?? {};

  useEffect(() => {
    if (templates.length && !templates.some((template) => template.id === activeTemplateId)) {
      setActiveTemplateId(templates[0].id);
    }
    if (!templates.length && activeTemplateId) {
      setActiveTemplateId("");
    }
  }, [activeTemplateId, templates]);

  useEffect(() => {
    if (classGroups.length && !classGroups.some((group) => group.id === activeClassGroupId)) {
      setActiveClassGroupId(classGroups[0].id);
    }
    if (!classGroups.length && activeClassGroupId) {
      setActiveClassGroupId("");
    }
  }, [activeClassGroupId, classGroups]);

  const createTemplate = () => {
    const now = new Date().toISOString();
    const template: RosterTemplate = {
      id: `roster-template-${Date.now().toString(36)}`,
      ownerEmail,
      name: "New roster",
      sessionType: "General classroom",
      students: [],
      createdAt: now,
      updatedAt: now,
    };
    onCreate(template);
    setActiveTemplateId(template.id);
  };

  const importCsvIntoActiveTemplate = async (file?: File) => {
    if (!file || !activeTemplate) return;
    setCsvMessage("");
    try {
      const { students: importedStudents, skipped } = rosterStudentsFromCsv(await file.text());
      if (!importedStudents.length) {
        setCsvMessage("No students with valid names and email addresses were found in that CSV.");
        return;
      }
      const merged = mergeImportedRoster(activeTemplate.students, importedStudents);
      onUpdate(activeTemplate.id, { students: merged.students });
      setCsvMessage(csvImportMessage(file.name, merged.students.length, skipped, merged.removed));
    } catch {
      setCsvMessage(`ClassLoop could not read ${file.name}. Export it as a CSV and try again.`);
    } finally {
      if (csvInputRef.current) csvInputRef.current.value = "";
    }
  };

  if (!templates.length && !classGroups.length) {
    return (
      <div className="page-stack roster-template-page">
        <section className="review-banner">
          <div>
            <span className="eyebrow">Roster manager</span>
            <h2>Save rosters once, reuse them later.</h2>
            <p>Create a saved roster here, or create a class first and manage the class roster from this tab.</p>
          </div>
          <button className="primary-button" type="button" onClick={createTemplate}>
            <UserPlus size={17} />
            Create roster
          </button>
        </section>
        <EmptyState
          icon={Users}
          title="No saved rosters yet"
          detail="Publish your first session or create a roster here to reuse students across future lessons."
          action="Create roster"
          onAction={createTemplate}
        />
      </div>
    );
  }

  return (
    <div className="page-stack roster-template-page">
      <section className="review-banner">
        <div>
          <span className="eyebrow">Roster manager</span>
          <h2>Class and saved rosters.</h2>
          <p>Select a class roster at the top for day-to-day editing. Saved roster templates stay reusable for new sessions.</p>
        </div>
        <button className="primary-button" type="button" onClick={createTemplate}>
          <UserPlus size={17} />
          New saved roster
        </button>
      </section>

      {activeClassGroup && (
        <Panel title="Class roster" icon={BookOpen}>
          <div className="roster-class-selector">
            <label className="field compact">
              <span>Class</span>
              <select value={activeClassGroup.id} onChange={(event) => setActiveClassGroupId(event.target.value)}>
                {classGroups.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name} · {group.students.length} students
                  </option>
                ))}
              </select>
            </label>
            <div className="class-history-card">
              <strong>{activeClassGroup.students.length}</strong>
              <span>students in this class roster</span>
            </div>
            <button className="text-button" type="button" onClick={() => navigate("classes")}>
              Edit class details
              <ChevronRight size={16} />
            </button>
          </div>
          <RosterManager
            key={activeClassGroup.id}
            students={activeClassGroup.students}
            attendance={activeClassAttendance}
            studentAccountEmails={[]}
            sessionTitle={activeClassGroup.name}
            onStudentsChange={(students) => onUpdateClassGroup(activeClassGroup.id, { students })}
            onAttendanceChange={() => undefined}
            showAttendance={false}
            wrapPanel={false}
          />
        </Panel>
      )}

      {!templates.length && (
        <EmptyState
          icon={Users}
          title="No saved roster templates yet"
          detail="Your class roster is editable above. Add a saved roster template only when you want a reusable roster that is not tied to one class."
          action="Create saved roster"
          onAction={createTemplate}
        />
      )}

      {templates.length > 0 && (
      <section className="content-grid roster-template-layout align-start">
        <Panel title="Saved rosters" icon={Users}>
          <div className="roster-template-list">
            {templates.map((template) => (
              <button
                key={template.id}
                className={template.id === activeTemplate.id ? "roster-template-card selected" : "roster-template-card"}
                type="button"
                onClick={() => setActiveTemplateId(template.id)}
              >
                <strong>{template.name}</strong>
                <span>{template.sessionType}</span>
                <small>{template.students.length} students</small>
              </button>
            ))}
          </div>
        </Panel>

        <Panel title="Roster details" icon={Settings2}>
          <div className="roster-template-settings">
            <label className="field compact">
              <span>Roster name</span>
              <input
                value={activeTemplate.name}
                onChange={(event) => onUpdate(activeTemplate.id, { name: event.target.value })}
              />
            </label>
            <label className="field compact">
              <span>Session type</span>
              <select
                value={activeTemplate.sessionType}
                onChange={(event) => onUpdate(activeTemplate.id, { sessionType: event.target.value as SessionType })}
              >
                {templateOptions.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </label>
            <button className="ghost-button danger" type="button" onClick={() => onDelete(activeTemplate.id)}>
              <Trash2 size={17} />
              Delete roster
            </button>
            <div className="roster-template-actions">
              <input
                ref={csvInputRef}
                type="file"
                accept=".csv,text/csv"
                onChange={(event) => importCsvIntoActiveTemplate(event.target.files?.[0])}
                hidden
              />
              <button className="ghost-button" type="button" onClick={() => csvInputRef.current?.click()}>
                <UploadCloud size={17} />
                Import CSV
              </button>
              <button
                className="ghost-button"
                type="button"
                onClick={() =>
                  downloadTextFile(
                    `${slugify(activeTemplate.name, "classloop-roster")}.csv`,
                    rosterToCsv(activeTemplate.students),
                    "text/csv",
                  )
                }
              >
                <ArrowUpRight size={17} />
                Export CSV
              </button>
              <button className="text-button" type="button" onClick={() => onCreateClassGroup(activeTemplate)}>
                Save as class
                <ChevronRight size={16} />
              </button>
            </div>
            {csvMessage && <p className="settings-message" role="status">{csvMessage}</p>}
          </div>
          <RosterManager
            key={activeTemplate.id}
            students={activeTemplate.students}
            attendance={activeAttendance}
            studentAccountEmails={[]}
            sessionTitle={activeTemplate.name}
            onStudentsChange={(students) => onUpdate(activeTemplate.id, { students })}
            onAttendanceChange={() => undefined}
            showAttendance={false}
            wrapPanel={false}
            showCsvActions={false}
          />
        </Panel>
      </section>
      )}
    </div>
  );
}

function SaveRosterTemplatePrompt({
  session,
  onSave,
  onSkip,
}: {
  session: Session;
  onSave: (name: string) => void;
  onSkip: () => void;
}) {
  const [name, setName] = useState(`${session.type} roster`);
  const dialogRef = useModalFocus(onSkip);

  return (
    <div ref={dialogRef} tabIndex={-1} className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="save-roster-title">
      <form
        className="password-reset-modal roster-template-modal"
        onSubmit={(event) => {
          event.preventDefault();
          onSave(name);
        }}
      >
        <div className="modal-header">
          <div>
            <h2 id="save-roster-title">Save this roster?</h2>
            <p>Reuse these {session.students.length} students the next time you create a {session.type.toLowerCase()} session.</p>
          </div>
        </div>
        <label className="field compact">
          <span>Roster name</span>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Period 4 Geometry"
            autoFocus
          />
        </label>
        <div className="modal-actions">
          <button className="ghost-button" type="button" onClick={onSkip}>
            Not now
          </button>
          <button className="primary-button" type="submit">
            <Save size={17} />
            Save roster
          </button>
        </div>
      </form>
    </div>
  );
}

function previewDiffForStudent(session: Session, student: Student) {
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

function unresolvedBlockingImportWarnings(session: Session) {
  return (session.importWarnings ?? []).filter((warning) => warning.severity === "blocking" && !warning.reviewed);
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

function PublishPreview({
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
  const [classroomPostType, setClassroomPostType] = useState<ClassroomPostType>("announcement");
  const [classroomPostTitle, setClassroomPostTitle] = useState("");
  const [classroomPostBody, setClassroomPostBody] = useState("");
  const [classroomPostDueDateValue, setClassroomPostDueDateValue] = useState("");
  const [classroomPostMessage, setClassroomPostMessage] = useState("");
  const loadIntegrationStatus = async () => {
    try {
      const status = await apiJson<IntegrationStatus>("/api/integrations/status");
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
    setClassroomPostType("announcement");
    setClassroomPostTitle(defaultClassroomPostTitle(draft));
    setClassroomPostBody(defaultClassroomPostBody(draft));
    setClassroomPostDueDateValue(classroomPostDueDate(draft));
    setClassroomPostMessage("");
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
  const classroomToolkit = integrationStatus?.composio?.toolkits.find((toolkit) => toolkit.id === "google_classroom");
  const classroomComposioContextReady = Boolean(
    integrationStatus?.composio?.configured &&
      classroomToolkit?.authConfigured &&
      toolkitHasReadCapability(classroomToolkit),
  );
  const currentPublishAudit = draft.publishAudit ?? makePublishAudit(draft);
  const blockingImportWarnings = unresolvedBlockingImportWarnings(draft);
  const updateDraft = (updater: (session: Session) => Session) => setDraft(updater(draft));
  const toggleEmailRecipient = (email: string, enabled: boolean) => {
    setSelectedEmailRecipients((current) =>
      enabled ? uniqueText([...current, email]) : current.filter((recipient) => recipient !== email),
    );
  };
  const previewClassroomPost = () => {
    setClassroomPostMessage(
      classroomComposioContextReady
        ? `Edited ${classroomPostType} is ready locally. The connected Classroom tools are read-only, so copy this reviewed draft into Classroom yourself.`
        : `Edited ${classroomPostType} is ready locally. Classroom posting is not connected, so copy this draft into your classroom tool.`,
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
      setDeliveryMessage(error instanceof Error ? error.message : "Unable to send recap emails.");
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
                  Email delivery is not available right now. Export or print the recap instead.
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
        {internalIntegrationUiEnabled && (
          <Panel title="Google Classroom post" icon={GraduationCap}>
          <div className="delivery-card">
            <div>
              <strong>Teacher-approved class-wide post</strong>
              <p>
                Edit the exact Classroom content before posting. This stays class-wide: recap, resources, and shared
                tasks only.
              </p>
            </div>
            <div className="saved-roster-row">
              <label className="field compact">
                <span>Post type</span>
                <select value={classroomPostType} onChange={(event) => setClassroomPostType(event.target.value as ClassroomPostType)}>
                  <option value="announcement">Announcement</option>
                  <option value="assignment">Assignment</option>
                  <option value="material">Material</option>
                </select>
              </label>
              {classroomPostType === "assignment" && (
                <label className="field compact">
                  <span>Assignment due date</span>
                  <input
                    type="date"
                    value={classroomPostDueDateValue}
                    onChange={(event) => setClassroomPostDueDateValue(event.target.value)}
                  />
                </label>
              )}
            </div>
            <label className="field compact">
              <span>Classroom title</span>
              <input value={classroomPostTitle} onChange={(event) => setClassroomPostTitle(event.target.value)} />
            </label>
            <label className="field compact">
              <span>Classroom body</span>
              <textarea value={classroomPostBody} onChange={(event) => setClassroomPostBody(event.target.value)} />
            </label>
            <div className="capture-guidance">
              <ShieldCheck size={17} />
              <div>
                <strong>{classroomComposioContextReady ? "Read-only Classroom context connected" : "Integration status"}</strong>
                <small>
                  {classroomComposioContextReady
                    ? "Google Classroom course and announcement context is available through Composio, but the allowed tools cannot post this draft."
                    : "Classroom posting is not connected yet. Review the draft here, then copy it into your classroom tool."}
                </small>
              </div>
            </div>
            <button className="ghost-button full" type="button" onClick={previewClassroomPost}>
              <Send size={17} />
              Prepare Classroom post
            </button>
            {classroomPostMessage && <small>{classroomPostMessage}</small>}
          </div>
          </Panel>
        )}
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

function SessionReport({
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

function isFollowUpDone(status?: string) {
  return status === "submitted" || status === "reviewed" || status === "complete";
}

function StudentDashboard({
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

function StudentSessionDetail({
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

function StudentVisibleEditor({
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

function TeacherAnalytics({ sessions }: { sessions: Session[] }) {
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

type CloudCopySyncResult = "synced" | "skipped" | "pro_required" | "failed";

// The client cannot tell whether a cloud copy exists, so only say it may be untouched.
function cloudCopyUnchangedNote(result: CloudCopySyncResult) {
  if (result === "synced" || !getBackendStatus().supabaseConfigured) return "";
  if (result === "failed") return " The ClassLoop cloud copy could not be updated, so another device may still restore this data.";
  if (result === "pro_required")
    return " Any ClassLoop cloud copy was not changed because cloud sync is a Pro feature; to remove it there, upgrade to Pro and repeat this, or contact ClassLoop support.";
  return " Any ClassLoop cloud copy was not changed because cloud sync is not signed in on this device; sign in to cloud sync and repeat this to remove it there.";
}

function PrivacyControlsPage({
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

function TutorialPage({ auth }: { auth: AuthSession }) {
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

function DesignSystemPage({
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

function EmptyState({
  icon: Icon,
  title,
  detail,
  action,
  onAction,
  visualSrc,
  visualAlt,
}: {
  icon: typeof Sparkles;
  title: string;
  detail: string;
  action?: string;
  onAction?: () => void;
  visualSrc?: string;
  visualAlt?: string;
}) {
  return (
    <section className={visualSrc ? "empty-state has-visual" : "empty-state"}>
      {visualSrc && <img src={visualSrc} alt={visualAlt ?? ""} />}
      <div className="empty-state-content">
        <span>
          <Icon size={30} />
        </span>
        <h2>{title}</h2>
        <p>{detail}</p>
        {action && onAction && (
          <button className="primary-button" onClick={onAction}>
            {action}
          </button>
        )}
      </div>
    </section>
  );
}

function InlineEmpty({
  icon: Icon,
  title,
  detail,
  action,
  onAction,
}: {
  icon: typeof Sparkles;
  title: string;
  detail: string;
  action?: string;
  onAction?: () => void;
}) {
  return (
    <div className="inline-empty">
      <span>
        <Icon size={20} />
      </span>
      <strong>{title}</strong>
      <p>{detail}</p>
      {action && onAction && (
        <button className="text-button" onClick={onAction}>
          {action}
          <ChevronRight size={16} />
        </button>
      )}
    </div>
  );
}

function Avatar({ student }: { student: Student }) {
  return (
    <span className="avatar" style={{ background: student.avatarColor }}>
      {student.name
        .split(" ")
        .map((part) => part[0])
        .join("")}
    </span>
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

export default App;
