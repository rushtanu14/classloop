import type { ClassGroup, PersonalMeeting, PersonalTask, RosterTemplate, Session, StructuredTranscript } from "./types";
import {
  type BillingProfile,
  type CloudAuthResult,
  createCloudAccount,
  ensureCloudAccount,
  getBackendStatus,
  getCloudProfile,
  getCloudSession,
  getCloudWorkspaceState,
  isPaidPlan,
  isSameCloudVersion,
  isValidAccountEmail,
  patchCloudWorkspaceState,
  rememberSyncedCloudVersion,
  requestCloudEmailChange,
  requestCloudPasswordReset,
  signIntoCloud,
  signOutCloud,
  syncedCloudVersion,
  updateCloudPassword,
  workspaceTooLargeMessage,
} from "./cloud";
import { createPersonalMeetingDraft } from "./data";
import { filestackHandleFromUrl, removeUploadedResourceFile } from "./components/FilestackResourceUpload";
import {
  mergeOwnerCloudWorkspaceState,
  reassignOwnerEmailInWorkspace,
  reownCloudWorkspaceState,
} from "./cloudWorkspace";
import { partitionSessionsAndDraftByRetention } from "./retention";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  authBootSteps,
  base64ToBytes,
  bytesToBase64,
  defaultBillingProfile,
  defaultPrivacySettings,
  desktopReadFailureNotice,
  desktopWriteFailureNotice,
  emptySharedState,
  filestackResourceUploadsEnabled,
  hasPersistableUserData,
  isDemoOwnedSession,
  legacyLocalKeys,
  localPreferenceKeys,
  localReadFailureNotice,
  localWriteFailureNotice,
  normalizeSharedState,
  normalizeTemplateLinkManifest,
  normalizeTrustedBillingProfile,
  ownerWorkspaceView,
  persistableSharedState,
  readDesktopState,
  retiredSecureLocalKeys,
  secureLocalKeys,
  sharedStateJson,
  staleTabNotice,
  storageFullNotice,
  withAuditEntry,
  withGenerationRecorded,
  withoutCloudSessions,
  withOwnerDraft,
  workspaceBootSteps,
  workspaceTooLargeNotice,
  writeDesktopState,
} from "./app/persistence";
import type {
  Account,
  AccountSettingsInput,
  AuditActor,
  AuditLogEntry,
  AuthResult,
  AuthRole,
  AuthSession,
  BootPhase,
  CelebrationMoment,
  CloudCopySyncResult,
  CloudWorkspaceState,
  ImportFormState,
  LandingPageKey,
  LocalAuthSecret,
  LocalReadResult,
  LocalStateReadResult,
  OwnerWorkspaceView,
  PersistedState,
  PrivacySettings,
  ProductFeedbackSubmitter,
  RouteKey,
  SharedState,
  TemplateLinkManifest,
  ThemeSettings,
  WorkspaceNotice,
} from "./app/types";
import {
  AppLoader,
  CelebrationMomentToast,
  DemoAccountBanner,
  GuidedWalkthroughOverlay,
  Sidebar,
  Topbar,
} from "./features/shell";
import { ClassGroupsPage, RosterTemplatesPage, SaveRosterTemplatePrompt } from "./features/classes";
import { CloudPasswordRecoveryPage, LoginPage } from "./features/auth";
import { DesignSystemPage, PrivacyControlsPage, TutorialPage } from "./features/settings";
import { emptyImportForm, ImportSession, Processing } from "./features/import";
import { LandingPage } from "./features/landing";
import { NewPersonalMeeting, PersonalDashboard, PersonalMeetingsPage } from "./features/personal";
import { PublishPreview, ReviewDraft } from "./features/review-publish";
import { SessionReport, TeacherAnalytics } from "./features/analytics-report";
import { StudentDashboard, StudentSessionDetail } from "./features/student";
import { SyncBillingPage } from "./features/sync-billing";
import { TeacherDashboard } from "./features/teacher-dashboard";
import { WorkspaceRecoveryNotice } from "./app/ui";
import {
  cloudSignInTimeoutMs,
  demoAccounts,
  demoTeacherEmail,
  hashSecret,
  hostedLocalAccountMessage,
  incorrectLoginMessage,
  isDemoEmail,
  makeAccountId,
  mergeAccounts,
  secretNeedsUpgrade,
  verifySecret,
  wait,
  withTimeout,
} from "./app/auth";
import {
  createDemoSession,
  findStudentByEmail,
  makePublishAudit,
  makeRosterStudent,
  productFeedbackKey,
  sendProductFeedbackToCreator,
  sessionOwnerEmail,
  setStudentSubmission,
  studentMatchesEmail,
  studentPortalView,
  studentSessionsFor,
  submissionActivityAt,
  teacherSessionsFor,
  unresolvedBlockingImportWarnings,
} from "./app/session";
import { defaultTheme, readableTextOnAccent, safeBackgroundUrl, themePresets } from "./app/theme";
import {
  getLandingPage,
  getParam,
  getRoute,
  individualRoutes,
  isDemoOnlyOverride,
  isLandingHash,
  isLocalWorkspaceHost,
  navigate,
  navigateTeacherHome,
  studentRoutes,
} from "./app/routing";
import { localDayKey, normalizeEmail, uniqueText } from "./app/utils";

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

