import { LayoutDashboard } from "lucide-react";
import type { BillingProfile } from "../cloud";
import type { ClassGroup, PersonalMeeting, RosterTemplate, Session, SessionType, Student } from "../types";

export type RouteKey =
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
  | "billing"
  | "checkout"
  | "tutorial"
  | "appearance"
  | "privacy";

export type NavItem = {
  route: RouteKey;
  label: string;
  icon: typeof LayoutDashboard;
};

export type AuthRole = "teacher" | "student" | "individual";

export type AuthSession = {
  accountId: string;
  role: AuthRole;
  email: string;
  name: string;
  studentId?: string;
  demo?: boolean;
  multiDevicePending?: boolean;
  pendingCloudEmail?: string;
};

export type AuthResult = {
  ok: boolean;
  message?: string;
  code?: "email_confirmation_required";
  nextMode?: "signin";
  role?: AuthRole;
  email?: string;
  redirectUrl?: string;
};

export type LocalAuthSecret = {
  accountId: string;
  role: AuthRole;
  email: string;
  password: string;
};

export type CloudConfirmationPrompt = {
  email: string;
  redirectUrl: string;
  context: "account-create" | "checkout" | "cloud-login" | "email-change";
};

export type AuditActor = Pick<AuthSession, "email" | "role"> &
  Partial<Pick<AuthSession, "accountId" | "name" | "studentId" | "demo" | "multiDevicePending">>;

export type LandingPageKey =
  | "home"
  | "features"
  | "screenshots"
  | "docs"
  | "privacy"
  | "terms"
  | "eula"
  | "support"
  | "download";

export type TemplateLinkManifest = {
  classTemplateCopyUrl?: string;
  personalTemplateCopyUrl?: string;
};

export type Account = {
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

export type AccountSettingsInput = {
  name: string;
  email: string;
  currentPassword: string;
  newPassword: string;
};

export type SharedState = {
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

export type PersistedState = Omit<SharedState, "updatedAt">;

/** One owner's slice in the shape the cloud copy uses, which holds a single draft. */
export type OwnerWorkspaceView = Omit<PersistedState, "drafts" | "generationLog"> & { draft: Session | null };

export type CloudWorkspaceState = Omit<OwnerWorkspaceView, "accounts" | "billingProfile">;

type NoticeSeverity = "info" | "warning" | "error";

export type WorkspaceNotice = {
  severity: NoticeSeverity;
  title: string;
  message: string;
  /** Cloud-copy failures share this tag so any later successful cloud write clears them. */
  kind?: "cloud";
};

export type BootPhase = "local" | "ready";

export type BootStepStatus = "pending" | "active" | "complete" | "warning" | "error";

export type BootStep = {
  label: string;
  detail: string;
  status: BootStepStatus;
};

export type LocalReadResult<T> = {
  value: T;
  failed: boolean;
};

export type LocalStateReadResult = {
  state: SharedState;
  failedKeys: string[];
  storage: "browser" | "desktop";
  readOnly?: boolean;
};

export type PrivacySettings = {
  retentionDays: number;
  recordingConsentRequired: boolean;
  allowStudentExport: boolean;
  auditLogEnabled: boolean;
  noTrainingOnStudentData: boolean;
};

export type AuditLogEntry = {
  id: string;
  actorEmail: string;
  actorRole: AuthRole;
  action: string;
  detail: string;
  createdAt: string;
};

export type ThemeKey = "abyssal" | "classroom" | "botanical" | "graphite";

export type ThemeSettings = {
  key: ThemeKey;
  accent: string;
  imageUrl: string;
};

// The import page's fields that survive leaving and returning to New session.
export type ImportFormState = {
  title: string;
  transcript: string;
  notes: string;
  roster: string;
  resources: string;
  template: SessionType;
  templateDetails: Record<string, string>;
  loadedClassGroupId: string;
};

export type ProductFeedbackSubmitter = (session: Session, student: Student, rating: number, note: string) => Promise<boolean>;

export type CelebrationMoment = {
  id: number;
  title: string;
  detail: string;
};

export type CloudCopySyncResult = "synced" | "skipped" | "pro_required" | "failed";
