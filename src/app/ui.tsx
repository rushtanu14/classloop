import type { CloudAuthResult } from "../cloud";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  FileText,
  LayoutDashboard,
  Mail,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  X,
} from "lucide-react";
import { type KeyboardEvent as ReactKeyboardEvent, useCallback, useRef, useState } from "react";
import type { Student, TaskStatus } from "../types";
import { createPortal } from "react-dom";
import type { CloudConfirmationPrompt, WorkspaceNotice } from "./types";
import { statusLabel } from "./session";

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

export function WorkspaceRecoveryNotice({ notice, onStartFresh }: { notice: WorkspaceNotice; onStartFresh?: () => void }) {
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

const MODAL_FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

// Callback ref for a modal dialog: focuses into it on mount, keeps Tab inside, runs onClose on Escape
// (pass undefined while closing is unsafe) and returns focus to the previously focused control on unmount.
export function useModalFocus(onClose?: () => void) {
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
export function moveTabFocusWithArrows(event: ReactKeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]:not([disabled])'));
  const index = tabs.indexOf(document.activeElement as HTMLElement);
  if (index < 0) return;
  event.preventDefault();
  const next = tabs[(index + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
  next.focus();
  next.click();
}

export function Panel({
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

export function TemplateLinkCard({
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

export function StatusPill({ status }: { status: TaskStatus }) {
  return <span className={`status-pill ${status}`}>{statusLabel(status)}</span>;
}

export function CloudEmailConfirmationOverlay({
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

export function EmptyState({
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

export function InlineEmpty({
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

export function Avatar({ student }: { student: Student }) {
  return (
    <span className="avatar" style={{ background: student.avatarColor }}>
      {student.name
        .split(" ")
        .map((part) => part[0])
        .join("")}
    </span>
  );
}
