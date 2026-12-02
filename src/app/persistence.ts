import { accountPageLabel, type BillingProfile, isPaidPlan, workspaceTooLargeMessage } from "../cloud";
import type { Session, StructuredTranscript } from "../types";
import type {
  AuditActor,
  AuditLogEntry,
  BootPhase,
  BootStep,
  BootStepStatus,
  CloudWorkspaceState,
  LocalStateReadResult,
  OwnerWorkspaceView,
  PersistedState,
  PrivacySettings,
  SharedState,
  TemplateLinkManifest,
  WorkspaceNotice,
} from "./types";
import { isRecord, localDayKey, normalizeEmail, readManifestString } from "./utils";
import { demoAccounts, demoTeacherEmail, isDemoEmail, mergeAccounts } from "./auth";
import { sessionOwnerEmail } from "./session";

export const filestackResourceUploadsEnabled = ["1", "true"].includes(
  String(import.meta.env.VITE_CLASSLOOP_FILESTACK_UPLOAD_ENABLED || "").toLowerCase(),
);

export function normalizeTemplateLinkManifest(value: unknown): TemplateLinkManifest {
  if (!isRecord(value)) return {};
  return {
    classTemplateCopyUrl: readManifestString(value.classTemplateCopyUrl),
    personalTemplateCopyUrl: readManifestString(value.personalTemplateCopyUrl),
  };
}

export function classLoopBuildMarker() {
  return __CLASSLOOP_VERSION__ ? `v${__CLASSLOOP_VERSION__}` : "";
}

export const localReadFailureNotice: WorkspaceNotice = {
  severity: "error",
  title: "Some browser data could not be read",
  message:
    "ClassLoop opened the recoverable workspace pieces and will not save over the unreadable ones, so changes to those parts stay unsaved. Restore from a backup or exported report, or start fresh for the unreadable parts.",
};

export const localWriteFailureNotice: WorkspaceNotice = {
  severity: "error",
  title: "Encrypted browser storage could not save changes",
  message: "Your current workspace is still open in memory. Export important work before closing this tab, then check browser storage permissions or available disk space.",
};

export const desktopReadFailureNotice: WorkspaceNotice = {
  severity: "error",
  title: "Desktop account data could not be read",
  message: "ClassLoop opened in read-only recovery mode. Restore or move the desktop data file before saving new accounts or class work.",
};

export const desktopWriteFailureNotice: WorkspaceNotice = {
  severity: "error",
  title: "Desktop account data could not be saved",
  message: "Your current workspace is still open in memory. Restore or export important work before closing ClassLoop.",
};

export const staleTabNotice: WorkspaceNotice = {
  severity: "error",
  title: "ClassLoop was changed in another tab",
  message: "This tab stopped saving so it cannot overwrite that work. Reload this tab to keep working with the latest data.",
};

export const workspaceTooLargeNotice: WorkspaceNotice = {
  severity: "error",
  title: "Workspace too large to save",
  message: `${workspaceTooLargeMessage} Recent changes stay open in memory until then.`,
};

export const storageFullNotice: WorkspaceNotice = {
  severity: "error",
  title: "Browser storage is full",
  message:
    "Recent changes stay open in memory but were not saved. Export important work, then delete or purge old sessions in Privacy controls, or use the desktop app for larger workspaces.",
};

