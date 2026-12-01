import { toDateInput } from "../data";

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const readManifestString = (value: unknown) => (typeof value === "string" ? value : undefined);

export function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

export function localDayKey(dateInput?: string | Date) {
  // Session dates are already the teacher's local calendar day; new Date("YYYY-MM-DD") would read them as UTC midnight.
  if (typeof dateInput === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dateInput)) return dateInput;
  const date = dateInput ? new Date(dateInput) : new Date();
  return Number.isNaN(date.getTime()) ? "" : toDateInput(date);
}

// Renders and stores student-typed links only as http(s); "docs.google.com/x" gains https://, anything else is dropped.
export function safeHttpUrl(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return "";
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

export function formatDate(date: string) {
  if (!date) return "No date";
  const localDate = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T12:00:00`) : new Date(date);
  // Cleared date inputs and free-text dates ("Date: Friday") must not throw and blank the app.
  if (Number.isNaN(localDate.getTime())) return date;
  return new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric" }).format(localDate);
}

export function uniqueText(items: string[]) {
  return Array.from(new Set(items.map((item) => item.trim()).filter(Boolean)));
}

export function csvEscape(value: string) {
  const clean = value ?? "";
  // Spreadsheets evaluate cells starting with = + - @ tab or CR as formulas; a leading quote keeps them as text.
  const safe = /^[=+\-@\t\r]/.test(clean) ? `'${clean}` : clean;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
