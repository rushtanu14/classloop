import { strict as assert } from "node:assert";
import fs from "node:fs";
import test from "node:test";

const swiftSource = fs.readFileSync(
  new URL("../macos-swift/ClassLoopSwift/Sources/ClassLoopSwift/ClassLoopSwiftApp.swift", import.meta.url),
  "utf8",
);
const electronSource = fs.readFileSync(new URL("../desktop/main.cjs", import.meta.url), "utf8");

test("the primary Swift macOS app exposes standard close, quit, edit, and reopen commands", () => {
  assert.match(swiftSource, /app\.mainMenu\s*=\s*makeApplicationMenu\(\)/);
  assert.match(swiftSource, /title:\s*"Close Window"[\s\S]*keyEquivalent:\s*"w"/);
  assert.match(swiftSource, /title:\s*"Quit ClassLoop"[\s\S]*keyEquivalent:\s*"q"/);
  assert.match(swiftSource, /title:\s*"Copy"[\s\S]*keyEquivalent:\s*"c"/);
  assert.match(swiftSource, /title:\s*"Paste"[\s\S]*keyEquivalent:\s*"v"/);
  assert.match(swiftSource, /applicationShouldTerminateAfterLastWindowClosed[^}]*\bfalse\b[^}]*\}/);
  assert.match(swiftSource, /applicationShouldHandleReopen/);
});

