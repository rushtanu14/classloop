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

export const genericSpeakerLabelPattern = /^(student|learner|participant|attendee|speaker|user|guest)\b/i;
export const liveCaptureSpeakerLabelPattern = /^unknown (?:in-person|meeting) voice \d+$/i;

const captionHeadingWordPattern = /^(?:the|a|an|my|our|your|their|his|her|this|that|these|those|final)$/i;
// Classroom heading nouns anywhere in the label ("Exit Ticket", "Warm Up", "Key Idea", "Do Now", "Part B").
const captionHeadingNounPattern =
  /^(?:answer|example|note|question|step|hint|tip|summary|idea|ticket|up|now|reminder|point|objective|goal|fact|recap|target|part|problem|exercise|section)s?$/i;
// Lowercase name particles ("Maria de la Cruz", "Anh van Dijk") do not make a name read as a sentence-case heading.
const nameParticlePattern = /^(?:de|del|della|der|di|da|das|do|dos|du|la|le|van|von|bin|binti|ibn|al|el|y|e)$/;

// "Danny Reyes", "danny reyes" and "张伟" read as names; caption headings like "The answer" or "Final Answer" do not.
export function looksLikeSpeakerName(label: string) {
  const words = label.replace(/\([^)]*\)/g, " ").split(/\s+/).filter(Boolean);
  if (words.length === 0 || captionHeadingWordPattern.test(words[0]) || words.some((word) => captionHeadingNounPattern.test(word))) return false;
  // Sentence case ("Key idea") is a heading; Title Case, all-lowercase and caseless names are not.
  const isUpper = (word: string) => /^[\p{Lu}\p{Lt}]/u.test(word);
  return !(isUpper(words[0]) && words.slice(1).some((word) => /^\p{Ll}/u.test(word) && !nameParticlePattern.test(word)));
}

// Inside a caption cue, "Step 1:", "The answer:" or "Part B:" continues the current turn; numbered generic or
// live-capture labels ("Speaker 2", "Unknown meeting voice 1") are still speakers. Shared with data.ts.
export function isCaptionHeadingLabel(label: string) {
  if (genericSpeakerLabelPattern.test(label) || liveCaptureSpeakerLabelPattern.test(label)) return false;
  return /\d/.test(label) || !looksLikeSpeakerName(label);
}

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
    // A cue's second caption line (no new speaker, or a heading such as "Step 1:") continues that cue's turn.
    if (cueStart !== undefined && cueHasSegment && previous) {
      const heading = groups.speaker && isCaptionHeadingLabel(groups.speaker.trim()) ? `${groups.speaker.trim()}: ` : "";
      if (!speaker || heading) {
        previous.text = `${previous.text} ${heading}${body}`;
        continue;
      }
    }
    const timestamp = groups.bracketTime ?? groups.bareTime;
    parsed.push({ speaker, start: timestamp ? parseTimestampSeconds(timestamp) : cueStart, text: body });
    cueHasSegment = true;
  }

  return createStructuredTranscriptFromSegments(parsed, options);
}
