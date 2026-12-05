import {
  BrainCircuit,
  ClipboardCheck,
  Download,
  FileText,
  GraduationCap,
  KeyRound,
  LineChart,
  Mail,
  MessageSquare,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Trash2,
  Users,
} from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { isRecord, readManifestString } from "../app/utils";
import type { LandingPageKey } from "../app/types";
import { classLoopBuildMarker } from "../app/persistence";
import { billingEnabled } from "../cloud";

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
};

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

type ReleaseManifestStatus = "loading" | "ready" | "unavailable" | "invalid" | "blocked";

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

export function LandingPage({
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
    // The download page is the site root, so its title is the one search results show.
    document.title =
      page === "home"
        ? "ClassLoop"
        : page === "download"
          ? "ClassLoop: download the class follow-up app for teachers"
          : `${page === "eula" ? "EULA" : page[0].toUpperCase() + page.slice(1)} - ClassLoop`;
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
            {billingEnabled ? (
              <button className="landing-primary landing-upgrade-button" type="button" onClick={onUpgrade}>
                <ShieldCheck size={20} />
                Upgrade to Pro
              </button>
            ) : (
              <button className="landing-primary landing-upgrade-button" type="button" onClick={onOpenApp}>
                Open demo
              </button>
            )}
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
                then use cloud sync{billingEnabled ? " and Pro features when they are available for your account" : " to keep the same account on every device"}.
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
                {billingEnabled ? (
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
                ) : (
                  <article className="landing-doc-section">
                    <h2>Business model</h2>
                    <p>
                      ClassLoop is free for every teacher. Unlimited sessions, online meeting capture, multi-device cloud sync,
                      delivery proof, analytics, and exports are all included, with no payment step.
                    </p>
                  </article>
                )}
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
                Cloud sync uses account sign-in and workspace authorization.{billingEnabled && " Billing uses a payment processor."}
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
                billingEnabled
                  ? ["Accounts and billing", "Free desktop use remains useful without paid services. Pro billing is handled by a payment processor, and plan changes apply after payment confirmation."]
                  : ["Accounts", "ClassLoop is free to use. No payment details are collected and no feature is behind a paid plan."],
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