test("the Swift macOS app handles file pickers, confirm dialogs, downloads and print", () => {
  assert.match(swiftSource, /runOpenPanelWith parameters: WKOpenPanelParameters[\s\S]*NSOpenPanel\(\)/);
  assert.match(swiftSource, /runJavaScriptConfirmPanelWithMessage[\s\S]*alertFirstButtonReturn/);
  assert.match(swiftSource, /navigationAction\.shouldPerformDownload[\s\S]*decisionHandler\(\.download\)/);
  assert.match(swiftSource, /didBecome download: WKDownload[\s\S]*download\.delegate = self/);
  assert.match(swiftSource, /window\.print = [\s\S]*printOperation\(with:/);
});

test("the Swift macOS app only opens web and mail links from new-window requests", () => {
  assert.match(
    swiftSource,
    /createWebViewWith[\s\S]*\["http", "https", "mailto"\]\.contains\(url\.scheme\?\.lowercased\(\)[\s\S]*NSWorkspace\.shared\.open\(url\)/,
  );
});

test("both desktop shells reject foreign hosts and write state atomically", () => {
  assert.match(swiftSource, /ownHosts[\s\S]*request\.headers\["host"\][\s\S]*403 Forbidden/);
  assert.match(swiftSource, /data\.write\(to: dataURL, options: \.atomic\)/);
  assert.match(electronSource, /`127\.0\.0\.1:\$\{port\}`, `localhost:\$\{port\}`[\s\S]*Blocked untrusted local host/);
  assert.match(electronSource, /fs\.fsyncSync\(fd\)[\s\S]*fs\.renameSync\(tempFile, dataFile\)/);
  assert.match(electronSource, /fs\.openSync\(keyPath, "wx", 0o600\)[\s\S]*fs\.fsyncSync\(fd\)/, "the storage key is fsynced too");
});

test("Electron forwards cloud recap sends to hosted delivery only when it has no SMTP of its own", () => {
  assert.match(electronSource, /request\.headers\.authorization && !emailConfig\(\)\.configured[\s\S]{0,80}handleHostedApiProxy/);
});

test("the Swift proxy waits out hosted recap delivery instead of cutting it off before the result returns", () => {
  const cloudSource = fs.readFileSync(new URL("../src/cloud.ts", import.meta.url), "utf8");
  const vercelConfig = JSON.parse(fs.readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
  const maxDuration = Math.max(...Object.values(vercelConfig.functions ?? {}).map((config) => config.maxDuration ?? 0));
  const clientSeconds = Number(cloudSource.match(/const recapEmailTimeoutMs = ([\d_]+);/)[1].replace(/_/g, "")) / 1000;
  const swiftSeconds = Number(swiftSource.match(/private let hostedRecapProxyTimeoutSeconds: TimeInterval = (\d+)/)?.[1]);
  assert.ok(swiftSeconds > maxDuration, "The Swift recap proxy must outlast the hosted function's maxDuration.");
  assert.equal(swiftSeconds, clientSeconds, "Keep the Swift recap proxy timeout equal to recapEmailTimeoutMs.");
  assert.match(swiftSource, /path == "\/api\/email\/send-recaps"[\s\S]{0,600}timeoutSeconds: hostedRecapProxyTimeoutSeconds/);
  assert.match(swiftSource, /upstreamRequest\.timeoutInterval = proxyTimeout/, "URLRequest's 60 s default would fire first.");
});

test("the Swift local server sends the same security headers as Electron", () => {
  const securityHeaders = electronSource.match(/const securityHeaders = \{([\s\S]*?)\n\};/)[1];
  const headerPairs = [...securityHeaders.matchAll(/"([A-Za-z-]+)":\s*"([^"]+)"/g)];
  assert.ok(headerPairs.length >= 5, "The Electron securityHeaders block should be parsed.");
  for (const [, name, value] of headerPairs) {
    if (name === "Cache-Control" || name === "X-Content-Type-Options") continue;
    assert.ok(swiftSource.includes(`"${name}: ${value}"`), `Swift httpResponse is missing ${name}: ${value}`);
  }
});

test("the Swift local server serves connections concurrently with a read timeout and serialized state access", () => {
  assert.match(swiftSource, /connectionQueue\.async[\s\S]{0,200}self\.handle\(clientFD\)/);
  assert.match(swiftSource, /setsockopt\(clientFD, SOL_SOCKET, SO_RCVTIMEO/);
  assert.match(swiftSource, /func stateResponse\([^)]*\) -> Data \{\s*stateLock\.lock\(\)\s*defer \{ stateLock\.unlock\(\) \}/);
});

test("Swift smoke runs use throwaway web storage instead of wiping the installed app's store", () => {
  assert.match(swiftSource, /CLASSLOOP_USER_DATA_DIR[\s\S]{0,200}\.nonPersistent\(\)/);
  assert.doesNotMatch(swiftSource, /removeData\(\s*ofTypes: WKWebsiteDataStore\.allWebsiteDataTypes\(\)/);
});

test("both desktop shells acknowledge state saves without echoing the workspace and read only the current data file", () => {
  assert.match(electronSource, /response\.end\(JSON\.stringify\(\{ ok: true, updatedAt: state\.updatedAt \}\)\)/);
  assert.match(swiftSource, /var saved: \[String: Any\] = \["ok": true\]/);
  assert.doesNotMatch(electronSource, /legacyDataFile/);
  assert.doesNotMatch(swiftSource, /legacyURL/);
});

test("the Electron app holds a single-instance lock and drops stale per-origin web storage", () => {
  assert.match(electronSource, /if \(!app\.requestSingleInstanceLock\(\)\) \{\s*app\.quit\(\);\s*\} else \{[\s\S]*app\.on\("second-instance"[\s\S]*app\.whenReady\(\)/);
  assert.match(electronSource, /clearStorageData\(\{ storages: \[[^\]]*"serviceworkers"[^\]]*\] \}\)[\s\S]*window\.loadURL/);
});

test("every /api path the web app calls is routed by both desktop shells", () => {
  const srcDir = new URL("../src/", import.meta.url);
  const calledPaths = new Set();
  for (const file of fs.readdirSync(srcDir, { recursive: true })) {
    if (!/\.tsx?$/.test(file)) continue;
    for (const match of fs.readFileSync(new URL(file, srcDir), "utf8").matchAll(/["'`](\/api\/[a-z0-9/_-]+)/gi)) {
      calledPaths.add(match[1]);
    }
  }
  assert.ok(calledPaths.has("/api/free-resources"), "The route scan should find the web app's /api calls.");
  const quoted = (block) => new Set([...block.matchAll(/"(\/api\/[^"]+)"/g)].map((match) => match[1]));
  const electronRoutes = new Set([
    ...quoted(electronSource.match(/const hostedProxyPaths = new Set\(\[([\s\S]*?)\]\)/)[1]),
    ...[...electronSource.matchAll(/parsed\.pathname === "(\/api\/[^"]+)"/g)].map((match) => match[1]),
  ]);
  const swiftRoutes = new Set([
    ...quoted(swiftSource.match(/private let hostedProxyPaths: Set<String> = \[([\s\S]*?)\]/)[1]),
    ...[...swiftSource.matchAll(/path == "(\/api\/[^"]+)"/g)].map((match) => match[1]),
  ]);
  for (const apiPath of calledPaths) {
    assert.ok(electronRoutes.has(apiPath), `Electron desktop/main.cjs does not route ${apiPath}`);
    assert.ok(swiftRoutes.has(apiPath), `Swift ClassLoopSwiftApp.swift does not route ${apiPath}`);
  }
});

test("the Electron fallback keeps the same close and quit shortcuts", () => {
  assert.match(electronSource, /const \{[^}]*\bMenu\b[^}]*\} = require\("electron"\)/);
  assert.match(electronSource, /function installApplicationMenu\(\)/);
  assert.match(electronSource, /accelerator:\s*"CommandOrControl\+W"/);
  assert.match(electronSource, /accelerator:\s*"CommandOrControl\+Q"/);
  assert.match(electronSource, /Menu\.setApplicationMenu\(Menu\.buildFromTemplate\(template\)\)/);
});
