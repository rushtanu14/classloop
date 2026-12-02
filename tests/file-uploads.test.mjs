import { strict as assert } from "node:assert";
import { createHmac } from "node:crypto";
import {
  assertUploadEntitlement,
  createFilestackFinalizeHandler,
  createFilestackRemoveHandler,
  createFilestackUploadSession,
  createFilestackUploadSessionHandler,
  decodeFilestackPolicy,
  verifyUploadReceipt,
} from "../server/backend/api/file-uploads.js";

const env = {
  FILESTACK_API_KEY: "test-public-key",
  FILESTACK_APP_SECRET: "test-secret-that-never-reaches-the-client",
  FILESTACK_SECURITY_ENABLED: "true",
  CLASSLOOP_MALWARE_SCANNER_URL: "https://scanner.classloop.test/scan",
  CLASSLOOP_MALWARE_SCANNER_TOKEN: "scanner-test-token-0123456789abcdef",
};
const user = { id: "teacher-123", email: "teacher@classloop.test" };
const nowMs = Date.parse("2026-08-06T12:00:00.000Z");

function mockRequest({ method = "POST", body, ip = `203.0.113.${Math.floor(Math.random() * 200) + 1}` } = {}) {
  return {
    method,
    body,
    headers: {
      host: "classloop.test",
      "content-type": "application/json",
      "x-forwarded-for": ip,
    },
    socket: { remoteAddress: ip },
  };
}

function mockResponse() {
  return {
    statusCode: 200,
    headers: {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = String(value);
      return this;
    },
    end(payload = "") {
      this.body = String(payload);
      return this;
    },
    json() {
      return this.body ? JSON.parse(this.body) : {};
    },
  };
}

const session = createFilestackUploadSession({ env, user, nowMs, nonce: "0123456789abcdef01234567" });
assert.equal(session.apiKey, env.FILESTACK_API_KEY);
assert.equal("appSecret" in session, false);
assert.equal(JSON.stringify(session).toLowerCase().includes("test-secret"), false);
assert.deepEqual(decodeFilestackPolicy(session.policy), {
  expiry: Math.floor(nowMs / 1000) + 300,
  call: ["pick", "store"],
  maxSize: 10_485_760,
});
assert.equal(session.expiresAt, new Date((Math.floor(nowMs / 1000) + 300) * 1000).toISOString());
// The receipt outlives the 5-minute store policy so a slow upload can still be finalized.
assert.deepEqual(verifyUploadReceipt(session.uploadReceipt, { env, user, nowMs }), {
  prefix: session.filenamePrefix,
  expiresAt: new Date((Math.floor(nowMs / 1000) + 15 * 60) * 1000).toISOString(),
});
assert.equal(verifyUploadReceipt(session.uploadReceipt, { env, user, nowMs: nowMs + 6 * 60 * 1000 }).prefix, session.filenamePrefix);
assert.throws(
  () => verifyUploadReceipt(session.uploadReceipt, { env, user: { ...user, id: "another-teacher" }, nowMs }),
  (error) => error.statusCode === 403,
);
assert.throws(
  () => verifyUploadReceipt(session.uploadReceipt, { env, user, nowMs: nowMs + 16 * 60 * 1000 }),
  (error) => error.statusCode === 403,
);
// Receipts use a derived key, so a receipt is never also a validly signed Filestack policy.
{
  const [encodedReceipt, receiptSig] = session.uploadReceipt.split(".");
  assert.notEqual(receiptSig, createHmac("sha256", env.FILESTACK_APP_SECRET).update(encodedReceipt, "utf8").digest("hex"));
  const policySigned = `${encodedReceipt}.${createHmac("sha256", env.FILESTACK_APP_SECRET).update(encodedReceipt, "utf8").digest("hex")}`;
  assert.throws(() => verifyUploadReceipt(policySigned, { env, user, nowMs }), (error) => error.statusCode === 403);
}

