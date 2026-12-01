import React from "react";
import ReactDOM from "react-dom/client";
import { Analytics, type BeforeSendEvent } from "@vercel/analytics/react";
import App from "./App";
import "./styles.css";

const publicAnalyticsRoutes = new Set(["", "home", "features", "screenshots", "docs", "privacy", "terms", "eula", "support", "download"]);

function shouldEnableWebAnalytics() {
  if (!import.meta.env.PROD) return false;

  const { hostname, protocol } = window.location;
  if (protocol !== "https:") return false;
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1") return false;

  return true;
}

function filterPublicAnalyticsEvent(event: BeforeSendEvent): BeforeSendEvent | null {
  const url = new URL(event.url);
  const route = url.hash.replace(/^#\/?/, "").split("?")[0].toLowerCase();

  if (!publicAnalyticsRoutes.has(route)) return null;

  url.search = "";
  url.hash = route ? `#/${route}` : "";

  return {
    ...event,
    url: url.toString(),
  };
}

// A render error would otherwise unmount everything and leave a blank window.
class AppErrorBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="page-stack" role="alert" style={{ padding: 24 }}>
        <h1>ClassLoop hit a problem showing this page</h1>
        <p>Your saved work is still on this device. Reload ClassLoop to continue.</p>
        <button className="primary-button" type="button" onClick={() => window.location.reload()}>
          Reload ClassLoop
        </button>
      </main>
    );
  }
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
    {shouldEnableWebAnalytics() && <Analytics beforeSend={filterPublicAnalyticsEvent} />}
  </React.StrictMode>,
);

// Hosted PWA only: the desktop shells serve from loopback (Electron on a new port every launch).
if ("serviceWorker" in navigator && shouldEnableWebAnalytics()) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  });
}
