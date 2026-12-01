import type { StructuredTranscript, TranscriptSegment } from "./types";

type TranscriptInputSegment = {
  start?: number;
  startSeconds?: number;
  end?: number;
  endSeconds?: number;
  text: string;
  speaker?: string;
};

const timestampPattern = String.raw`(?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d+)?`;
// Optional "[ts]" or bare "ts " prefix, then a "<v Name>" voice tag or a "Name:" label. "(?!\/\/)" keeps
// "see https://x" from being read as speaker "see https".
const speakerLinePattern = new RegExp(
  String.raw`^(?:\[(?<bracketTime>[^\]]+)\]\s*)?(?:(?<bareTime>${timestampPattern})\s+)?(?:<v[\s.](?<voice>[^>]+)>|(?<speaker>[^:\n]{2,80}):(?!\/\/)\s*)?(?<text>.+)$`,
  "i",
);
const cueTimingPattern = new RegExp(String.raw`^(${timestampPattern})(?:\s*-->\s*${timestampPattern}.*)?$`);

// Shared with data.ts and App.tsx: accents fold first so "José García" and "Jose Garcia" get the same id.
export function slugify(value: string, fallback: string) {
  const slug = value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return slug || fallback;
}

export function stripGenericSpeakerLabel(value: string) {
  return value
    .replace(/^\s*(student|learner|participant|attendee|speaker|user|guest)\s*\(([^)]+)\)\s*$/i, "$2")
    .replace(/^\s*(student|learner|participant|attendee|speaker|user|guest)\s*[-:#]?\s*/i, "")
    .replace(/^\(([^)]+)\)$/i, "$1")
    .trim();
}

function shortId(value: string, index: number) {
  return slugify(value, `segment-${index + 1}`).slice(0, 32);
}

function parseTimestampSeconds(value = "") {
  const parts = value.match(/\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  if (!parts.length) return undefined;
  if (parts.length >= 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0];
}

function normalizeSpeaker(value?: string, fallback = "Unknown speaker") {
  const cleaned = stripGenericSpeakerLabel(value ?? "");
  if (!cleaned || /(?:^|\s)https?$/i.test(cleaned) || cleaned.includes("-->")) return fallback;
  return cleaned;
}

export function formatTranscriptTime(seconds?: number) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return "";
  const rounded = Math.floor(seconds);
  const minutes = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${minutes}:${String(secs).padStart(2, "0")}`;
}

export function createStructuredTranscriptFromSegments(
  segments: TranscriptInputSegment[],
  options: {
    title?: string;
    source: StructuredTranscript["source"];
    model?: string;
    language?: string;
    durationSeconds?: number;
  },
): StructuredTranscript {
  const normalizedSegments: TranscriptSegment[] = segments
    .map((segment, index) => ({
      // The position keeps ids unique when two lines open the same way ("Maya Chen: yes"); ids are React keys.
      id: `transcript-${index + 1}-${shortId(`${segment.speaker ?? ""}-${segment.text}`, index)}`,
      speaker: normalizeSpeaker(segment.speaker),
      text: segment.text.replace(/\s+/g, " ").trim(),
      startSeconds: segment.start ?? segment.startSeconds,
      endSeconds: segment.end ?? segment.endSeconds,
    }))
    .filter((segment) => segment.text);

  return {
    title: options.title || "Meeting transcript",
    source: options.source,
    model: options.model,
    language: options.language,
    durationSeconds: options.durationSeconds,
    generatedAt: new Date().toISOString(),
    segments: normalizedSegments,
  };
}

export function createStructuredTranscriptFromText(
  text: string,
  options: {
    title?: string;
    source: StructuredTranscript["source"];
    model?: string;
    language?: string;
    durationSeconds?: number;
  },
): StructuredTranscript {
  const parsed: TranscriptInputSegment[] = [];
  let cueStart: number | undefined;
  let cueHasSegment = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      cueStart = undefined;
      cueHasSegment = false;
      continue;
    }
    // VTT/SRT headers, notes and cue numbers are structure, not speech.
    if (/^(?:WEBVTT|NOTE)\b/.test(line) || /^\d+$/.test(line)) continue;
    const timing = line.match(cueTimingPattern);
    if (timing) {
      cueStart = parseTimestampSeconds(timing[1]);
      cueHasSegment = false;
      continue;
    }

    const groups = line.match(speakerLinePattern)?.groups ?? {};
    const speaker = groups.voice ?? groups.speaker;
    const body = (groups.text ?? line).replace(/<\/v>$/i, "").replace(/^[-*]\s*/, "").trim();
    const previous = parsed[parsed.length - 1];
    // A cue's second caption line (no new speaker) continues that cue's turn.
    if (cueStart !== undefined && cueHasSegment && !speaker && previous) {
      previous.text = `${previous.text} ${body}`;
      continue;
    }
    const timestamp = groups.bracketTime ?? groups.bareTime;
    parsed.push({ speaker, start: timestamp ? parseTimestampSeconds(timestamp) : cueStart, text: body });
    cueHasSegment = true;
  }

  return createStructuredTranscriptFromSegments(parsed, options);
}
