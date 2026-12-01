type EmailOwnedRecord = {
  ownerEmail?: string;
};

type AuditOwnedRecord = {
  actorEmail?: string;
};

type OwnerWorkspaceShape = {
  sessions: EmailOwnedRecord[];
  personalMeetings: EmailOwnedRecord[];
  draft: EmailOwnedRecord | null;
  demoLoaded: boolean;
  classGroups: EmailOwnedRecord[];
  rosterTemplates: EmailOwnedRecord[];
  privacySettings: unknown;
  auditLog: AuditOwnedRecord[];
};

type LocalOwnerWorkspaceShape = OwnerWorkspaceShape & {
  accounts: unknown;
  billingProfile: unknown;
};

function normalizeOwnerEmail(value?: string) {
  return value?.trim().toLowerCase() ?? "";
}

function belongsToOwner(record: EmailOwnedRecord | AuditOwnedRecord, ownerEmail: string) {
  const candidate = record as EmailOwnedRecord & AuditOwnedRecord;
  const recordEmail = candidate.ownerEmail ?? candidate.actorEmail;
  return Boolean(recordEmail) && normalizeOwnerEmail(recordEmail) === ownerEmail;
}

export function reassignOwnerEmailInWorkspace<T extends OwnerWorkspaceShape>(
  state: T,
  previousEmail: string,
  nextEmail: string,
): T {
  const previousOwner = normalizeOwnerEmail(previousEmail);
  const nextOwner = normalizeOwnerEmail(nextEmail);
  if (!previousOwner || !nextOwner || previousOwner === nextOwner) return state;

  const reassignRecord = <R extends EmailOwnedRecord>(record: R): R =>
    belongsToOwner(record, previousOwner) ? { ...record, ownerEmail: nextOwner } : record;
  const reassignAudit = <R extends AuditOwnedRecord>(record: R): R =>
    belongsToOwner(record, previousOwner) ? { ...record, actorEmail: nextOwner } : record;

  return {
    ...state,
    sessions: state.sessions.map(reassignRecord),
    personalMeetings: state.personalMeetings.map(reassignRecord),
    draft: state.draft ? reassignRecord(state.draft) : null,
    classGroups: state.classGroups.map(reassignRecord),
    rosterTemplates: state.rosterTemplates.map(reassignRecord),
    auditLog: state.auditLog.map(reassignAudit),
  };
}

function replaceOwnerRecords<T extends EmailOwnedRecord | AuditOwnedRecord>(
  localRecords: T[],
  remoteRecords: T[] | undefined,
  ownerEmail: string,
) {
  if (!remoteRecords) return localRecords;
  return [
    ...localRecords.filter((record) => !belongsToOwner(record, ownerEmail)),
    ...remoteRecords.filter((record) => belongsToOwner(record, ownerEmail)),
  ];
}

export function toOwnerCloudWorkspaceState<T extends LocalOwnerWorkspaceShape>(
  state: T,
  ownerEmail: string,
): Omit<T, "accounts" | "billingProfile"> {
  const normalizedOwner = normalizeOwnerEmail(ownerEmail);
  const { accounts: _accounts, billingProfile: _billingProfile, ...cloudState } = state;

  return {
    ...cloudState,
    sessions: state.sessions.filter((session) => belongsToOwner(session, normalizedOwner)),
    personalMeetings: state.personalMeetings.filter((meeting) => belongsToOwner(meeting, normalizedOwner)),
    draft: state.draft && belongsToOwner(state.draft, normalizedOwner) ? state.draft : null,
    demoLoaded: false,
    classGroups: state.classGroups.filter((group) => belongsToOwner(group, normalizedOwner)),
    rosterTemplates: state.rosterTemplates.filter((template) => belongsToOwner(template, normalizedOwner)),
    auditLog: state.auditLog.filter((entry) => belongsToOwner(entry, normalizedOwner)),
  } as Omit<T, "accounts" | "billingProfile">;
}

