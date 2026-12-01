import { strict as assert } from "node:assert";
import fs from "node:fs";
import { Readable } from "node:stream";
import test from "node:test";
import vm from "node:vm";

const swiftSource = fs.readFileSync(
  new URL("../macos-swift/ClassLoopSwift/Sources/ClassLoopSwift/ClassLoopSwiftApp.swift", import.meta.url),
  "utf8",
);
const electronSource = fs.readFileSync(new URL("../desktop/main.cjs", import.meta.url), "utf8");

// Runs the Electron local API handlers without Electron, with no SMTP env and a recording fetch stub.
function loadElectronApiHandlers(fetchStub) {
  const start = electronSource.indexOf("const localApiRateBuckets");
  const end = electronSource.indexOf("function createStaticServer");
  assert.ok(start >= 0 && end > start, "The Electron API handlers should stay loadable for regression tests.");
  return vm.runInNewContext(
    `${electronSource.slice(start, end)}\n({ handleHostedApiProxy, handleIntegrationStatusApi });`,
    { AbortSignal, Buffer, URL, fetch: fetchStub, process: { env: {} } },
  );
}

function fakeRequest({ method = "GET", headers = {}, body = "" } = {}) {
  return Object.assign(Readable.from(body ? [Buffer.from(body)] : []), { method, headers });
}

function fakeResponse() {
  return {
    statusCode: 0,
    body: "",
    writeHead(statusCode) {
      this.statusCode = statusCode;
    },
    end(payload = "") {
      this.body = String(payload);
    },
  };
}

function hostedFetchStub(calls, payload) {
  return async (target, init = {}) => {
    calls.push({ target: String(target), init });
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  };
}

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

test("Electron reports hosted email as ready only for a status request that would be proxied", async () => {
  const calls = [];
  const handlers = loadElectronApiHandlers(hostedFetchStub(calls, { email: { configured: true, provider: "Gmail SMTP" } }));

  const signedOut = fakeResponse();
  await handlers.handleIntegrationStatusApi(fakeRequest(), signedOut);
  const signedOutEmail = JSON.parse(signedOut.body).email;
  assert.equal(signedOutEmail.configured, false, "Without a bearer token the send goes to local SMTP, which is not configured.");
  assert.match(signedOutEmail.reason, /Sign in to cloud sync/);

  const signedIn = fakeResponse();
  await handlers.handleIntegrationStatusApi(fakeRequest({ headers: { authorization: "Bearer token" } }), signedIn);
  assert.deepEqual(JSON.parse(signedIn.body).email, { configured: true, provider: "Gmail SMTP" });
  assert.equal(calls.length, 1, "Only the signed-in status call asks the hosted API.");
});

test("the Swift shell reports hosted email only for status requests that carry a bearer token", () => {
  assert.match(
    swiftSource,
    /path == "\/api\/integrations\/status"[\s\S]{0,600}if request\.headers\["authorization"\] != nil \{\s*let hostedStatus = hostedApiProxyResponse/,
  );
});

test("the publish preview asks for email status with the cloud token a send would carry", () => {
  const publishSource = fs.readFileSync(new URL("../src/features/review-publish.tsx", import.meta.url), "utf8");
  const loader = publishSource.match(/const loadIntegrationStatus = async \(\) => \{([\s\S]*?)\n  \};/)[1];
  assert.match(loader, /getCloudSession\(\)[\s\S]*cloudRequest<IntegrationStatus>\("\/api\/integrations\/status", \{\}, ownerEmail\)/);
});

test("Electron forwards the query string to the hosted API, since cloud compare-and-swap rides on it", async () => {
  const calls = [];
  const handlers = loadElectronApiHandlers(hostedFetchStub(calls, { ok: true }));
  const version = "2026-07-27T12:00:00.123+00:00";
  const parsed = new URL(`http://127.0.0.1:5199/api/cloud-state?expectedUpdatedAt=${encodeURIComponent(version)}`);
  const response = fakeResponse();
  await handlers.handleHostedApiProxy(
    fakeRequest({ method: "PUT", headers: { authorization: "Bearer token", "content-type": "application/json" }, body: '{"state":{}}' }),
    response,
    parsed,
  );
  assert.equal(response.statusCode, 200);
  assert.equal(calls.length, 1);
  const target = new URL(calls[0].target);
  assert.equal(target.pathname, "/api/cloud-state");
  assert.equal(target.searchParams.get("expectedUpdatedAt"), version);
  assert.equal(calls[0].init.method, "PUT");
  assert.equal(calls[0].init.body, '{"state":{}}');
  assert.equal(calls[0].init.headers.authorization, "Bearer token");
  assert.match(swiftSource, /components\.percentEncodedQuery = targetComponents\.percentEncodedQuery/);
});

test("the desktop CSP allows blob: media like the hosted CSP, so recorded audio previews play", () => {
  const hostedMediaSrc = fs.readFileSync(new URL("../vercel.json", import.meta.url), "utf8").match(/media-src [^;"]*/)?.[0];
  assert.ok(hostedMediaSrc, "vercel.json should declare media-src.");
  const desktopCsp = electronSource.match(/"Content-Security-Policy":\s*"([^"]+)"/)[1];
  assert.ok(desktopCsp.includes(`${hostedMediaSrc};`), `Electron CSP is missing ${hostedMediaSrc}`);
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
  const dispatcherSource = fs.readFileSync(new URL("../api/index.js", import.meta.url), "utf8");
  const hostedRoutes = new Set([...dispatcherSource.matchAll(/\["([a-z0-9/_-]+)",/g)].map((match) => match[1]));
  assert.ok(hostedRoutes.has("cloud-state"), "The route scan should find the hosted dispatcher's routes.");
  for (const apiPath of calledPaths) {
    assert.ok(electronRoutes.has(apiPath), `Electron desktop/main.cjs does not route ${apiPath}`);
    assert.ok(swiftRoutes.has(apiPath), `Swift ClassLoopSwiftApp.swift does not route ${apiPath}`);
    // /api/state is the desktop shells' local workspace file; the hosted app has no such route.
    if (apiPath !== "/api/state") {
      assert.ok(hostedRoutes.has(apiPath.slice("/api/".length)), `api/index.js does not dispatch ${apiPath}`);
    }
  }
});

test("the Electron fallback keeps the same close and quit shortcuts", () => {
  assert.match(electronSource, /const \{[^}]*\bMenu\b[^}]*\} = require\("electron"\)/);
  assert.match(electronSource, /function installApplicationMenu\(\)/);
  assert.match(electronSource, /accelerator:\s*"CommandOrControl\+W"/);
  assert.match(electronSource, /accelerator:\s*"CommandOrControl\+Q"/);
  assert.match(electronSource, /Menu\.setApplicationMenu\(Menu\.buildFromTemplate\(template\)\)/);
});
