import type { Account, AuthRole } from "./types";
import { normalizeEmail, uniqueText } from "./utils";

export const demoTeacherEmail = "teacher@classloop.demo";

export const demoStudentEmail = "maya@classloop.demo";

const teacherPasswordHash = "92d96446c5fa184300fb96631d4ca0b18e536cfab5c0da5eead1edb535190e84";

const studentPasswordHash = "fecc0c0136b0cc27f320c7bdf5ffb1f6b902f517595f243cfa07999ef9035fe7";

export const demoAccounts: Account[] = [
  {
    id: "demo-teacher",
    role: "teacher",
    email: demoTeacherEmail,
    name: "Ms. Rivera",
    passwordHash: teacherPasswordHash,
    createdAt: "2026-01-01T00:00:00.000Z",
    demo: true,
  },
  {
    id: "demo-student-maya",
    role: "student",
    email: demoStudentEmail,
    name: "Maya Chen",
    passwordHash: studentPasswordHash,
    createdAt: "2026-01-01T00:00:00.000Z",
    demo: true,
  },
];

export const cloudSignInTimeoutMs = 4000;

// Resolves null when the promise has not settled in time; the promise itself keeps running.
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: number | undefined;
  return Promise.race([
    promise.finally(() => window.clearTimeout(timer)),
    new Promise<null>((resolve) => {
      timer = window.setTimeout(() => resolve(null), ms);
    }),
  ]);
}

export function wait(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

// One message for an unknown email and a wrong password, so a shared computer does not reveal who has an account.
export const incorrectLoginMessage = "Email or password is incorrect.";

export const hostedLocalAccountMessage =
  "This demo is sample-only. Open the full ClassLoop app to create your own account.";

const passwordHashIterations = 600_000;

const pbkdf2HashPattern = /^pbkdf2\$(\d{1,8})\$([0-9a-f]{32})\$([0-9a-f]{64})$/;

function bytesToHex(bytes: ArrayBuffer | Uint8Array) {
  return Array.from(new Uint8Array(bytes))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function pbkdf2Hex(value: string, salt: Uint8Array<ArrayBuffer>, iterations: number) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(value), "PBKDF2", false, ["deriveBits"]);
  return bytesToHex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256));
}

export async function hashSecret(value: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${passwordHashIterations}$${bytesToHex(salt)}$${await pbkdf2Hex(value, salt, passwordHashIterations)}`;
}

// Accepts the versioned PBKDF2 format and legacy unsalted SHA-256 hex (demo accounts and older local accounts).
export async function verifySecret(value: string, storedHash: string) {
  const pbkdf2 = pbkdf2HashPattern.exec(storedHash);
  if (pbkdf2) {
    const iterations = Number(pbkdf2[1]);
    const salt = new Uint8Array((pbkdf2[2].match(/../g) ?? []).map((pair) => parseInt(pair, 16)));
    return iterations > 0 && (await pbkdf2Hex(value, salt, iterations)) === pbkdf2[3];
  }
  if (!/^[0-9a-f]{64}$/.test(storedHash)) return false;
  return bytesToHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))) === storedHash;
}

export function secretNeedsUpgrade(storedHash: string) {
  return !storedHash.startsWith(`pbkdf2$${passwordHashIterations}$`);
}

export function isDemoEmail(email: string) {
  const normalized = normalizeEmail(email);
  return normalized === normalizeEmail(demoTeacherEmail) || normalized === normalizeEmail(demoStudentEmail);
}

export function makeAccountId(role: AuthRole) {
  return `${role}-${crypto.randomUUID()}`;
}

export function mergeAccounts(accounts: Account[] = []) {
  const merged = new Map<string, Account>();
  [...demoAccounts, ...accounts].forEach((account) => {
    const submittedProductFeedbackKeys = Array.isArray(account.submittedProductFeedbackKeys)
      ? uniqueText(account.submittedProductFeedbackKeys).slice(-500)
      : [];
    merged.set(normalizeEmail(account.email), {
      ...account,
      email: normalizeEmail(account.email),
      submittedProductFeedbackKeys,
    });
  });
  return Array.from(merged.values());
}