export function workspaceBootSteps(phase: BootPhase, notice: WorkspaceNotice | null): BootStep[] {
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
      detail: `Cloud sync is available from ${accountPageLabel} when an account is connected.`,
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

export function authBootSteps(): BootStep[] {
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

export const defaultPrivacySettings: PrivacySettings = {
  retentionDays: 365,
  recordingConsentRequired: true,
  allowStudentExport: true,
  auditLogEnabled: true,
  noTrainingOnStudentData: true,
};

export const defaultBillingProfile: BillingProfile = {
  tier: "free",
  status: "not_configured",
};

function normalizeBillingProfile(profile?: Partial<BillingProfile> | null, options: { trusted?: boolean } = {}): BillingProfile {
  const candidate: BillingProfile = { ...defaultBillingProfile, ...(profile ?? {}) };
  if (candidate.tier !== "pro") return candidate;
  if (!options.trusted) return defaultBillingProfile;
  if (isPaidPlan(candidate, true)) return candidate;
  if (!candidate.customerId) return defaultBillingProfile;
  return { ...candidate, tier: "free" };
}

export function normalizeTrustedBillingProfile(profile?: Partial<BillingProfile> | null): BillingProfile {
  return normalizeBillingProfile(profile, { trusted: true });
}

export const secureLocalKeys = {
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
export const retiredSecureLocalKeys = {
  draft: "classloop:secure:draft:v3",
  demoLoaded: "classloop:secure:demo-loaded:v1",
  billingProfile: "classloop:secure:billing:v1",
};

export const legacyLocalKeys = {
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

export const localPreferenceKeys = ["classloop:selected-student", "classloop:local-storage-key:v1"];

export function bytesToBase64(bytes: Uint8Array) {
  let binary = "";
  // Chunked: a byte-at-a-time string build is the dominant cost of encrypting a multi-MB workspace.
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(index, index + 0x8000) as unknown as number[]);
  }
  return window.btoa(binary);
}

export function base64ToBytes(value: string) {
  const binary = window.atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function canUseDesktopStateApi() {
  if (typeof window === "undefined") return false;
  const host = window.location.hostname.toLowerCase();
  return !import.meta.env.DEV && ["127.0.0.1", "localhost"].includes(host);
}

export async function readDesktopState(): Promise<LocalStateReadResult | null> {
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

export async function writeDesktopState(state: PersistedState) {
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

// structuredTranscript.text repeated the segments; drop it from older saves so workspaces stay under the size caps.
function withoutLegacyTranscriptText<T extends { structuredTranscript?: StructuredTranscript }>(record: T): T {
  if (record.structuredTranscript?.text === undefined) return record;
  const { text: _legacyText, ...structuredTranscript } = record.structuredTranscript;
  return { ...record, structuredTranscript };
}

// Matches persistence: an ownerless session is real data, not the sample teacher's.
export function isDemoOwnedSession(session: Session | null) {
  return Boolean(session?.isDemo) || normalizeEmail(session?.ownerEmail ?? "") === normalizeEmail(demoTeacherEmail);
}

export function persistableSharedState(state: PersistedState): PersistedState {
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

export function hasPersistableUserData(state: PersistedState) {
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

export function withGenerationRecorded(log: Record<string, string[]>, ownerEmail: string) {
  const owner = normalizeEmail(ownerEmail);
  const oldest = localDayKey(new Date(Date.now() - generationLogDays * 86_400_000));
  return { ...log, [owner]: [...(log[owner] ?? []).filter((day) => day >= oldest), localDayKey()] };
}

const auditEntriesPerActor = 250;

// The cap is per actor: on a shared device, students signing in and out must not push a teacher's history out.
export function withAuditEntry(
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

export function withOwnerDraft(drafts: Record<string, Session>, ownerEmail: string, draft: Session | null) {
  const owner = normalizeEmail(ownerEmail);
  const { [owner]: _previous, ...rest } = drafts;
  return draft ? { ...rest, [owner]: draft } : rest;
}

// The cloud copy and the cloud tools see one owner's draft, never another local teacher's.
export function ownerWorkspaceView(state: PersistedState, ownerEmail: string): OwnerWorkspaceView {
  const { drafts, generationLog: _generationLog, ...rest } = state;
  return { ...rest, draft: drafts[normalizeEmail(ownerEmail)] ?? null };
}

export function emptySharedState(): PersistedState {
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

export function normalizeSharedState(data: Partial<SharedState> & { draft?: unknown }): SharedState {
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

export function sharedStateJson(state: PersistedState) {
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

export function hasOwnerWorkspaceData(workspace: Pick<CloudWorkspaceState, "sessions" | "personalMeetings" | "draft" | "classGroups" | "rosterTemplates">) {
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
export function withoutCloudSessions(ids: Set<string>) {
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
