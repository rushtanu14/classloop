import type { ThemeKey, ThemeSettings } from "./types";

export const defaultTheme: ThemeSettings = {
  key: "classroom",
  accent: "#0f766e",
  imageUrl: "",
};

export const themePresets: Record<
  ThemeKey,
  {
    name: string;
    summary: string;
    accent: string;
    previewClass: string;
  }
> = {
  abyssal: {
    name: "Abyssal glass",
    summary: "Image-led, bioluminescent, high-contrast screens with cinematic depth.",
    accent: "#38bdf8",
    previewClass: "abyssal",
  },
  classroom: {
    name: "Classroom calm",
    summary: "Clean, warm, and easy to scan for daily school use.",
    accent: "#0f766e",
    previewClass: "classroom",
  },
  botanical: {
    name: "Botanical studio",
    summary: "Soft green visual backdrop with calm cards and a natural feel.",
    accent: "#16a34a",
    previewClass: "botanical",
  },
  graphite: {
    name: "Graphite focus",
    summary: "Dark, minimal workspace with bright accents and strong contrast.",
    accent: "#8b5cf6",
    previewClass: "graphite",
  },
};

// Label colour for text on an accent fill: white or near-black, whichever has more contrast (WCAG relative luminance).
export function readableTextOnAccent(accent: string) {
  const hex = /^#([0-9a-f]{6})$/i.exec(accent.trim())?.[1];
  if (!hex) return "#ffffff";
  const [r, g, b] = [0, 2, 4].map((offset) => {
    const channel = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const darkLuminance = 0.00205; // #020617, dark enough that mid-tone accents such as #8b5cf6 still reach 4.5:1
  return 1.05 / (luminance + 0.05) >= (luminance + 0.05) / (darkLuminance + 0.05) ? "#ffffff" : "#020617";
}

export const accentOptions = ["#0f766e", "#2563eb", "#38bdf8", "#8b5cf6", "#e11d48", "#f59e0b", "#16a34a"];

export function safeBackgroundUrl(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return "linear-gradient(transparent, transparent)";
  try {
    const parsed = new URL(trimmed, window.location.origin);
    const isLocalHttp = parsed.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname);
    if (!["https:", "data:", "blob:"].includes(parsed.protocol) && !isLocalHttp) {
      return "linear-gradient(transparent, transparent)";
    }
  } catch {
    return "linear-gradient(transparent, transparent)";
  }
  const sanitized = trimmed.replace(/["\\\n\r]/g, "");
  return `url("${sanitized}")`;
}
