import {
  BookOpen,
  BrainCircuit,
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  GraduationCap,
  KeyRound,
  Mail,
  ShieldCheck,
  UserPlus,
  UserRound,
} from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import {
  getBackendStatus,
  getCloudEmailRedirectUrl,
  getCloudPasswordRecoverySession,
  resendCloudConfirmation,
  signOutCloud,
  updateCloudPassword,
} from "../cloud";
import type { AuthResult, AuthRole, CloudConfirmationPrompt, WorkspaceNotice } from "../app/types";
import { getParam, isLocalWorkspaceHost, navigate } from "../app/routing";
import {
  CloudEmailConfirmationOverlay,
  moveTabFocusWithArrows,
  useModalFocus,
  WorkspaceRecoveryNotice,
} from "../app/ui";
import { classLoopBuildMarker } from "../app/persistence";
import { demoStudentEmail, demoTeacherEmail } from "../app/auth";
import { normalizeEmail } from "../app/utils";

type PendingLocalAccount = {
  role: AuthRole;
  name: string;
  email: string;
  password: string;
};

export function CloudPasswordRecoveryPage() {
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

export function LoginPage({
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