// With billing off (the default) any teacher may upload; students and missing profiles still may not.
assert.doesNotThrow(() => assertUploadEntitlement({ role: "teacher", plan_tier: "free", subscription_status: "not_configured" }));
assert.throws(() => assertUploadEntitlement({ role: "student", plan_tier: "free" }), /teacher account/);
assert.throws(() => assertUploadEntitlement(null), (error) => error.statusCode === 403);
// With billing on, uploads are a Pro feature: only a paid (or manually granted) teacher profile may mint policies or finalize.
process.env.CLASSLOOP_BILLING = "on";
assert.doesNotThrow(() => assertUploadEntitlement({ role: "teacher", plan_tier: "pro", subscription_status: "active" }));
assert.doesNotThrow(() => assertUploadEntitlement({ role: "teacher", plan_tier: "pro", subscription_status: "canceling" }));
for (const profile of [
  { role: "teacher", plan_tier: "free", subscription_status: "not_configured" },
  { role: "teacher", plan_tier: "pro", subscription_status: "past_due" },
  { role: "teacher", plan_tier: "pro", subscription_status: "canceled" },
  null,
]) {
  assert.throws(() => assertUploadEntitlement(profile), (error) => error.statusCode === 403, JSON.stringify(profile));
}
assert.throws(
  () => assertUploadEntitlement({ role: "teacher", plan_tier: "free", subscription_status: "not_configured" }),
  /ClassLoop Pro/,
);
assert.throws(
  () => assertUploadEntitlement({ role: "student", plan_tier: "pro", subscription_status: "active" }),
  /teacher account/,
);
assert.throws(
  () => createFilestackUploadSession({ env: { ...env, FILESTACK_SECURITY_ENABLED: "false" }, user, nowMs }),
  (error) => error.statusCode === 503,
);
assert.throws(
  () =>
    createFilestackUploadSession({
      env: { ...env, CLASSLOOP_MALWARE_SCANNER_URL: "", CLASSLOOP_MALWARE_SCANNER_TOKEN: "" },
      user,
      nowMs,
    }),
  (error) => error.statusCode === 503,
);

const authorize = async () => ({ user });
const sessionHandler = createFilestackUploadSessionHandler({
  authorize,
  env,
  now: () => nowMs,
  nonce: () => "89abcdef0123456789abcdef",
});
const sessionResponse = mockResponse();
await sessionHandler(mockRequest(), sessionResponse);
assert.equal(sessionResponse.statusCode, 200);
assert.equal(sessionResponse.headers["cache-control"], "no-store");
assert.equal(sessionResponse.json().apiKey, env.FILESTACK_API_KEY);

const disallowedMethodResponse = mockResponse();
await sessionHandler(mockRequest({ method: "GET" }), disallowedMethodResponse);
assert.equal(disallowedMethodResponse.statusCode, 405);
assert.equal(disallowedMethodResponse.headers.allow, "POST");

const unauthorizedHandler = createFilestackUploadSessionHandler({
  authorize: async () => {
    const error = new Error("Sign in before uploading a resource.");
    error.statusCode = 401;
    error.expose = true;
    throw error;
  },
  env,
  now: () => nowMs,
  nonce: () => "fedcba9876543210fedcba98",
});
const unauthorizedResponse = mockResponse();
await unauthorizedHandler(mockRequest(), unauthorizedResponse);
assert.equal(unauthorizedResponse.statusCode, 401);
assert.match(unauthorizedResponse.json().error, /sign in/i);