// The cloud row is scoped to the signed-in auth user, so every record in it is theirs, including records
// saved before a confirmed email change.
export function reownCloudWorkspaceState<T extends Partial<OwnerWorkspaceShape>>(state: T, ownerEmail: string): T {
  const owner = normalizeOwnerEmail(ownerEmail);
  const next: Partial<OwnerWorkspaceShape> = { ...state };
  (["sessions", "personalMeetings", "classGroups", "rosterTemplates"] as const).forEach((key) => {
    const records = state[key];
    if (records) next[key] = records.map((record) => ({ ...record, ownerEmail: owner }));
  });
  if (state.draft) next.draft = { ...state.draft, ownerEmail: owner };
  if (state.auditLog) next.auditLog = state.auditLog.map((entry) => ({ ...entry, actorEmail: owner }));
  return next as T;
}

export function mergeOwnerCloudWorkspaceState<T extends OwnerWorkspaceShape>(
  localState: T,
  cloudState: Partial<Omit<T, "accounts" | "billingProfile">>,
  ownerEmail: string,
): T {
  const normalizedOwner = normalizeOwnerEmail(ownerEmail);
  const remoteState = reownCloudWorkspaceState(cloudState, normalizedOwner);
  const localDraftBelongsToOwner = Boolean(
    localState.draft && belongsToOwner(localState.draft, normalizedOwner),
  );
  let mergedDraft = localState.draft;

  if (Object.prototype.hasOwnProperty.call(remoteState, "draft")) {
    if (!localState.draft || localDraftBelongsToOwner) {
      mergedDraft =
        remoteState.draft && belongsToOwner(remoteState.draft, normalizedOwner)
          ? remoteState.draft
          : null;
    }
  }

  return {
    ...localState,
    sessions: replaceOwnerRecords(localState.sessions, remoteState.sessions, normalizedOwner),
    personalMeetings: replaceOwnerRecords(
      localState.personalMeetings,
      remoteState.personalMeetings,
      normalizedOwner,
    ),
    draft: mergedDraft,
    classGroups: replaceOwnerRecords(localState.classGroups, remoteState.classGroups, normalizedOwner),
    rosterTemplates: replaceOwnerRecords(
      localState.rosterTemplates,
      remoteState.rosterTemplates,
      normalizedOwner,
    ),
    auditLog: replaceOwnerRecords(localState.auditLog, remoteState.auditLog, normalizedOwner),
    // These settings are device-global in the current local schema. A cloud
    // download must not silently replace them for every other local account.
    demoLoaded: localState.demoLoaded,
    privacySettings: localState.privacySettings,
  };
}

// The device has one draft slot: a cloud draft is not loaded over another local account's draft.
export function cloudDraftSkippedForForeignLocalDraft(
  localState: Pick<OwnerWorkspaceShape, "draft">,
  cloudState: Partial<Pick<OwnerWorkspaceShape, "draft">>,
  ownerEmail: string,
) {
  return Boolean(cloudState.draft && localState.draft && !belongsToOwner(localState.draft, normalizeOwnerEmail(ownerEmail)));
}

export function parseCloudWorkspaceResponse<T extends object>(
  value: Partial<T> | { state: Partial<T>; updatedAt?: string } | null,
): { state: Partial<T>; updatedAt?: string } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;

  if ("state" in value) {
    const nestedState = (value as { state?: unknown }).state;
    if (nestedState && typeof nestedState === "object" && !Array.isArray(nestedState)) {
      return {
        state: nestedState as Partial<T>,
        updatedAt:
          typeof (value as { updatedAt?: unknown }).updatedAt === "string"
            ? (value as { updatedAt: string }).updatedAt
            : undefined,
      };
    }
  }

  const rawState = value as Record<string, unknown>;
  const hasWorkspaceField = [
    "sessions",
    "personalMeetings",
    "draft",
    "classGroups",
    "rosterTemplates",
    "privacySettings",
    "auditLog",
  ].some((key) => Object.prototype.hasOwnProperty.call(rawState, key));
  if (!hasWorkspaceField) return null;

  return {
    state: value as Partial<T>,
    updatedAt: typeof rawState.updatedAt === "string" ? rawState.updatedAt : undefined,
  };
}