function App() {
  const [route, setRoute] = useState<RouteKey>(getRoute);
  const [accounts, setAccounts] = useState<Account[]>(demoAccounts);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [personalMeetings, setPersonalMeetings] = useState<PersonalMeeting[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Session>>({});
  const [generationLog, setGenerationLog] = useState<Record<string, string[]>>({});
  const [importForm, setImportForm] = useState<ImportFormState>(emptyImportForm);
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
  const importFormOwnerRef = useRef("");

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
    if (importFormOwnerRef.current && ownerKey !== importFormOwnerRef.current) {
      setImportForm(emptyImportForm);
    }
    importFormOwnerRef.current = ownerKey;
  }, [auth?.accountId]);

  // The last workspace known to be saved; uploaded-file cleanup reads this so a failed save never deletes a file.
  const [savedWorkspace, setSavedWorkspace] = useState<Pick<PersistedState, "sessions" | "drafts">>(() => emptySharedState());
  const setPersistenceBaseline = useCallback((state: PersistedState) => {
    const persistable = persistableSharedState(state);
    const baselineJson = sharedStateJson(persistable);
    lastSharedJsonRef.current = baselineJson;
    pendingSharedJsonRef.current = baselineJson;
    setSavedWorkspace(persistable);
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
          setSavedWorkspace(persistableState);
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

  // Delete a teacher's uploaded Filestack file once no saved session or draft of theirs references it any more.
  const uploadedFileOwner =
    filestackResourceUploadsEnabled && sharedReady && auth?.role === "teacher" && !auth.demo ? normalizeEmail(auth.email) : "";
  // Tracked by handle and `${session.id}:${resource.id}`, so editing an uploaded resource's URL never deletes its file.
  const uploadedFiles = useMemo(() => {
    const handles = new Map<string, Set<string>>();
    const keys = new Set<string>();
    if (!uploadedFileOwner) return { handles, keys };
    const savedDraft = savedWorkspace.drafts[uploadedFileOwner];
    [...savedWorkspace.sessions, ...(savedDraft ? [savedDraft] : [])]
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
  }, [savedWorkspace, uploadedFileOwner]);
  const previousUploadedFilesRef = useRef({ owner: "", files: uploadedFiles });
  // Files no local save references any more, kept until a read of the cloud copy shows it no longer links them.
  const heldUploadedFilesRef = useRef({ owner: "", handles: new Map<string, Set<string>>() });
  // Cloud patches running and finished, so a cloud read that overlapped one is not trusted.
  const cloudPatchesRef = useRef({ running: 0, finished: 0 });
  const isUnreferencedUpload = (handle: string, keys: Set<string>, files: typeof uploadedFiles) =>
    !files.handles.has(handle) && ![...keys].some((key) => files.keys.has(key));
  // The cloud copy can still link a file (Free accounts keep it, a Pro patch can fail or still be in flight), so one
  // read decides for every held file, and an unreadable copy keeps them all.
  const releaseHeldUploadedFiles = () => {
    const held = heldUploadedFilesRef.current;
    const patches = cloudPatchesRef.current;
    // A running cloud patch calls this again once it is done.
    if (!held.owner || !held.handles.size || patches.running) return;
    const finished = patches.finished;
    void getCloudWorkspaceState<CloudWorkspaceState>(held.owner)
      .then((snapshot) => {
        // A patch that overlapped this read may have changed the cloud copy after it; that patch re-checks.
        if (patches.running || patches.finished !== finished || heldUploadedFilesRef.current !== held) return;
        const cloudSessions = [...(snapshot?.state.sessions ?? []), ...(snapshot?.state.draft ? [snapshot.state.draft] : [])];
        const cloudHandles = new Set(
          cloudSessions.flatMap((session) => (session.resources ?? []).map((resource) => filestackHandleFromUrl(resource.url))),
        );
        const latest = previousUploadedFilesRef.current;
        held.handles.forEach((keys, handle) => {
          if (cloudHandles.has(handle)) return;
          held.handles.delete(handle);
          // Re-checked against the latest save, which may have linked the file again during the read.
          if (latest.owner === held.owner && isUnreferencedUpload(handle, keys, latest.files)) {
            removeUploadedResourceFile(handle, held.owner);
          }
        });
      })
      .catch(() => undefined);
  };
  useEffect(() => {
    const previous = previousUploadedFilesRef.current;
    previousUploadedFilesRef.current = { owner: uploadedFileOwner, files: uploadedFiles };
    if (heldUploadedFilesRef.current.owner !== uploadedFileOwner) {
      heldUploadedFilesRef.current = { owner: uploadedFileOwner, handles: new Map() };
    }
    if (!uploadedFileOwner || previous.owner !== uploadedFileOwner) return;
    const unused = [...previous.files.handles].filter(([handle, keys]) => isUnreferencedUpload(handle, keys, uploadedFiles));
    if (!unused.length) return;
    unused.forEach(([handle, keys]) => heldUploadedFilesRef.current.handles.set(handle, keys));
    releaseHeldUploadedFiles();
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
  const syncOwnerStateToCloud = async (...args: Parameters<typeof patchOwnerCloudCopy>) => {
    cloudPatchesRef.current.running += 1;
    try {
      return await patchOwnerCloudCopy(...args);
    } finally {
      cloudPatchesRef.current.running -= 1;
      cloudPatchesRef.current.finished += 1;
      // The patch may have dropped the cloud copy's last link to a held file.
      releaseHeldUploadedFiles();
    }
  };
  const patchOwnerCloudCopy = async (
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
            "This change was saved on this device only. Your ClassLoop cloud copy still holds this data because cloud sync is a Pro feature. To remove it there, use Delete cloud copy in Plan options, or upgrade to Pro and repeat this.",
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
      setImportForm(emptyImportForm);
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
              setImportForm(emptyImportForm);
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
            initialFormState={importForm}
            onFormStateChange={setImportForm}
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
        {(effectiveRoute === "billing" || effectiveRoute === "checkout") && auth.role === "teacher" && (
          <SyncBillingPage
            auth={auth}
            billingProfile={billingProfile}
            setBillingProfile={setBillingProfile}
            currentState={currentOwnerView}
            applyCloudState={applyCloudState}
            releaseHeldUploadedFiles={releaseHeldUploadedFiles}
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

export default App;