const handlerSession = sessionResponse.json();
let metadataRequestUrl = "";
const cleanScanReceipt = {
  verdict: "clean",
  threats: [],
  engine: "ClamAV",
  engineVersion: "1.5.3",
  signatureUpdatedAt: "2026-08-06T06:00:00.000Z",
  scannedAt: "2026-08-06T12:00:00.000Z",
};
const finalizeCalls = [];
const finalizeHandler = createFilestackFinalizeHandler({
  authorize,
  env,
  now: () => nowMs,
  fetchImpl: async (url, options) => {
    const requestUrl = String(url);
    finalizeCalls.push({ url: requestUrl, options });
    assert.equal(options.redirect, "error");
    if (requestUrl.includes("/metadata")) {
      metadataRequestUrl = requestUrl;
      return new Response(
        JSON.stringify({
          filename: `${handlerSession.filenamePrefix}cell-worksheet.pdf`,
          mimetype: "application/pdf",
          size: 24,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (requestUrl.startsWith("https://cdn.filestackcontent.com/") && !new URL(requestUrl).searchParams.has("policy")) {
      assert.equal(options.headers.Range, "bytes=0-0");
      return new Response("", { status: 403 });
    }
    if (requestUrl.startsWith("https://cdn.filestackcontent.com/")) {
      return new Response(Buffer.from("%PDF-1.7 clean worksheet"), {
        status: 200,
        headers: { "content-type": "application/pdf", "content-length": "24" },
      });
    }
    if (requestUrl === env.CLASSLOOP_MALWARE_SCANNER_URL) {
      assert.equal(options.method, "POST");
      assert.equal(options.headers.Authorization, `Bearer ${env.CLASSLOOP_MALWARE_SCANNER_TOKEN}`);
      assert.equal(options.headers["Content-Type"], "application/octet-stream");
      assert.match(Buffer.from(options.body).toString("utf8"), /^%PDF-1\.7/);
      return new Response(JSON.stringify(cleanScanReceipt), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`Unexpected fetch: ${requestUrl}`);
  },
});
const finalizeResponse = mockResponse();
await finalizeHandler(
  mockRequest({
    body: {
      handle: "AbCdEfGhIjKlMnOpQrSt",
      uploadReceipt: handlerSession.uploadReceipt,
      originalFilename: "cell-worksheet.pdf",
    },
  }),
  finalizeResponse,
);
assert.equal(finalizeResponse.statusCode, 200);
assert.equal(finalizeResponse.headers["cache-control"], "no-store");
assert.equal(new URL(metadataRequestUrl).hostname, "www.filestackapi.com");
const finalized = finalizeResponse.json();
const shareUrl = new URL(finalized.url);
assert.equal(shareUrl.hostname, "cdn.filestackcontent.com");
assert.equal(shareUrl.pathname, "/AbCdEfGhIjKlMnOpQrSt");
assert.deepEqual(decodeFilestackPolicy(shareUrl.searchParams.get("policy")), {
  expiry: Math.floor(nowMs / 1000) + 5 * 365 * 24 * 60 * 60,
  call: ["read"],
  handle: "AbCdEfGhIjKlMnOpQrSt",
});
assert.match(finalized.title, /cell worksheet/i);
assert.equal(finalized.type, "worksheet");
assert.deepEqual(finalized.scan, cleanScanReceipt);
assert.deepEqual(
  finalizeCalls.map(({ url }) => new URL(url).hostname),
  ["www.filestackapi.com", "cdn.filestackcontent.com", "cdn.filestackcontent.com", "scanner.classloop.test"],
);

async function runBlockedFinalize(
  scannerReceipt,
  scannerStatus = 200,
  downloadHeaders = {},
  { body = "%PDF-1.7 suspicious worksheet", unsignedReadStatus = 403, deleteStatus = 204 } = {},
) {
  const calls = [];
  const handler = createFilestackFinalizeHandler({
    authorize,
    env,
    now: () => nowMs,
    fetchImpl: async (url, options) => {
      const requestUrl = String(url);
      calls.push({ url: requestUrl, options });
      if (requestUrl.includes("/metadata")) {
        return new Response(
          JSON.stringify({
            filename: `${handlerSession.filenamePrefix}cell-worksheet.pdf`,
            mimetype: "application/pdf",
            size: Buffer.byteLength(body),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (requestUrl.startsWith("https://cdn.filestackcontent.com/") && !new URL(requestUrl).searchParams.has("policy")) {
        return new Response("", { status: unsignedReadStatus });
      }
      if (requestUrl.startsWith("https://cdn.filestackcontent.com/")) {
        return new Response(Buffer.from(body), {
          status: 200,
          headers: downloadHeaders,
        });
      }
      if (requestUrl === env.CLASSLOOP_MALWARE_SCANNER_URL) {
        return new Response(JSON.stringify(scannerReceipt), {
          status: scannerStatus,
          headers: { "content-type": "application/json" },
        });
      }
      if (requestUrl.startsWith("https://www.filestackapi.com/api/file/AbCdEfGhIjKlMnOpQrSt?")) {
        assert.equal(options.method, "DELETE");
        return new Response(deleteStatus === 204 ? null : "", { status: deleteStatus });
      }
      throw new Error(`Unexpected fetch: ${requestUrl}`);
    },
  });
  const response = mockResponse();
  await handler(
    mockRequest({
      body: {
        handle: "AbCdEfGhIjKlMnOpQrSt",
        uploadReceipt: handlerSession.uploadReceipt,
        originalFilename: "cell-worksheet.pdf",
      },
    }),
    response,
  );
  return { response, calls };
}

const maliciousResult = await runBlockedFinalize({
  ...cleanScanReceipt,
  verdict: "malicious",
  threats: ["Eicar-Signature"],
});
assert.equal(maliciousResult.response.statusCode, 422);
assert.match(maliciousResult.response.json().error, /malware.*blocked/i);
assert.equal("url" in maliciousResult.response.json(), false);
assert.equal(maliciousResult.calls.some(({ options }) => options.method === "DELETE"), true);

const staleResult = await runBlockedFinalize({
  ...cleanScanReceipt,
  signatureUpdatedAt: "2026-08-01T06:00:00.000Z",
});
assert.equal(staleResult.response.statusCode, 502);
assert.match(staleResult.response.json().error, /could not complete malware scanning/i);
assert.equal(staleResult.calls.some(({ options }) => options.method === "DELETE"), true);

const futureResult = await runBlockedFinalize({
  ...cleanScanReceipt,
  scannedAt: "2026-08-06T12:10:00.000Z",
});
assert.equal(futureResult.response.statusCode, 502);
assert.match(futureResult.response.json().error, /could not complete malware scanning/i);

const malformedResult = await runBlockedFinalize("not-a-scanner-receipt");
assert.equal(malformedResult.response.statusCode, 502);
assert.match(malformedResult.response.json().error, /could not complete malware scanning/i);

const oversizedDownloadResult = await runBlockedFinalize(cleanScanReceipt, 200, {
  "content-length": "10485761",
});
assert.equal(oversizedDownloadResult.response.statusCode, 502);
assert.match(oversizedDownloadResult.response.json().error, /could not securely inspect/i);
assert.equal(
  oversizedDownloadResult.calls.some(({ url }) => url === env.CLASSLOOP_MALWARE_SCANNER_URL),
  false,
);
assert.equal(oversizedDownloadResult.calls.some(({ options }) => options.method === "DELETE"), true);

const outageResult = await runBlockedFinalize({ error: "scanner unavailable" }, 503);
assert.equal(outageResult.response.statusCode, 502);
assert.match(outageResult.response.json().error, /could not complete malware scanning/i);
assert.equal(outageResult.calls.some(({ options }) => options.method === "DELETE"), true);

const wrongPrefixCalls = [];
const wrongPrefixHandler = createFilestackFinalizeHandler({
  authorize,
  env,
  now: () => nowMs,
  fetchImpl: async (url, options) => {
    wrongPrefixCalls.push(options.method);
    return new Response(JSON.stringify({ filename: "other-teacher.pdf", mimetype: "application/pdf", size: 2048 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  },
});
const wrongPrefixResponse = mockResponse();
await wrongPrefixHandler(
  mockRequest({
    body: {
      handle: "AbCdEfGhIjKlMnOpQrSt",
      uploadReceipt: handlerSession.uploadReceipt,
      originalFilename: "cell-worksheet.pdf",
    },
  }),
  wrongPrefixResponse,
);
assert.equal(wrongPrefixResponse.statusCode, 403);
assert.match(wrongPrefixResponse.json().error, /upload session/i);
// Someone else's file is never deleted by a prefix mismatch.
assert.deepEqual(wrongPrefixCalls, ["GET"]);

const badMimeCalls = [];
const badMimeHandler = createFilestackFinalizeHandler({
  authorize,
  env,
  now: () => nowMs,
  fetchImpl: async (url, options) => {
    badMimeCalls.push(options.method);
    if (options.method === "DELETE") return new Response(null, { status: 204 });
    return new Response(
      JSON.stringify({
        filename: `${handlerSession.filenamePrefix}malware.exe`,
        mimetype: "application/octet-stream",
        size: 1024,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  },
});
const badMimeResponse = mockResponse();
await badMimeHandler(
  mockRequest({
    body: {
      handle: "AbCdEfGhIjKlMnOpQrSt",
      uploadReceipt: handlerSession.uploadReceipt,
      originalFilename: "malware.exe",
    },
  }),
  badMimeResponse,
);
assert.equal(badMimeResponse.statusCode, 400);
assert.match(badMimeResponse.json().error, /PDF|text/i);
// The .exe name is refused before the handle is even looked up.
assert.deepEqual(badMimeCalls, []);

// A prefix-matching .md whose stored type is octet-stream is rejected and deleted too.
{
  const calls = [];
  const handler = createFilestackFinalizeHandler({
    authorize,
    env,
    now: () => nowMs,
    fetchImpl: async (url, options) => {
      calls.push(options.method);
      if (options.method === "DELETE") return new Response(null, { status: 204 });
      return new Response(
        JSON.stringify({ filename: `${handlerSession.filenamePrefix}notes.md`, mimetype: "application/octet-stream", size: 12 }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  const response = mockResponse();
  await handler(
    mockRequest({ body: { handle: "AbCdEfGhIjKlMnOpQrSt", uploadReceipt: handlerSession.uploadReceipt, originalFilename: "notes.md" } }),
    response,
  );
  assert.equal(response.statusCode, 400);
  assert.deepEqual(calls, ["GET", "DELETE"]);
}

// File bytes must match the declared type: a non-PDF body named .pdf is rejected and deleted before scanning.
const fakePdfResult = await runBlockedFinalize(cleanScanReceipt, 200, {}, { body: "<html>not a pdf</html>" });
assert.equal(fakePdfResult.response.statusCode, 400);
assert.match(fakePdfResult.response.json().error, /file-type verification/i);
assert.equal(fakePdfResult.calls.some(({ url }) => url === env.CLASSLOOP_MALWARE_SCANNER_URL), false);
assert.equal(fakePdfResult.calls.some(({ options }) => options.method === "DELETE"), true);

// If Filestack serves the bare CDN link, portal security is off: fail closed and delete the unscanned file.
const originalError = console.error;
const errorLines = [];
console.error = (...args) => errorLines.push(args);
const unsignedReadResult = await runBlockedFinalize(cleanScanReceipt, 200, {}, { unsignedReadStatus: 200 });
console.error = originalError;
assert.equal(unsignedReadResult.response.statusCode, 503);
assert.equal(unsignedReadResult.calls.some(({ options }) => options.method === "DELETE"), true);
assert.equal(unsignedReadResult.calls.some(({ url }) => url === env.CLASSLOOP_MALWARE_SCANNER_URL), false);
assert.match(String(errorLines[0]?.[0]), /unsigned reads are allowed/);

// A refused cleanup delete is logged with the handle and status only.
const originalWarn = console.warn;
const warnLines = [];
console.warn = (...args) => warnLines.push(args);
const refusedDeleteResult = await runBlockedFinalize(
  { ...cleanScanReceipt, verdict: "malicious", threats: ["Eicar-Signature"] },
  200,
  {},
  { deleteStatus: 403 },
);
console.warn = originalWarn;
assert.equal(refusedDeleteResult.response.statusCode, 422);
assert.deepEqual(warnLines, [["ClassLoop Filestack delete failed:", { handle: "AbCdEfGhIjKlMnOpQrSt", status: 403 }]]);

// Removal: only a file whose stored name carries this user's prefix may be deleted.
async function runRemove({ removeUser = user, filename, deleteStatus = 204, body = { handle: "AbCdEfGhIjKlMnOpQrSt" } }) {
  const calls = [];
  const handler = createFilestackRemoveHandler({
    authorize: async () => ({ user: removeUser }),
    env,
    now: () => nowMs,
    fetchImpl: async (url, options) => {
      calls.push(options.method);
      if (options.method === "DELETE") return new Response(deleteStatus === 204 ? null : "", { status: deleteStatus });
      assert.match(String(url), /\/api\/file\/AbCdEfGhIjKlMnOpQrSt\/metadata/);
      return new Response(JSON.stringify({ filename, mimetype: "application/pdf", size: 24 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  const response = mockResponse();
  await handler(mockRequest({ body }), response);
  return { response, calls };
}

const ownRemove = await runRemove({ filename: `${handlerSession.filenamePrefix}cell-worksheet.pdf` });
assert.equal(ownRemove.response.statusCode, 200);
assert.deepEqual(ownRemove.response.json(), { removed: true });
assert.deepEqual(ownRemove.calls, ["GET", "DELETE"]);

const foreignSession = createFilestackUploadSession({
  env,
  user: { id: "another-teacher" },
  nowMs,
  nonce: "0123456789abcdef01234567",
});
const foreignRemove = await runRemove({ filename: `${foreignSession.filenamePrefix}cell-worksheet.pdf` });
assert.equal(foreignRemove.response.statusCode, 403);
assert.deepEqual(foreignRemove.calls, ["GET"]);

const unprefixedRemove = await runRemove({ filename: "cell-worksheet.pdf" });
assert.equal(unprefixedRemove.response.statusCode, 403);
assert.deepEqual(unprefixedRemove.calls, ["GET"]);

// Removal is authorized by ownership, not by Pro: a teacher whose Pro lapsed can still delete their own file.
const nonProOwner = { id: user.id, email: user.email };
assert.throws(() => assertUploadEntitlement({ role: "teacher", plan_tier: "free", subscription_status: "canceled" }));
const nonProRemove = await runRemove({ removeUser: nonProOwner, filename: `${handlerSession.filenamePrefix}old.pdf` });
assert.equal(nonProRemove.response.statusCode, 200);

console.warn = () => {};
const failedRemove = await runRemove({ filename: `${handlerSession.filenamePrefix}old.pdf`, deleteStatus: 403 });
console.warn = originalWarn;
assert.equal(failedRemove.response.statusCode, 502);

const badHandleRemove = await runRemove({ filename: "", body: { handle: "../etc/passwd" } });
assert.equal(badHandleRemove.response.statusCode, 400);
assert.deepEqual(badHandleRemove.calls, []);
const extraFieldRemove = await runRemove({ filename: "", body: { handle: "AbCdEfGhIjKlMnOpQrSt", url: "x" } });
assert.equal(extraFieldRemove.response.statusCode, 400);

console.log("Filestack resource upload tests passed.");
