import {
  accountPageLabel,
  type BillingProfile,
  billingEnabled,
  buildStripePaymentLinkUrl,
  type CloudAuthResult,
  cloudRequest,
  cloudSyncProMessage,
  deleteCloudWorkspaceState,
  ensureCloudAccount,
  getBackendStatus,
  getCloudEmailRedirectUrl,
  getCloudProfile,
  getCloudSession,
  getCloudWorkspaceState,
  isCloudConflictError,
  isManualProBillingProfile,
  isPaidPlan,
  isStripeBillingPortalUrl,
  putCloudWorkspaceState,
  rememberSyncedCloudVersion,
  resendCloudConfirmation,
  signOutCloud,
  syncedCloudVersion,
} from "../cloud";
import {
  ChevronDown,
  ChevronRight,
  Download,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";
import { createPortal } from "react-dom";
import { toOwnerCloudWorkspaceState } from "../cloudWorkspace";
import { useEffect, useState } from "react";
import type {
  AuthSession,
  CloudConfirmationPrompt,
  CloudWorkspaceState,
  LocalAuthSecret,
  OwnerWorkspaceView,
} from "../app/types";
import { normalizeEmail } from "../app/utils";
import { CloudEmailConfirmationOverlay, Panel, useModalFocus } from "../app/ui";
import { getParam } from "../app/routing";
import { hasOwnerWorkspaceData, normalizeTrustedBillingProfile } from "../app/persistence";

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

type StripeCheckoutIdentity = {
  email: string;
  userId: string;
};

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

export function SyncBillingPage({
  auth,
  billingProfile,
  setBillingProfile,
  currentState,
  applyCloudState,
  releaseHeldUploadedFiles,
  appendAudit,
  localAuthSecret,
}: {
  auth: AuthSession;
  billingProfile: BillingProfile;
  setBillingProfile: (profile: BillingProfile) => void;
  currentState: () => OwnerWorkspaceView;
  applyCloudState: (state: Partial<CloudWorkspaceState>) => Promise<void>;
  releaseHeldUploadedFiles: () => void;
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

  const deleteCloud = async () => {
    if (
      !window.confirm(
        "Delete the ClassLoop cloud copy for this account? This cannot be undone. This device's workspace is kept.",
      )
    ) {
      return;
    }
    try {
      await deleteCloudWorkspaceState(auth.email);
      setSyncMessage("Deleted this account's ClassLoop cloud copy. This device's workspace was not changed.");
      appendAudit("cloud_delete", "Deleted this account's ClassLoop cloud copy.");
      // The cloud copy no longer links any uploaded file, so held files can be removed now.
      releaseHeldUploadedFiles();
    } catch (error) {
      setSyncMessage(error instanceof Error ? error.message : "Cloud delete failed.");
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
          <h2>{accountPageLabel}.</h2>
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
                      : "Cloud sync is a Pro feature. Upgrade to Pro in Plan options to upload this device; you can still download or delete an existing cloud copy."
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
                    <button className="settings-option-button" type="button" onClick={deleteCloud} disabled={!connectedEmail}>
                      <Trash2 size={18} aria-hidden="true" />
                      <span>
                        <strong>Delete cloud copy</strong>
                        <small>Remove this account's cloud workspace. This device keeps its copy.</small>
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

        {billingEnabled && <Panel title="Plan options" icon={ShieldCheck}>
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
        </Panel>}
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
