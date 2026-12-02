import {
  BarChart3,
  BookOpen,
  ClipboardCheck,
  GraduationCap,
  LayoutDashboard,
  Palette,
  PlusCircle,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Users,
} from "lucide-react";
import { accountPageLabel, billingEnabled } from "../cloud";
import type { LandingPageKey, NavItem, RouteKey } from "./types";

const navItems: NavItem[] = [
  { route: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { route: "new-session", label: "New session", icon: PlusCircle },
  { route: "classes", label: "Classes", icon: BookOpen },
  { route: "rosters", label: "Rosters", icon: Users },
  { route: "review", label: "Draft review", icon: Sparkles },
  { route: "report", label: "Session report", icon: ClipboardCheck },
  { route: "student", label: "Student view", icon: GraduationCap },
  { route: "analytics", label: "Analytics", icon: BarChart3 },
  { route: "billing", label: accountPageLabel, icon: RefreshCw },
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

export const teacherNavSections: Array<{ label: string; items: NavItem[] }> = [
  { label: "Classroom", items: navItems.filter((item) => ["dashboard", "new-session", "review", "report"].includes(item.route)) },
  { label: "Manage", items: navItems.filter((item) => ["classes", "rosters"].includes(item.route)) },
  { label: "Insights", items: navItems.filter((item) => ["student", "analytics"].includes(item.route)) },
  { label: "Settings", items: navItems.filter((item) => ["billing", "appearance", "privacy", "tutorial"].includes(item.route)) },
];

export const studentNavSections: Array<{ label: string; items: NavItem[] }> = [
  { label: "Portal", items: studentNavItems.filter((item) => item.route === "student") },
  { label: "Settings", items: studentNavItems.filter((item) => item.route !== "student") },
];

export const individualNavSections: Array<{ label: string; items: NavItem[] }> = [
  { label: "Personal meetings", items: individualNavItems.filter((item) => item.route !== "appearance") },
  { label: "Settings", items: individualNavItems.filter((item) => item.route === "appearance") },
];

export const studentRoutes = new Set<RouteKey>(["student", "student-session", "tutorial", "appearance"]);

export const individualRoutes = new Set<RouteKey>(["personal-dashboard", "new-personal-meeting", "personal-meetings", "appearance"]);

export const routeLabels: Record<RouteKey, string> = {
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
  billing: accountPageLabel,
  checkout: billingEnabled ? "Pro checkout" : accountPageLabel,
  tutorial: "How it works",
  appearance: "Appearance",
  privacy: "Privacy controls",
};

export function getRoute(): RouteKey {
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

export function getLandingPage(): LandingPageKey {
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

export function isLandingHash() {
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

export function isDemoOnlyOverride() {
  return new URLSearchParams(window.location.search).get("demoOnly") === "1" || getParam("demoOnly") === "1";
}

export function isLocalWorkspaceHost() {
  const hostname = window.location.hostname;
  return !hostname || hostname === "localhost" || hostname === "127.0.0.1";
}

export function getParam(name: string): string | null {
  const pageQueryValue = new URLSearchParams(window.location.search).get(name);
  if (pageQueryValue !== null) return pageQueryValue;
  const hash = window.location.hash.replace(/^#\/?/, "");
  const query = hash.split("?")[1] ?? "";
  return new URLSearchParams(query).get(name);
}

export function navigate(route: RouteKey, params?: Record<string, string>, options?: { replace?: boolean }) {
  const query = new URLSearchParams(params);
  // Demo-only mode set in the hash (Open demo) must survive in-app navigation, or a reload leaves the sample demo.
  const hashQuery = window.location.hash.replace(/^#\/?/, "").split("?")[1] ?? "";
  if (new URLSearchParams(hashQuery).get("demoOnly") === "1" && !query.has("demoOnly")) query.set("demoOnly", "1");
  const queryText = query.toString();
  const hash = `/${route}${queryText ? `?${queryText}` : ""}`;
  if (options?.replace) window.location.replace(`${window.location.pathname}${window.location.search}#${hash}`);
  else window.location.hash = hash;
}

const billingReturnStatuses = new Set(["success", "canceled", "subscription-updated"]);

// Stripe returns by full page load, so login must keep its allow-listed status (it only triggers a server re-check).
export function navigateTeacherHome(route: RouteKey) {
  if (route !== "billing" && route !== "checkout") return navigate("dashboard");
  const billing = getParam("billing") ?? "";
  navigate("billing", billingReturnStatuses.has(billing) ? { billing } : undefined);
}
