import type {
  ActionItem,
  ImportQualityWarning,
  ParticipationEvent,
  PersonalDocsSummary,
  PersonalEmailDraft,
  PersonalMeeting,
  PersonalNextMeeting,
  PersonalTask,
  Resource,
  Session,
  SessionCaptureMode,
  SessionType,
  StructuredTranscript,
  Student,
  StudentFollowUp,
  StudentSubmission,
  TranscriptSource,
  UnmatchedParticipant,
} from "./types";
import { createStructuredTranscriptFromText } from "./transcript.js";

export const sampleTranscript = `Teacher: Today we are reviewing similar triangles and how AA similarity lets us prove triangles are similar when two angle pairs match.
Teacher: We will use proportions to find missing side lengths. Remember, corresponding sides need to be matched in the same order.
Maya: If two triangles share one angle and both have a right angle, is that enough for AA?
Teacher: Yes. The shared angle and the right angle give us two matching angle pairs.
Aarav: So if triangle ABC is similar to triangle DEF, AB over DE should equal AC over DF?
Teacher: Exactly. Keep the corresponding sides aligned.
Jordan: I keep cross-multiplying wrong. I put 6 over x equals 9 over 12, then I multiply 6 times 9 instead of 6 times 12.
Teacher: Great catch. Cross products are diagonal, so 6 times 12 equals 9 times x.
Sofia: The scale factor from the small triangle to the big one is 3 over 2, so the missing side should be 15.
Teacher: Nice answer. Explain why.
Sofia: Because 10 times 3 over 2 is 15, and the matching side grew by that scale factor.
Teacher: Priya, I see you are here but quiet today. I will send you a practice set and you can check in after class.
Teacher: Ethan is absent. He needs the catch-up recap and the review video.
Teacher: Homework is problems 7-12 on the similar triangles worksheet. Due Friday.
Teacher: Resource link: https://example.com/similar-triangles-review`;

export const sampleNotes = `Geometry review with some algebra cleanup.
Need to reinforce:
- AA similarity from two matching angles
- Corresponding sides must stay in the same order
- Cross multiplication errors
- Homework problems 7-12 due Friday
- Ethan absent, Priya quiet, Jordan needs cross-multiplication reminder`;

export const sampleRoster = `Maya Chen, maya@classloop.demo
Aarav Patel, aarav@classloop.demo
Jordan Lee, jordan@classloop.demo
Sofia Ramirez, sofia@classloop.demo
Ethan Brooks, ethan@classloop.demo
Priya Shah, priya@classloop.demo`;

export type ImportDraftInput = {
  title: string;
  template: SessionType;
  transcript: string;
  notes: string;
  roster: string;
  resources: string;
  captureMode?: SessionCaptureMode;
  captureSourceLabel?: string;
  captureDurationSeconds?: number;
  transcriptSource?: TranscriptSource;
  structuredTranscript?: StructuredTranscript;
  now?: Date;
};

export type TranscriptTextFile = {
  name?: string;
  size?: number;
  text: () => Promise<string>;
};

const avatarColors = ["#f59e0b", "#0ea5e9", "#8b5cf6", "#10b981", "#ef4444", "#14b8a6", "#6366f1", "#d946ef"];

// Below the 3.5 MB cloud-state body limit, so an imported session can still sync; a stray log would freeze the tab.
export const transcriptFileMaxBytes = 2_000_000;

export async function readTranscriptFileText(file: TranscriptTextFile) {
  if ((file.size ?? 0) > transcriptFileMaxBytes) {
    throw new Error(
      `${file.name || "That file"} is larger than 2 MB. Choose the meeting transcript (.txt, .vtt, or .srt) or paste the transcript text.`,
    );
  }
  return file.text();
}

// A todo or in-progress follow-up counts as overdue once its YYYY-MM-DD due date is before the teacher's local today.
export function isFollowUpOverdue(followUp: Pick<StudentFollowUp, "status" | "dueDate">, today = toDateInput(new Date())) {
  if (followUp.status === "overdue") return true;
  if (followUp.status !== "todo" && followUp.status !== "in_progress") return false;
  return /^\d{4}-\d{2}-\d{2}$/.test(followUp.dueDate ?? "") && followUp.dueDate < today;
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function slugify(value: string, fallback: string) {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return slug || fallback;
}

function unique<T>(items: T[]) {
  return Array.from(new Set(items));
}

function normalizeSpeakerName(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "") // fold Latin accents so "José" matches "Jose"; keep marks other scripts need
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
}

function compactSpeakerName(value: string) {
  return normalizeSpeakerName(value).replace(/\s+/g, "");
}

const genericSpeakerLabelPattern = /^(student|learner|participant|attendee|speaker|user|guest)\b/i;
const complianceMetadataLabelPattern =
  /^(privacy|support|data retention|terms|eula|child appropriate safety|recording consent|consent|legal|security)\b.*\b(note|reminder|contact|notice|policy|guidance)\b/i;
const staffOrBotSpeakerPattern =
  /\b(bot|notetaker|note taker|recorder|transcriber|host|cohost|co-host|moderator|admin|organizer|staff|faculty|admissions|panelist|presenter|teacher|instructor|professor)\b/i;
const botSpeakerPattern = /\b(bot|notetaker|note taker|recorder|transcriber)\b/i;
// "AI" marks a bot only as the whole label or after another word ("Zoom AI Companion", "Otter.ai"), never as a leading given name ("Ai Tanaka").
const aiBotSpeakerPattern = /^\s*ai\s*$|.\bai\b/i;
const zoomChatHeaderPattern =
  /^\s*\|?\s*(\d{1,2}:\d{2}:\d{2})\s+From\s+(.+?)\s+To\s+(.+?):\s*(.*)$/i;
const pronounSuffixPattern =
  /\s*\(((?:she|her|hers|he|him|his|they|them|theirs|ze|zir|zie|hir|xe|xem)(?:\s*[/,]\s*(?:she|her|hers|he|him|his|they|them|theirs|ze|zir|zie|hir|xe|xem))+?)\)\s*$/i;

function stripGenericSpeakerLabel(value: string) {
  return value
    .replace(/^\s*(student|learner|participant|attendee|speaker|user|guest)\s*\(([^)]+)\)\s*$/i, "$2")
    .replace(/^\s*(student|learner|participant|attendee|speaker|user|guest)\s*[-:#]?\s*/i, "")
    .replace(/^\(([^)]+)\)$/i, "$1")
    .trim();
}

function cleanSpeakerLabel(value: string) {
  return value
    .replace(/\s+/g, " ")
    .replace(/^\[(?:chat|private chat|direct message)\]\s*/i, "")
    .replace(pronounSuffixPattern, "")
    .trim();
}

function isClassLoopLiveCaptureSpeakerLabel(value: string) {
  return /^unknown (?:in-person|meeting) voice \d+$/i.test(cleanSpeakerLabel(value));
}

function isPrivateMessageLine(line: string) {
  const zoomChat = line.match(zoomChatHeaderPattern);
  return (
    /^\s*(?:\[[^\]]+\]\s*)?\[(?:private chat|direct message|dm)\]/i.test(line) ||
    Boolean(zoomChat && !/^everyone(?:\s+in\s+(?:the\s+)?meeting)?$/i.test(zoomChat[3].trim()))
  );
}

// The AI test runs on the stripped label so "Student (Ai Tanaka)" is read as the name "Ai Tanaka", not "(" + "Ai".
function isStaffOrBotSpeaker(speaker: string) {
  return staffOrBotSpeakerPattern.test(speaker) || aiBotSpeakerPattern.test(stripGenericSpeakerLabel(speaker));
}

function isBotSpeaker(speaker: string) {
  return botSpeakerPattern.test(speaker) || aiBotSpeakerPattern.test(stripGenericSpeakerLabel(speaker));
}

function stripPrivateMessages(text: string) {
  const kept: string[] = [];
  let inPrivateZoomMessage = false;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (zoomChatHeaderPattern.test(trimmed)) inPrivateZoomMessage = isPrivateMessageLine(trimmed);
    else if (!trimmed || isTimestampLine(trimmed)) inPrivateZoomMessage = false;
    // A Zoom DM header owns the message lines under it until the next header or a blank line.
    if (inPrivateZoomMessage || isPrivateMessageLine(trimmed)) continue;
    kept.push(line);
  }
  return kept.join("\n");
}

function isAmbiguousGenericSpeaker(speaker: string) {
  const cleaned = cleanSpeakerLabel(speaker).trim();
  const stripped = stripGenericSpeakerLabel(cleaned);
  return Boolean(
    genericSpeakerLabelPattern.test(cleaned) &&
      (!stripped || /^\d+$/.test(stripped) || /^(one|two|three|four|five|six|seven|eight|nine|ten)$/i.test(stripped)),
  );
}

function isJunkPersonLabel(value: string) {
  const normalized = normalizeSpeakerName(value);
  const compact = compactSpeakerName(value);
  return Boolean(
    !normalized ||
      /^(?:class|course|period|section|room|roster|students?|participants?|attendance|assignment|homework|worksheet|meeting|recording|transcript)$/i.test(
        normalized,
      ) ||
      /^(?:\d+|[a-z]{1,3}\d+|\d+[a-z]{1,3})$/i.test(compact)
  );
}

function hasNameLikeToken(value: string) {
  return value
    .split(/\s+/)
    .some((token) => /^\p{L}[\p{L}\p{M}.'-]{1,}$/u.test(token.replace(/^[^\p{L}]+|[^\p{L}\p{M}]+$/gu, "")));
}

function isChatLine(line: string) {
  return (
    /^\s*(?:\[[^\]]+\]\s*)?\[(?:chat|private chat|direct message|dm)\]/i.test(line) ||
    zoomChatHeaderPattern.test(line)
  );
}

function isNonInstructionalChatText(text: string, sourceLine = "") {
  const normalized = text
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/[^\p{L}\p{N}\s?]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  if (isPrivateMessageLine(sourceLine)) return true;
  if (!normalized) return true;
  if (
    /^(hi|hello|hey)(?:\s+again)?$|^(thanks|thank you|yes|yeah|yep|no|nope|ok|okay|cool|great|same|agreed|bye|brb|l(?:ol)+|lmao|rofl|ha(?:ha)+|no idea)$/i.test(
      normalized,
    )
  ) {
    return true;
  }
  if (/^(?:yes|yeah|yep|ok|okay|same)\s+(?:lol+|ha(?:ha)+)$/i.test(normalized)) return true;
  if (/^(?:wait\s+)?what\s+page$/i.test(normalized) || /^\d{1,4}$/.test(normalized)) return true;
  if (/\b(wifi|wi fi|internet|audio|microphone|mic|camera|hear me|can't hear|cannot hear|screen share|screenshare|zoom link|logged out|connection)\b/i.test(normalized)) {
    return true;
  }
  if (
    /\b(subscribe|my channel|meme|rickroll|lunch early|what game|playing today|already finished old homework)\b/i.test(normalized) ||
    /\b(inaudible|unintelligible|garbled|audio unclear|transcript unclear)\b/i.test(normalized)
  ) {
    return true;
  }
  const words = normalized.split(" ").filter(Boolean);
  const fillerCount = words.filter((word) => /^(um|uh|erm|hmm|yeah|okay|ok|like|so)$/.test(word)).length;
  if (words.length <= 10 && fillerCount / Math.max(1, words.length) >= 0.45) return true;
  return false;
}

function isPlausibleTranscriptSpeakerLabel(value: string) {
  const cleaned = cleanSpeakerLabel(value);
  if (isClassLoopLiveCaptureSpeakerLabel(cleaned)) return true;

  const stripped = stripGenericSpeakerLabel(cleaned);
  const normalized = normalizeSpeakerName(stripped);
  const tokens = stripped.split(/\s+/).filter(Boolean);
  if (!normalized || !tokens.length || tokens.length > 5) return false;
  if (isJunkPersonLabel(stripped) || !hasNameLikeToken(stripped)) return false;
  if (/^[^\p{L}\p{N}]+/u.test(stripped) && tokens.length === 1) return false;
  if (genericSpeakerLabelPattern.test(cleaned)) return true;
  if (tokens.length <= 3) return true;

  const hasSentenceWords = tokens.some((token) => /^\p{Ll}{2,}$/u.test(token));
  if (hasSentenceWords) return false;

  const nameLikeTokens = tokens.filter((token) => /^\p{Ll}?[\p{Lu}\p{Lt}\p{Lo}\p{N}]/u.test(token));
  return nameLikeTokens.length / tokens.length >= 0.5;
}

function normalizedSpeakerCandidates(value: string) {
  const candidates = [value, stripGenericSpeakerLabel(value)];
  for (const match of value.matchAll(/\(([^)]+)\)/g)) {
    candidates.push(match[1]);
  }
  return unique(candidates.map(normalizeSpeakerName).filter(Boolean));
}

function isTranscriptMetadataSpeaker(speaker: string) {
  const normalized = normalizeSpeakerName(speaker);
  return (
    !normalized ||
    complianceMetadataLabelPattern.test(normalized) ||
    /^(teacher|instructor|professor|facilitator|host|class|course|section|period|room|roster|classloop|meeting title|meeting date|meeting id|meeting passcode|passcode|date|duration|participants?|transcript|transcription|recording|audio|chat|question|questions|answer|answers|summary|agenda|topic|topics|resources?|links?|name|email|attendance|zoom names?|student access|speaker|speakers|speaker matching|transcript speaker matching|start time|end time|timezone|language|notes|practice problems?|skills? to reinforce|common mistakes?|project or repo|debug targets?|workshop deliverable|decisions? made|owners?|next checkpoint|peer questions?|practice goals?|google classroom course|classroom course|section period|course code|imported classroom items?|zoom cloud meeting|zoom meeting|raw zoom transcript)$/i.test(
      normalized,
    ) ||
    /^\d+$/.test(normalized) ||
    /\d{1,2}\s+\d{2}/.test(normalized) ||
    // Date labels ("Mon", "Tue Apr 28"), not multi-word names like "Sun Li".
    (/^(mon|tue|wed|thu|fri|sat|sun)\b/i.test(normalized) && (!normalized.includes(" ") || /\d/.test(normalized)))
  );
}

function isTeacherLikeSpeaker(speaker: string) {
  const normalized = normalizeSpeakerName(speaker);
  return /^(ms|mrs|mr|mx|dr|prof|professor)\s+\p{L}/iu.test(normalized);
}

type SpeakerLine = {
  speaker: string;
  text: string;
  line: string;
};

function parseSpeakerLine(line: string): SpeakerLine | null {
  const trimmed = line.trim();
  if (isPrivateMessageLine(trimmed)) return null;
  const vttVoice = trimmed.match(/^(?:<v\s+([^>]+)>|<v\.([^>]+)>)(.*?)$/i);
  if (vttVoice) {
    const speaker = cleanSpeakerLabel(vttVoice[1] || vttVoice[2] || "");
    const text = vttVoice[3].replace(/<\/v>$/i, "").trim();
    if (
      speaker &&
      text &&
      !isTranscriptMetadataSpeaker(speaker) &&
      !isTeacherLikeSpeaker(speaker) &&
      !isStaffOrBotSpeaker(speaker) &&
      isPlausibleTranscriptSpeakerLabel(speaker)
    ) {
      return { speaker, text, line: trimmed };
    }
  }

  const match = trimmed.match(
    /^(?:\[[^\]]+\]\s*)?(?:(?:\d{1,2}:)?\d{1,2}:\d{2}(?:\.\d+)?\s+)?([^:\n]{2,80}):\s*(.+)$/i,
  );
  if (!match) return null;
  const speaker = cleanSpeakerLabel(match[1]);
  if (
    !speaker ||
    /^https?$/i.test(speaker) ||
    /-->|webvtt|zoom meeting|recording transcript/i.test(speaker) ||
    !/\p{L}/u.test(speaker) ||
    isTranscriptMetadataSpeaker(speaker) ||
    isTeacherLikeSpeaker(speaker) ||
    isStaffOrBotSpeaker(speaker) ||
    !isPlausibleTranscriptSpeakerLabel(speaker)
  ) {
    return null;
  }
  return { speaker, text: match[2].trim(), line: trimmed };
}

function isTimestampLine(line: string) {
  return /^(?:\d{1,2}:)?\d{1,2}:\d{2}(?:\.\d+)?(?:\s*-->\s*(?:\d{1,2}:)?\d{1,2}:\d{2}(?:\.\d+)?)?$/.test(
    line.trim(),
  ) || /^\d{1,2}\/\d{1,2}\/\d{2,4},?\s+\d{1,2}:\d{2}/.test(line.trim());
}

function isLikelySpeakerNameLine(line: string) {
  const trimmed = stripGenericSpeakerLabel(line.trim());
  const normalized = normalizeSpeakerName(trimmed);
  return Boolean(
    trimmed &&
      !/^webvtt$/i.test(trimmed) &&
      normalized.split(" ").length <= 5 &&
      /^\p{L}[\p{L}\p{M} .'-]+$/u.test(trimmed) &&
      !isTranscriptMetadataSpeaker(trimmed) &&
      !isTeacherLikeSpeaker(trimmed),
  );
}

export function extractTranscriptSpeakers(text: string) {
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  const parsedLines: SpeakerLine[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line) continue;

    if (isTimestampLine(line)) {
      const cueLines: string[] = [];
      let cursor = index + 1;
      while (cursor < lines.length && lines[cursor] && !isTimestampLine(lines[cursor])) {
        cueLines.push(lines[cursor]);
        cursor += 1;
      }
      if (cueLines.length > 0) {
        const parsedCue = parseSpeakerLine(cueLines[0]);
        if (parsedCue) {
          const continuation = cueLines.slice(1).join(" ").replace(/<\/v>$/i, "").trim();
          const cueText = [parsedCue.text, continuation].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
          parsedLines.push({
            speaker: parsedCue.speaker,
            text: cueText,
            line: `${parsedCue.speaker}: ${cueText}`,
          });
        }
        index = cursor - 1;
        continue;
      }
    }

    const zoomChat = line.match(zoomChatHeaderPattern);
    if (zoomChat) {
      const speaker = cleanSpeakerLabel(zoomChat[2]);
      const target = zoomChat[3].trim();
      const messageLines = [zoomChat[4]].filter(Boolean);
      let cursor = index + 1;
      while (cursor < lines.length && lines[cursor] && !zoomChatHeaderPattern.test(lines[cursor])) {
        messageLines.push(lines[cursor]);
        cursor += 1;
      }
      const message = messageLines.join(" ").replace(/\s+/g, " ").trim();
      if (
        /^everyone(?:\s+in\s+(?:the\s+)?meeting)?$/i.test(target) &&
        speaker &&
        message &&
        !isTranscriptMetadataSpeaker(speaker) &&
        !isTeacherLikeSpeaker(speaker) &&
        !isStaffOrBotSpeaker(speaker) &&
        isPlausibleTranscriptSpeakerLabel(speaker)
      ) {
        parsedLines.push({ speaker, text: message, line: `[Chat] ${speaker}: ${message}` });
      }
      index = cursor - 1;
      continue;
    }

    const parsed = parseSpeakerLine(line);
    if (parsed) {
      parsedLines.push(parsed);
      continue;
    }

    let nextIndex = index + 1;
    while (nextIndex < lines.length && !lines[nextIndex]) nextIndex += 1;
    let afterNextIndex = nextIndex + 1;
    while (afterNextIndex < lines.length && !lines[afterNextIndex]) afterNextIndex += 1;
    const next = lines[nextIndex] ?? "";
    const afterNext = lines[afterNextIndex] ?? "";
    if (isLikelySpeakerNameLine(line) && isTimestampLine(next) && afterNext && !isTimestampLine(afterNext)) {
      parsedLines.push({
        speaker: stripGenericSpeakerLabel(line),
        text: afterNext,
        line: `${line}: ${afterNext}`,
      });
      index = afterNextIndex;
    }
  }

  return parsedLines.filter((line) => !isTranscriptMetadataSpeaker(line.speaker));
}

function transcriptLineStats(text: string) {
  const lines = text.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const parsed = extractTranscriptSpeakers(text);
  const rawSpeakerLines = lines.filter((line) => /:\s*\S+/.test(line));
  const chatLines = parsed.filter((line) => isChatLine(line.line));
  const nonInstructionalLines = parsed.filter((line) => isNonInstructionalChatText(line.text, line.line));
  const rawGenericSpeakerLines = rawSpeakerLines.filter((line) => {
    const speaker = line.match(/^(?:\[[^\]]+\]\s*)?([^:\n]{2,80}):\s*(.+)$/i)?.[1] ?? "";
    return speaker && isAmbiguousGenericSpeaker(speaker);
  });
  const genericSpeakerLines = [...parsed.filter((line) => isAmbiguousGenericSpeaker(line.speaker)), ...rawGenericSpeakerLines];
  const staffOrBotLines = lines.filter((line) => {
    const speaker = line.match(/^(?:\[[^\]]+\]\s*)?([^:\n]{2,80}):\s*(.+)$/i)?.[1] ?? "";
    return speaker && isStaffOrBotSpeaker(speaker);
  });
  const privateLines = lines.filter(isPrivateMessageLine);
  return { lines, parsed, rawSpeakerLines, chatLines, nonInstructionalLines, genericSpeakerLines, staffOrBotLines, privateLines };
}

function duplicateRosterNames(students: Student[]) {
  const counts = new Map<string, number>();
  students.forEach((student) => {
    const normalized = normalizeSpeakerName(student.name);
    if (!normalized) return;
    counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
  });
  return Array.from(counts.entries())
    .filter(([, count]) => count > 1)
    .map(([name]) => name);
}

function isLikelyNoisyAsr(text: string) {
  const parsed = extractTranscriptSpeakers(text);
  const unclearParsedCount = parsed.filter((line) =>
    /\b(inaudible|unintelligible|garbled|audio unclear|transcript unclear|unknown speaker)\b/i.test(line.text),
  ).length;
  if (unclearParsedCount >= 2 && unclearParsedCount / Math.max(1, parsed.length) >= 0.25) return true;
  const substantive = parsed.filter((line) => !isNonInstructionalChatText(line.text, line.line));
  if (!substantive.length) {
    const words = text.toLowerCase().match(/[a-z']+/g) ?? [];
    if (words.length < 20) return false;
    const fillerWords = words.filter((word) => /^(um|uh|erm|hmm|yeah|okay|ok|like|so)$/.test(word)).length;
    const unclearMarkers = (
      text.match(/\b(inaudible|unintelligible|garbled|audio unclear|transcript unclear|unknown speaker)\b/gi) ?? []
    ).length;
    return unclearMarkers >= 2 || fillerWords / words.length > 0.16;
  }
  const samples = substantive.length ? substantive.map((line) => line.text) : [text];
  const noisySamples = samples.filter((sample) => {
    const words = sample.toLowerCase().match(/[a-z']+/g) ?? [];
    if (!words.length) return true;
    const fillerWords = words.filter((word) => /^(um|uh|erm|hmm|yeah|okay|ok|like|so)$/.test(word)).length;
    const unclearMarkers = (
      sample.match(/\b(inaudible|unintelligible|garbled|audio unclear|transcript unclear|unknown speaker)\b/gi) ?? []
    ).length;
    const shortWords = words.filter((word) => word.length <= 2).length;
    const punctuationCount = (sample.match(/[.?!]/g) ?? []).length;
    return unclearMarkers > 0 || fillerWords / words.length > 0.3 || (words.length >= 12 && shortWords / words.length > 0.45 && punctuationCount < 2);
  }).length;
  return noisySamples >= Math.max(2, Math.ceil(samples.length * 0.5));
}

function importQualityWarnings(
  sessionText: string,
  roster: Student[],
  hasExplicitRoster: boolean,
  skippedRosterRows: string[] = [],
  ambiguousSpeakers: string[] = [],
): ImportQualityWarning[] {
  const stats = transcriptLineStats(sessionText);
  const warnings: ImportQualityWarning[] = [];
  const parsedCount = stats.parsed.length;
  const chatOnly = parsedCount > 0 && stats.chatLines.length / Math.max(1, parsedCount) >= 0.75;
  const duplicateNames = duplicateRosterNames(roster);
  const blankEmailCount = roster.filter((student) => !student.email.trim()).length;

  if (!roster.length) {
    warnings.push({
      id: "no-students-detected",
      severity: "blocking",
      title: "No students were detected yet",
      message:
        "ClassLoop could not find any usable student names from the roster or transcript. Paste at least one student name before publishing student dashboards.",
      source: hasExplicitRoster ? "Roster parse returned 0 students" : "No roster and no transcript-estimated students",
    });
  } else if (!hasExplicitRoster) {
    warnings.push({
      id: "estimated-roster",
      severity: "blocking",
      title: "Roster still needs teacher confirmation",
      message:
        "These students were estimated from transcript speaker names. Add the real roster, confirm aliases, and attach student emails before publishing student dashboards.",
      source: `${roster.length} estimated student${roster.length === 1 ? "" : "s"} from transcript speakers`,
    });
  }

  if (duplicateNames.length > 0) {
    warnings.push({
      id: "duplicate-roster-names",
      severity: "blocking",
      title: "Duplicate student names need review",
      message:
        "Two or more roster rows share the same student name. Add aliases or adjust the roster before publishing so ClassLoop does not attach the same transcript speaker to multiple dashboards.",
      source: `${duplicateNames.length} duplicate roster name${duplicateNames.length === 1 ? "" : "s"} detected`,
    });
  }

  if (stats.genericSpeakerLines.length > 0 && hasExplicitRoster) {
    warnings.push({
      id: "generic-speaker-labels",
      severity: "blocking",
      title: "Generic speaker labels need review",
      message:
        "This transcript uses labels like Student or Speaker without a reliable name. Link those lines to the roster or keep them class-level before publishing student dashboards.",
      source: `${stats.genericSpeakerLines.length} generic speaker line${stats.genericSpeakerLines.length === 1 ? "" : "s"} detected`,
    });
  }

  if (isLikelyNoisyAsr(sessionText)) {
    warnings.push({
      id: "noisy-asr",
      severity: "blocking",
      title: "Transcript looks noisy",
      message:
        "The transcript appears to contain garbled or filler-heavy automatic speech recognition. Add teacher notes or clean the key section before publishing.",
      source: "Noisy ASR heuristic",
    });
  }

  if (chatOnly) {
    warnings.push({
      id: "chat-only",
      severity: "warning",
      title: "Chat-only import",
      message:
        "Most detected lines came from chat. ClassLoop will keep participation signals unapproved until you confirm they represent meaningful student participation.",
      source: `${stats.chatLines.length} chat line${stats.chatLines.length === 1 ? "" : "s"} detected`,
    });
  }

  if (stats.nonInstructionalLines.length > 0) {
    warnings.push({
      id: "non-instructional-noise",
      severity: "info",
      title: "Non-instructional transcript noise ignored",
      message:
        "Greetings, reactions, social chatter, connection problems, and unclear fragments were kept out of student participation.",
      source: `${stats.nonInstructionalLines.length} low-value line${stats.nonInstructionalLines.length === 1 ? "" : "s"} filtered`,
    });
  }

  if (stats.privateLines.length > 0) {
    warnings.push({
      id: "private-chat-artifacts",
      severity: "warning",
      title: "Private chat artifacts ignored",
      message:
        "Direct-message or private-chat fragments were ignored for speaker matching and participation to avoid exposing private context.",
      source: `${stats.privateLines.length} private line${stats.privateLines.length === 1 ? "" : "s"} detected`,
    });
  }

  if (stats.staffOrBotLines.length > 0) {
    warnings.push({
      id: "staff-or-bot-speakers",
      severity: "info",
      title: "Staff or bot speakers filtered",
      message:
        "Host, staff, faculty, or notetaker lines were kept out of student participation. Review resources separately if those lines included links.",
      source: `${stats.staffOrBotLines.length} staff/bot line${stats.staffOrBotLines.length === 1 ? "" : "s"} detected`,
    });
  }

  if (!parsedCount && stats.rawSpeakerLines.length > 0) {
    warnings.push({
      id: "unusable-speaker-lines",
      severity: "warning",
      title: "Speaker labels were not usable",
      message:
        "The import had speaker-like lines, but they looked like metadata, staff, bots, private messages, or unsupported labels. Review the draft as a class-level summary.",
      source: `${stats.rawSpeakerLines.length} speaker-like line${stats.rawSpeakerLines.length === 1 ? "" : "s"} skipped`,
    });
  }

  if (skippedRosterRows.length > 0) {
    warnings.push({
      id: "roster-rows-skipped",
      severity: "warning",
      title: "Some roster rows did not become students",
      message: `Check these rows for a missing name or email, then fix the roster or add the student manually: ${skippedRosterRows
        .slice(0, 3)
        .map((row) => `"${shortText(row, 48)}"`)
        .join(", ")}${skippedRosterRows.length > 3 ? ", ..." : ""}.`,
      source: `${skippedRosterRows.length} roster row${skippedRosterRows.length === 1 ? "" : "s"} skipped`,
    });
  }

  if (ambiguousSpeakers.length > 0) {
    warnings.push({
      id: "ambiguous-speaker-labels",
      severity: "warning",
      title: "Some speaker names match more than one student",
      message:
        "Labels like a shared first name or initial were not credited to any student. Link each one to the right student before publishing.",
      source: `${ambiguousSpeakers.length} ambiguous speaker label${ambiguousSpeakers.length === 1 ? "" : "s"}: ${ambiguousSpeakers
        .slice(0, 3)
        .join(", ")}`,
    });
  }

  if (blankEmailCount > 0) {
    warnings.push({
      id: "missing-student-emails",
      severity: "warning",
      title: "Some students do not have emails yet",
      message:
        "Student dashboards can still be reviewed, but recap delivery and account linking will stay incomplete until those roster emails are added.",
      source: `${blankEmailCount} student${blankEmailCount === 1 ? "" : "s"} missing email`,
    });
  }

  return warnings;
}

// The teacher's calendar day (local), not the UTC day: App's localDayKey compares these strings as-is.
function toDateInput(date: Date) {
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function nextFriday(now: Date) {
  const date = new Date(now);
  const day = date.getDay();
  const offset = (5 - day + 7) % 7 || 7;
  date.setDate(date.getDate() + offset);
  return toDateInput(date);
}

function isRosterMetadataText(value: string) {
  const normalized = normalizeSpeakerName(value);
  return (
    !normalized ||
    /^(class roster|roster|demo session|teacher|instructor|facilitator|period|student name email|student name|name email|student email|students?|participants?)\b/i.test(
      normalized,
    ) ||
    // Term labels ("Fall semester", "Spring"), not students named Summer or Autumn.
    /^(spring|fall|winter|summer)(?:\s+(?:term|semester|session|quarter|cohort|camp|roster|class|program)\b|$)/i.test(normalized) ||
    /\b(period|spring|fall|winter|summer)\s+\d{1,4}\b/i.test(normalized) ||
    isTeacherLikeSpeaker(value)
  );
}

function cleanRosterNameChunk(value: string) {
  let text = value
    .replace(/\r/g, "\n")
    .replace(/["“”]+/g, " ")
    .replace(/[|<>;,]+/g, "\n")
    .replace(/[–—]/g, " ");

  text = text.replace(/[\s\S]*#?\s*(?:student\s*)?name\s*email\s*/i, "");
  const segments = text
    .split(/\n+/)
    .map((segment) => segment.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .filter((segment) => !isRosterMetadataText(segment));
  const candidate = segments[segments.length - 1] ?? text;
  return candidate
    .replace(/^\s*#?\s*(?:student\s*)?\d+[\s.)-]*/i, "")
    .replace(/^\s*(?:student|learner)\s+/i, "")
    .replace(/\b(?:first|last|student|name|email)\b/gi, " ")
    .replace(/[#()[\]{}]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

type RosterEntry = {
  name: string;
  email: string;
  aliases?: string[];
};

function rosterCells(value: string) {
  return unique(
    value
      .split(/[,\t|;]+/)
      .map((part) => cleanRosterNameChunk(part))
      .filter(Boolean)
      .filter((part) => !/^\d+$/.test(part))
      .filter((part) => !/@/.test(part))
      .filter((part) => !isRosterMetadataText(part)),
  );
}

function mergeDuplicateEmailEntries(entries: RosterEntry[]) {
  const merged: RosterEntry[] = [];
  const byEmail = new Map<string, RosterEntry>();
  entries.forEach((entry) => {
    // Rows without an email are separate students; only a shared non-empty email means the same student.
    const existing = entry.email ? byEmail.get(entry.email) : undefined;
    if (!existing) {
      const kept = { ...entry, aliases: unique(entry.aliases ?? []) };
      merged.push(kept);
      if (entry.email) byEmail.set(entry.email, kept);
      return;
    }
    const alternateName = normalizeSpeakerName(existing.name) === normalizeSpeakerName(entry.name) ? [] : [entry.name];
    existing.aliases = unique([...(existing.aliases ?? []), ...alternateName, ...(entry.aliases ?? [])]);
  });
  return merged;
}

const rosterHeaderCellPattern = {
  first: /^\s*(?:first|given)(?:\s*name)?\s*$/,
  last: /^\s*(?:last|family|sur)(?:\s*name)?\s*$|^\s*surname\s*$/,
};

function parseDelimitedRosterRows(roster: string) {
  const entries: RosterEntry[] = [];
  let lastNameFirst = false;
  roster
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .forEach((line) => {
      const emails = line.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,24}/gi) ?? [];
      if (!emails.length) {
        const headerCells = line.toLowerCase().replace(/["']/g, "").split(/[,\t|;]+/);
        const firstIndex = headerCells.findIndex((cell) => rosterHeaderCellPattern.first.test(cell));
        const lastIndex = headerCells.findIndex((cell) => rosterHeaderCellPattern.last.test(cell));
        if (firstIndex >= 0 && lastIndex >= 0) {
          lastNameFirst = lastIndex < firstIndex;
          return;
        }
        // A name-only row ("Jordan Lee", added before an email is known) is kept when it reads like a name:
        // 2-4 capitalised words and no label colon or digits, so lines like "Malformed row with no email" stay out.
        const [firstCell = "", ...otherCells] = line.split(/[,\t|;]+/);
        const name = cleanRosterNameChunk(firstCell);
        if (
          !/[:\d]/.test(firstCell) &&
          /^\p{Lu}[\p{L}\p{M}.'-]*(?:\s+\p{Lu}[\p{L}\p{M}.'-]*){1,3}$/u.test(name) &&
          !isRosterMetadataText(line) &&
          !isRosterLabelLine(line) &&
          isPlausibleRosterName(name)
        ) {
          entries.push({ name, email: "", aliases: rosterCells(otherCells.join(",")) });
        }
        return;
      }
      if (emails.length !== 1 || isRosterMetadataText(line)) return;
      const email = emails[0].toLowerCase();
      const emailStart = line.toLowerCase().indexOf(email);
      const beforeEmail = line.slice(0, emailStart);
      let nameCells = rosterCells(beforeEmail);
      let aliasCells = rosterCells(line.slice(emailStart + emails[0].length));
      if (!nameCells.length) {
        // Email-first rows ("maya@x.edu, Maya Chen" or "maya@x.edu,Maya,Chen") take the name from the cells after the email.
        const splitName = aliasCells.length >= 2 && !aliasCells[0].includes(" ") && !aliasCells[1].includes(" ");
        nameCells = aliasCells.slice(0, splitName ? 2 : 1);
        aliasCells = aliasCells.slice(nameCells.length);
      }
      if (lastNameFirst && nameCells.length === 2) nameCells = [nameCells[1], nameCells[0]];
      const name = nameCells.join(" ").replace(/\s+/g, " ").trim() || cleanRosterNameChunk(beforeEmail);
      if (isPlausibleRosterName(name)) entries.push({ name, email, aliases: aliasCells });
    });

  // Name-only rows count only alongside email rows; a roster with no emails uses the line-by-line fallback.
  return entries.some((entry) => entry.email) ? mergeDuplicateEmailEntries(entries) : [];
}

// Header and title rows ("First Name,Last Name,Email", "Scratch Club roster export", "Algebra Section A") are expected to produce no student.
function isRosterLabelLine(line: string) {
  if (line.includes("@")) return false;
  const tokens = normalizeSpeakerName(line).split(" ").filter(Boolean);
  return (
    tokens.some((token) =>
      /^(?:roster|export|class|club|group|section|program|homeroom|advisory|cohort|period|course)$/.test(token),
    ) ||
    tokens.every((token) => /^(?:first|last|full|given|family|surname|preferred|student|students|name|names|email|e|mail|address|alias|aliases|id|no|number)$/.test(token))
  );
}

function skippedRosterRows(roster: string, students: Student[]) {
  const emails = students.map((student) => student.email).filter(Boolean);
  const names = students.map((student) => ` ${normalizeSpeakerName(student.name)} `);
  return roster
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line && !isRosterMetadataText(line) && !isRosterLabelLine(line))
    .filter((line) => {
      const lower = line.toLowerCase();
      const normalized = ` ${normalizeSpeakerName(line)} `;
      return !emails.some((email) => lower.includes(email)) && !names.some((name) => normalized.includes(name));
    });
}

function isPlausibleRosterName(name: string) {
  const normalized = normalizeSpeakerName(name);
  return Boolean(
    normalized &&
      !isRosterMetadataText(name) &&
      !isJunkPersonLabel(name) &&
      hasNameLikeToken(name) &&
      /\p{L}/u.test(name) &&
      !/@/.test(name) &&
      !genericSpeakerLabelPattern.test(name.trim()) &&
      normalized.split(" ").length <= 5,
  );
}

function uniqueStudentId(name: string, index: number, seenIds: Set<string>) {
  const baseId = slugify(name, `student-${index + 1}`);
  let candidate = baseId;
  let suffix = 2;
  while (seenIds.has(candidate)) {
    candidate = `${baseId}-${suffix}`;
    suffix += 1;
  }
  seenIds.add(candidate);
  return candidate;
}

function studentFromRosterEntry(entry: RosterEntry, index: number, seenIds: Set<string>): Student {
  const { name, email, aliases = [] } = entry;
  const cleanName = name.trim() || `Student ${index + 1}`;
  const cleanEmail = email.trim().toLowerCase();
  return {
    id: uniqueStudentId(cleanName, index, seenIds),
    name: cleanName,
    email: cleanEmail,
    avatarColor: avatarColors[index % avatarColors.length],
    aliases: aliases.length ? unique(aliases) : undefined,
  };
}

function studentsFromRosterEntries(entries: RosterEntry[]) {
  const seenIds = new Set<string>();
  return entries.map((entry, index) => studentFromRosterEntry(entry, index, seenIds));
}

function compactNameToken(value: string) {
  return normalizeSpeakerName(value).replace(/\s+/g, "");
}

function splitGluedNameAndEmail(baseName: string, rawEmail: string) {
  const [rawLocal, ...domainParts] = rawEmail.split("@");
  const domain = domainParts.join("@").toLowerCase();
  const baseTokens = normalizeSpeakerName(baseName).split(" ").filter(Boolean);
  if (!rawLocal || !domain || !baseTokens.length) {
    return { name: baseName, email: rawEmail.toLowerCase() };
  }

  const localLower = rawLocal.toLowerCase();
  const initials = baseTokens.map((token) => token.charAt(0)).join("");
  let bestSplit: { name: string; email: string } | null = null;

  for (let index = 1; index < rawLocal.length - 1; index += 1) {
    const gluedNameSuffix = rawLocal.slice(0, index);
    const emailLocal = rawLocal.slice(index);
    const suffixToken = compactNameToken(gluedNameSuffix);
    const emailToken = compactNameToken(emailLocal);
    const firstInitialPattern = `${baseTokens[0].charAt(0)}${suffixToken}`;
    const allInitialsPattern = `${initials}${suffixToken}`;

    if (emailToken === firstInitialPattern || emailToken === allInitialsPattern) {
      bestSplit = {
        name: `${baseName} ${gluedNameSuffix}`.replace(/\s+/g, " ").trim(),
        email: `${emailLocal.toLowerCase()}@${domain}`,
      };
    }
  }

  return bestSplit ?? { name: baseName, email: rawEmail.toLowerCase() };
}

function parseEmailRosterEntries(roster: string) {
  const emailPattern = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,24}(?=\d|[^A-Z0-9]|$)/gi;
  const matches = Array.from(roster.matchAll(emailPattern));
  const entries: RosterEntry[] = [];
  let previousEmailEnd = 0;

  matches.forEach((match) => {
    const rawEmail = match[0].replace(/[.,;:)]+$/, "");
    const matchIndex = match.index ?? 0;
    const baseName = cleanRosterNameChunk(roster.slice(previousEmailEnd, matchIndex));
    previousEmailEnd = matchIndex + match[0].length;
    const { name, email } = splitGluedNameAndEmail(baseName, rawEmail);
    if (isPlausibleRosterName(name)) {
      entries.push({ name, email });
    }
  });

  return mergeDuplicateEmailEntries(entries);
}

function parseRoster(roster: string, transcript: string): Student[] {
  const delimitedEntries = parseDelimitedRosterRows(roster);
  if (delimitedEntries.length) {
    return studentsFromRosterEntries(delimitedEntries);
  }

  const emailEntries = parseEmailRosterEntries(roster);
  if (emailEntries.length) {
    return studentsFromRosterEntries(emailEntries);
  }

  const rosterEntries = roster
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !isRosterMetadataText(line))
    .map((line, index) => {
      const emailMatch = line.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
      const email = emailMatch?.[0] ?? "";
      const name = cleanRosterNameChunk(line.replace(email, ""));
      return isPlausibleRosterName(name) ? { name, email } : null;
    })
    .filter((entry): entry is RosterEntry => Boolean(entry));

  if (rosterEntries.length) return studentsFromRosterEntries(rosterEntries);

  const seenEstimatedNames = new Set<string>();
  const estimatedEntries = extractTranscriptSpeakers(transcript)
    .map((line) => stripGenericSpeakerLabel(line.speaker))
    .map((name) => name.replace(/\s+/g, " ").trim())
    .filter((name) => isPlausibleRosterName(name))
    .filter((name) => {
      const normalized = normalizeSpeakerName(name);
      if (seenEstimatedNames.has(normalized)) return false;
      seenEstimatedNames.add(normalized);
      return true;
    })
    .map((name) => ({
      name,
      email: "",
    }));

  return studentsFromRosterEntries(estimatedEntries);
}

export type PersonalMeetingDraftInput = {
  ownerEmail: string;
  title: string;
  minutes: string;
  structuredTranscript?: StructuredTranscript;
};

function extractTemplateSection(text: string, labels: string[]) {
  const labelPattern = labels.map(escapeRegExp).join("|");
  const match = text.match(new RegExp(`(?:^|\\n)\\s*(?:${labelPattern})\\s*:?\\s*([\\s\\S]*?)(?=\\n\\s*(?:Meeting title|Date|Context|Resources|Questions|Due dates)\\s*:?|$)`, "i"));
  return match?.[1]?.trim() ?? "";
}

function extractPersonalTitle(inputTitle: string, minutes: string) {
  const fromInput = inputTitle.trim();
  if (fromInput) return fromInput;
  const fromTemplate = extractTemplateSection(minutes, ["Meeting title", "Title"]).split(/\n+/)[0]?.trim();
  if (fromTemplate) return fromTemplate;
  const firstLine = minutes.split(/\n+/).map((line) => line.trim()).find(Boolean);
  return shortText(firstLine || "Personal meeting", 72);
}

function extractPersonalDate(minutes: string) {
  const fromTemplate = extractTemplateSection(minutes, ["Date"]).split(/\n+/)[0]?.trim();
  if (fromTemplate) return fromTemplate;
  const iso = minutes.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
  if (iso) return iso;
  const slashDate = minutes.match(/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/)?.[0];
  return slashDate || toDateInput(new Date());
}

function extractPersonalQuestions(minutes: string) {
  const section = extractTemplateSection(minutes, ["Questions", "Open questions"]);
  const source = section || minutes;
  return unique(
    source
      .split(/\n+/)
      .map(cleanLine)
      .filter((line) => line.includes("?") || /^(question|q)\b/i.test(line))
      .map((line) => line.replace(/^(question|q)\s*[:.-]\s*/i, "").trim()),
  ).slice(0, 8);
}

function dueDateTextFromLine(line: string) {
  return (
    line.match(/\b(?:due|by|before|on)\s+([^.;,\n]+)/i)?.[1]?.trim() ??
    line.match(/\b(today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next week)\b/i)?.[1]?.trim() ??
    ""
  );
}

function extractPersonalTasks(minutes: string): PersonalTask[] {
  const lines = minutes.split(/\n+/).map(cleanLine).filter(Boolean);
  const candidates = lines.filter((line) =>
    /\b(i need to|i will|my task|todo|to do|action item|follow up|complete|finish|submit|send|review|prepare|draft|schedule|email|ask)\b/i.test(line),
  );
  const selected = (candidates.length ? candidates : lines.filter((line) => /\b(due|by|before)\b/i.test(line))).slice(0, 8);
  if (!selected.length) {
    return [
      {
        id: "personal-task-1",
        title: "Review the meeting recap",
        status: "todo",
        dueDateText: extractTemplateSection(minutes, ["Due dates", "Due date"]).split(/\n+/)[0]?.trim() ?? "",
        source: "Fallback personal follow-up",
      },
    ];
  }

  return selected.map((line, index) => ({
    id: `personal-task-${index + 1}`,
    title: shortText(line.replace(/^[-*]\s*/, "").replace(/^(todo|to do|action item|my task)\s*[:.-]\s*/i, ""), 120),
    status: "todo",
    dueDateText: dueDateTextFromLine(line),
    source: line,
  }));
}

function extractPersonalRecap(minutes: string, context: string, title: string) {
  const discussionLines = minutes
    .split(/\n+/)
    .map(cleanLine)
    .filter((line) => line.length > 20 && !/^https?:/i.test(line))
    .filter((line) => !/^(meeting title|date|context|resources|questions|due dates)\b/i.test(line))
    .slice(0, 3);
  if (discussionLines.length) {
    return [`${title} focused on ${context || "the meeting context"}.`, ...discussionLines].join(" ");
  }
  return `${title} focused on ${context || "the pasted meeting context"}. Review the questions, resources, and due dates before closing the loop.`;
}

function addDays(date: Date, days: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function inferNextMeetingDate(meetingDate: string) {
  // Date-only strings parse as UTC midnight; read them at local noon so the day does not shift.
  const parsed = new Date(/^\d{4}-\d{2}-\d{2}$/.test(meetingDate) ? `${meetingDate}T12:00:00` : meetingDate);
  const base = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  return toDateInput(addDays(base, 7));
}

function extractEmailAddresses(text: string) {
  return unique((text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,24}/gi) ?? []).map((email) => email.toLowerCase()));
}

function createPersonalNextMeeting(title: string, date: string, recap: string, questions: string[], tasks: PersonalTask[]): PersonalNextMeeting {
  const taskSummary = tasks.slice(0, 4).map((task) => `- ${task.title}${task.dueDateText ? ` (${task.dueDateText})` : ""}`);
  const questionSummary = questions.slice(0, 4).map((question) => `- ${question}`);
  return {
    title: `Follow-up: ${title}`,
    date: inferNextMeetingDate(date),
    time: "09:00",
    durationMinutes: 30,
    description: [
      recap,
      taskSummary.length ? `\nOpen tasks:\n${taskSummary.join("\n")}` : "",
      questionSummary.length ? `\nQuestions to resolve:\n${questionSummary.join("\n")}` : "",
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

function createPersonalDocsSummary(
  title: string,
  date: string,
  context: string,
  recap: string,
  tasks: PersonalTask[],
  questions: string[],
  resources: Resource[],
  transcript?: StructuredTranscript,
): PersonalDocsSummary {
  const taskLines = tasks.length ? tasks.map((task) => `- ${task.title}${task.dueDateText ? ` - ${task.dueDateText}` : ""}`) : ["- Review recap"];
  const questionLines = questions.length ? questions.map((question) => `- ${question}`) : ["- No open questions captured"];
  const resourceLines = resources.length ? resources.map((resource) => `- ${resource.title}: ${resource.url}`) : ["- No resources captured"];
  const transcriptLines = transcript?.segments.length
    ? transcript.segments.slice(0, 20).map((segment) => `- ${segment.speaker}: ${segment.text}`)
    : ["- No structured transcript saved"];
  return {
    title: `${title} summary`,
    body: [
      `# ${title}`,
      `Date: ${date}`,
      context ? `Context: ${context}` : "",
      "",
      "## Recap",
      recap,
      "",
      "## Tasks",
      taskLines.join("\n"),
      "",
      "## Questions",
      questionLines.join("\n"),
      "",
      "## Resources",
      resourceLines.join("\n"),
      "",
      "## Transcript Highlights",
      transcriptLines.join("\n"),
    ]
      .filter((line) => line !== "")
      .join("\n"),
  };
}

function createPersonalEmailDraft(title: string, recap: string, tasks: PersonalTask[], questions: string[], recipients: string[]): PersonalEmailDraft {
  const taskLines = tasks.slice(0, 6).map((task) => `- ${task.title}${task.dueDateText ? ` (${task.dueDateText})` : ""}`);
  const questionLines = questions.slice(0, 4).map((question) => `- ${question}`);
  return {
    subject: `Follow-up: ${title}`,
    recipients,
    body: [
      "Hi,",
      "",
      `Here is the follow-up from ${title}:`,
      "",
      recap,
      "",
      taskLines.length ? `Tasks:\n${taskLines.join("\n")}` : "",
      questionLines.length ? `Questions:\n${questionLines.join("\n")}` : "",
      "",
      "Thanks!",
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

export function createPersonalMeetingDraft(input: PersonalMeetingDraftInput): PersonalMeeting {
  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const minutes = input.minutes.trim();
  const title = extractPersonalTitle(input.title, minutes);
  const date = extractPersonalDate(minutes);
  const context = extractTemplateSection(minutes, ["Context"]);
  const resources = parseResources(extractTemplateSection(minutes, ["Resources"]), minutes, "Personal meeting");
  const questions = extractPersonalQuestions(minutes);
  const tasks = extractPersonalTasks(minutes);
  const structuredTranscript =
    input.structuredTranscript ??
    createStructuredTranscriptFromText(minutes, {
      title: `${title} transcript`,
      source: "paste",
    });
  const recap = extractPersonalRecap(minutes, context, title);
  const nextMeeting = createPersonalNextMeeting(title, date, recap, questions, tasks);
  const docsSummary = createPersonalDocsSummary(title, date, context, recap, tasks, questions, resources, structuredTranscript);
  const emailDraft = createPersonalEmailDraft(title, recap, tasks, questions, extractEmailAddresses(minutes));
  const now = new Date().toISOString();

  return {
    id: `personal-meeting-${suffix}`,
    ownerEmail: input.ownerEmail.trim().toLowerCase(),
    title,
    date,
    minutes,
    context,
    recap,
    resources,
    questions,
    tasks,
    nextMeeting,
    docsSummary,
    emailDraft,
    structuredTranscript,
    createdAt: now,
    updatedAt: now,
  };
}

function cleanLine(line: string) {
  const parsed = parseSpeakerLine(line);
  if (parsed) return parsed.text.replace(/^[-*]\s*/, "").trim();
  return line
    .replace(/^[-*]\s*/, "")
    .replace(/^\[[^\]]+\]\s*/, "")
    .replace(/^(?:(?:\d{1,2}:)?\d{1,2}:\d{2}(?:\.\d+)?\s+)/, "")
    .replace(/^[^:\n]{2,80}:\s*/, "")
    .trim();
}

function shortText(value: string, maxLength = 96) {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length > maxLength ? `${normalized.slice(0, maxLength - 1).trim()}...` : normalized;
}

function extractTopics(title: string, text: string, template: SessionType) {
  const fromTitle = title.includes(":") ? title.split(":").slice(1).join(":").trim() : title.trim();
  const bulletTopics = text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => /^[-*]\s+/.test(line))
    .map(cleanLine)
    .filter((line) => line.length > 6 && !/^https?:/i.test(line));
  const sentenceTopics = text
    .split(/[.\n]+/)
    .map(cleanLine)
    .filter((line) => /(review|covered|topic|reinforce|practice|debug|assigned|discussed)/i.test(line))
    .filter((line) => line.length > 12)
    .slice(0, 3);

  const fallback: Record<SessionType, string[]> = {
    "Math review": ["core math concepts", "practice problems", "common mistakes"],
    "CS workshop": ["debugging steps", "project blockers", "code explanations"],
    "General classroom": ["main lesson ideas", "student questions", "next steps"],
    "Club meeting": ["meeting decisions", "assigned owners", "next checkpoint"],
    "Study group": ["review topics", "practice goals", "peer questions"],
  };

  return unique([fromTitle, ...bulletTopics, ...sentenceTopics, ...fallback[template]])
    .filter(Boolean)
    .slice(0, 4);
}

function extractAssignment(text: string) {
  const lines = text
    .split(/\n+/)
    .map(cleanLine)
    .filter(Boolean);
  const candidates = lines
    .map((item, index) => {
      let score = index / 1000;
      if (/\b(homework|assignment)\b/i.test(item)) score += 12;
      if (/\b(due|by|for)\s+(monday|tuesday|wednesday|thursday|friday|tomorrow|next|today|\d{1,2}\/\d{1,2})\b/i.test(item)) {
        score += 9;
      }
      if (/\b(finish|complete|submit|problems?)\b/i.test(item)) score += 6;
      if (/\b(worksheet|reflection|practice|flowchart|design|quiz|exit ticket|checkpoint)\b/i.test(item)) score += 4;
      if (/\b(did everyone|quick check|can everyone|hear me|see the slides|before we dive in)\b/i.test(item)) score -= 12;
      if (/\b(last thursday|last class|already submitted)\b/i.test(item)) score -= 5;
      return { item, score };
    })
    .filter(({ score }) => score > 5)
    .sort((a, b) => b.score - a.score);
  return cleanAssignmentText(candidates[0]?.item || "Review the session recap and complete the assigned follow-up check.");
}

function cleanAssignmentText(value: string) {
  const forwardLooking = value.match(/\b(?:homework|assignment)\b[\s\S]*$/i);
  return (forwardLooking?.[0] ?? value).replace(/\s+/g, " ").trim();
}

function actionTitleFromAssignment(assignment: string) {
  if (/review the session recap and complete the assigned follow-up check/i.test(assignment)) {
    return "Review session recap and complete follow-up";
  }
  const withoutPrefix = assignment
    .replace(/^homework\s*(?:for\s+\w+)?:\s*/i, "")
    .replace(/^homework\s+is\s+/i, "")
    .replace(/^assignment\s*:?\s*/i, "")
    .split(/\bAlso\b/i)[0]
    .trim();
  const completeMatch = withoutPrefix.match(/\b(complete|finish|submit)\s+(?:the\s+)?(.+?)(?:\s+on\s+|[.!?]|$)/i);
  const title = completeMatch
    ? `${completeMatch[1][0].toUpperCase()}${completeMatch[1].slice(1).toLowerCase()} ${completeMatch[2]}`
    : withoutPrefix;
  return shortText(title || assignment, 72);
}

function stripCaptureMetadata(text: string) {
  return text
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed || zoomChatHeaderPattern.test(trimmed)) return trimmed;
      const normalized = cleanLine(trimmed);
      if (
        !normalized ||
        /^(capture method|captured duration|audio capture consent|student voice identification|online meeting capture|live transcript|no live transcript)/i.test(
          normalized,
        )
      ) {
        return "";
      }
      return trimmed;
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractRecapSummary(text: string, template: SessionType, topics: string[], assignment: string, resourcesCount: number) {
  const lower = text.toLowerCase();
  const hasActivity = /peanut butter and jelly|pb&j|sandwich.*robot|robot.*sandwich/i.test(lower);
  const hasPrecision = /precision problem|precision in programming|ambiguous .* instruction|precise enough|exact instruction/i.test(lower);
  const hasDecomposition = mentionsDecomposition(lower);
  const hasPython = /python.{0,40}next (?:week|class|thursday)/i.test(lower);
  const hasPoll = mentionsAlgorithmPoll(lower);
  const lessonGoals = topics.filter((topic) => !/(main lesson ideas|student questions|next steps|meeting|review topics|core math concepts)/i.test(topic)).slice(0, 3);
  const topicPhrase = lessonGoals.length ? lessonGoals.join(", ") : "the class topic";
  const recapLines = [`This ${template.toLowerCase()} session focused on ${topicPhrase}.`];

  if (hasActivity) {
    recapLines.push(
      "Students practiced writing exact, step-by-step instructions by programming a peanut butter and jelly sandwich for a robot.",
    );
  }

  if (hasPrecision) {
    recapLines.push(
      "The class explored the precision problem, where vague instructions can cause a program to fail.",
    );
  }

  if (hasDecomposition) {
    recapLines.push(
      "We connected that work to problem decomposition by breaking the task into smaller steps that can become functions.",
    );
  }

  if (hasPoll) {
    recapLines.push("A quick Nearpod poll checked whether students understood algorithms versus data.");
  }

  if (hasPython) {
    recapLines.push("The teacher announced a transition to Python next week so students can apply these ideas in code.");
  }

  if (assignment && !/review the session recap/i.test(assignment)) {
    recapLines.push(/^homework\b/i.test(assignment) ? assignment : `Homework: ${assignment}`);
  }

  if (resourcesCount) {
    recapLines.push(`Shared ${resourcesCount} resource${resourcesCount === 1 ? "" : "s"} for extra review.`);
  }

  return recapLines.join(" ");
}

// The CS4All lesson sentences need specific evidence: "quadratic function" or a generic poll is not decomposition or an algorithms poll.
function mentionsDecomposition(text: string) {
  return /\bdecompos|smaller parts/i.test(text);
}

function mentionsAlgorithmPoll(text: string) {
  return /nearpod/i.test(text) && /algorithm/i.test(text);
}

function generateEssentialQuestions(text: string, topics: string[], dueDate: string) {
  const lower = text.toLowerCase();
  const questions: string[] = [];

  if (/(precision problem|precise enough|vague .* instruction|ambiguous .* instruction)/i.test(lower)) {
    questions.push("What makes an instruction precise enough for an algorithm or robot?");
  } else {
    questions.push(`What were the most important takeaways about ${topics[0] ?? "today's lesson"}?`);
  }

  if (mentionsDecomposition(lower)) {
    questions.push("How can you break a complex task into smaller, more manageable steps?");
  } else {
    questions.push("Which students need support or catch-up before the next session?");
  }

  if (mentionsAlgorithmPoll(lower)) {
    questions.push("Why is a sequence of directions an algorithm while a map is just a representation of data?");
  } else {
    questions.push(`What follow-up work should be completed by ${dueDate}?`);
  }

  return questions;
}

function eventTypeFromText(text: string) {
  const withoutUrls = text.replace(/https?:\/\/\S+/gi, "");
  if (withoutUrls.includes("?")) return "asked_question" as const;
  if (/\b(because|so|should|equals|answer|i think|we can|it is|therefore|the fix|the reason)\b/i.test(withoutUrls)) {
    return "answered_question" as const;
  }
  return "chat" as const;
}

function shouldIgnoreParticipationLine(line: string) {
  const parsed = parseSpeakerLine(line);
  if (!parsed) return false;
  return isNonInstructionalChatText(parsed.text, parsed.line);
}

function participationConfidence(line: string, hasChatOnlyWarning: boolean, hasBlockingWarning: boolean) {
  const parsed = parseSpeakerLine(line);
  if (!parsed) return hasBlockingWarning ? 0.58 : 0.74;
  if (isAmbiguousGenericSpeaker(parsed.speaker)) return 0.42;
  if (hasBlockingWarning) return 0.54;
  if (hasChatOnlyWarning || isChatLine(parsed.line)) return 0.62;
  return 0.86;
}

function detectsMisconception(text: string) {
  return /(wrong|mistake|confus|hard|stuck|error|bug|doesn't|does not|not sure|missed|forgot|failed|incorrect)/i.test(text);
}

function studentReadinessScore({
  attendance,
  isQuiet,
  askedQuestion,
  hasMisconception,
  answeredQuestion,
  usefulChat,
}: {
  attendance: "present" | "absent" | "late";
  isQuiet: boolean;
  askedQuestion: boolean;
  hasMisconception: boolean;
  answeredQuestion: boolean;
  usefulChat: boolean;
}) {
  if (attendance === "absent") return 22;
  let score = attendance === "late" ? 45 : 52;
  if (usefulChat) score += 6;
  if (askedQuestion) score += 7;
  if (answeredQuestion) score += 13;
  if (isQuiet) score -= 18;
  if (hasMisconception) score -= 16;
  return Math.max(18, Math.min(88, score));
}

function urlsInText(value: string) {
  return (value.match(/https?:\/\/[^\s)]+/g) ?? []).map((url) => url.replace(/[.,;]+$/, ""));
}

function transcriptResourceContext(sessionText: string, url: string) {
  const lines = sessionText.split(/\r?\n/).map((line) => line.trim());
  const index = lines.findIndex((line) => line.includes(url));
  if (index < 0) return { sourceLine: "", context: "" };
  let previousIndex = index - 1;
  while (previousIndex >= 0 && !lines[previousIndex]) previousIndex -= 1;
  const sourceLine = lines[index];
  const previousLine = previousIndex >= 0 ? lines[previousIndex] : "";
  return { sourceLine, context: [previousLine, sourceLine].filter(Boolean).join(" ") };
}

function isUsefulTranscriptResource(url: string, sourceLine: string, context: string) {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    return false;
  }
  if (parsedUrl.hostname === "example.invalid" || parsedUrl.hostname.endsWith(".invalid")) return false;
  if (/^zoom\.us$/i.test(parsedUrl.hostname) && /^\/test\/?$/i.test(parsedUrl.pathname)) return false;
  if (isPrivateMessageLine(sourceLine) || isPrivateMessageLine(context)) return false;

  const zoomHeader = context.match(zoomChatHeaderPattern);
  if (zoomHeader && isBotSpeaker(zoomHeader[2])) return false;
  const parsedSpeaker = parseSpeakerLine(sourceLine) ?? parseSpeakerLine(context);
  if (parsedSpeaker && isBotSpeaker(parsedSpeaker.speaker)) return false;

  const contextWithoutUrl = context.replace(url, " ").replace(/\s+/g, " ").trim();
  if (/\b(meme|gif|rickroll|subscribe|my channel|random link|bot summary|meeting summary available)\b/i.test(contextWithoutUrl)) {
    return false;
  }
  const positiveContext =
    /\b(resource|worksheet|slides?|animation|article|video|guide|practice|document|docs?|reference|tutorial|example|explains?|shows?)\b/i.test(
      contextWithoutUrl,
    );
  if (!positiveContext && isChatLine(context) && isNonInstructionalChatText(contextWithoutUrl, context)) return false;
  return true;
}

function parseResources(resourcesText: string, sessionText: string, relatedTopic: string): Resource[] {
  const explicitUrls = urlsInText(resourcesText);
  const transcriptUrls = urlsInText(sessionText).filter((url) => {
    const { sourceLine, context } = transcriptResourceContext(sessionText, url);
    return isUsefulTranscriptResource(url, sourceLine, context);
  });
  const urls = unique([...explicitUrls, ...transcriptUrls]);
  return urls.map((url, index) => {
    const explicitLine = resourcesText.split(/\n+/).find((line) => line.includes(url));
    const transcriptContext = transcriptResourceContext(sessionText, url);
    const sourceLine = explicitLine ?? transcriptContext.sourceLine;
    const labelSource = sourceLine.trim() === url ? transcriptContext.context : sourceLine;
    const label = cleanLine(labelSource)
      .replace(url, "")
      .replace(/resource link:?/i, "")
      .replace(/resources?:?/i, "")
      .replace(zoomChatHeaderPattern, "$4")
      .trim();
    let fallbackTitle = `Resource ${index + 1}`;
    try {
      fallbackTitle = new URL(url).hostname.replace(/^www\./, "");
    } catch {
      fallbackTitle = `Resource ${index + 1}`;
    }
    return {
      id: `res-${index + 1}`,
      title: label || fallbackTitle,
      url,
      type: /video|youtube|youtu\.be|vimeo/i.test(url) ? "video" : "link",
      relatedTopic,
    };
  });
}

// 2 = full name, reversed two-word name ("Chen Maya") or alias; 1 = first name or initial form ("Maya", "Jalen T"); 0 = no match.
function speakerMatchStrength(speaker: string, student: Student) {
  const first = student.name.split(" ")[0];
  const tokens = normalizeSpeakerName(student.name).split(" ").filter(Boolean);
  const last = tokens[tokens.length - 1] ?? "";
  const firstInitial = tokens[0]?.charAt(0) ?? "";
  const lastInitial = last.charAt(0);
  const normalizedSpeakers = normalizedSpeakerCandidates(speaker);
  const matchesAny = (candidates: string[]) => {
    const normalizedStudentCandidates = candidates.filter(Boolean).flatMap(normalizedSpeakerCandidates);
    return normalizedSpeakers.some((speakerCandidate) =>
      normalizedStudentCandidates.some(
        (studentCandidate) =>
          speakerCandidate === studentCandidate ||
          compactSpeakerName(speakerCandidate) === compactSpeakerName(studentCandidate),
      ),
    );
  };
  const reversedName = tokens.length === 2 ? `${tokens[1]} ${tokens[0]}` : "";
  if (matchesAny([student.name, reversedName, ...(student.aliases ?? [])])) return 2;
  return matchesAny([first, last && `${first} ${lastInitial}`, last && `${firstInitial} ${last}`]) ? 1 : 0;
}

type SpeakerResolution = { studentId?: string; ambiguous: boolean };

// Resolves each speaker label against the whole roster once: the single best match wins, and a label that
// matches several students equally well (a shared first name or initial) is credited to nobody.
function createSpeakerResolver(roster: Student[]) {
  const cache = new Map<string, SpeakerResolution>();
  return (speaker: string) => {
    let resolution = cache.get(speaker);
    if (!resolution) {
      const strengths = roster.map((student) => speakerMatchStrength(speaker, student));
      const best = Math.max(0, ...strengths);
      const matches = best ? roster.filter((_, index) => strengths[index] === best) : [];
      resolution = { studentId: matches.length === 1 ? matches[0].id : undefined, ambiguous: matches.length > 1 };
      cache.set(speaker, resolution);
    }
    return resolution;
  };
}

function lineForStudent(lines: string[], student: Student, roster: Student[], resolveSpeaker: (speaker: string) => SpeakerResolution) {
  const first = student.name.split(" ")[0];
  const firstIsUnique =
    roster.filter((other) => normalizeSpeakerName(other.name.split(" ")[0]) === normalizeSpeakerName(first)).length === 1;
  const labels = firstIsUnique ? [student.name, first] : [student.name];
  const speakerPattern = new RegExp(`^(${labels.map(escapeRegExp).join("|")})\\s*:`, "i");
  return lines.filter((line) => {
    const parsed = parseSpeakerLine(line);
    return parsed ? resolveSpeaker(parsed.speaker).studentId === student.id : speakerPattern.test(line);
  });
}

function suggestedStudentIdForSpeaker(name: string, roster: Student[]) {
  const firstTokens = unique(normalizedSpeakerCandidates(name).map((candidate) => candidate.split(" ")[0]));
  const matches = roster.filter((student) =>
    normalizeSpeakerName(student.name)
      .split(" ")
      .some((token) =>
        firstTokens.some((first) => first.length >= 2 && (token === first || (first.length >= 3 && token.startsWith(first)))),
      ),
  );
  // Suggest only one clear candidate; the teacher picks when a first name is shared or nothing matches.
  return matches.length === 1 ? matches[0].id : undefined;
}

function findUnmatchedParticipants(
  speakerLines: SpeakerLine[],
  roster: Student[],
  hasExplicitRoster: boolean,
  resolveSpeaker: (speaker: string) => SpeakerResolution,
): UnmatchedParticipant[] {
  if (!hasExplicitRoster) return [];
  const speakers = unique(speakerLines.map((line) => line.speaker));
  return speakers
    .filter((speaker) => !resolveSpeaker(speaker).studentId)
    .map((speaker) => ({
      name: speaker,
      lines: speakerLines.filter((line) => line.speaker === speaker).map((line) => line.line).slice(0, 3),
      suggestedStudentId: resolveSpeaker(speaker).ambiguous ? undefined : suggestedStudentIdForSpeaker(speaker, roster),
    }));
}

export function createGeneratedSession(input: ImportDraftInput): Session {
  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const now = input.now ?? new Date();
  const rawSessionText = `${input.transcript}\n${input.notes}`.trim();
  const sessionTextWithPrivateMessages = stripCaptureMetadata(rawSessionText);
  // Direct messages never feed the recap, assignment, topics, resources or participation; warnings still count them.
  const sessionText = stripPrivateMessages(sessionTextWithPrivateMessages);
  const hasSubstantiveSessionText = Boolean(sessionText.trim());
  const sessionTitle = input.title || `${input.template} session`;
  const roster = parseRoster(input.roster, input.transcript);
  const hasExplicitRoster = Boolean(input.roster.trim());
  const speakerLines = extractTranscriptSpeakers(sessionText);
  const resolveSpeaker = createSpeakerResolver(roster);
  const unmatchedParticipants = findUnmatchedParticipants(speakerLines, roster, hasExplicitRoster, resolveSpeaker);
  const importWarnings = importQualityWarnings(
    sessionTextWithPrivateMessages,
    roster,
    hasExplicitRoster,
    skippedRosterRows(input.roster, roster),
    unique(speakerLines.map((line) => line.speaker)).filter((speaker) => resolveSpeaker(speaker).ambiguous),
  );
  const hasBlockingImportWarning = importWarnings.some((warning) => warning.severity === "blocking");
  const hasChatOnlyWarning = importWarnings.some((warning) => warning.id === "chat-only");
  const topics = extractTopics(sessionTitle, sessionText, input.template);
  const assignment = hasSubstantiveSessionText ? extractAssignment(sessionText) : "Confirm the student follow-up task before publishing.";
  const dueDate = nextFriday(now);
  const lines = sessionText.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const resources = parseResources(input.resources, sessionText, topics[0] ?? input.template);
  const recap = hasSubstantiveSessionText
    ? extractRecapSummary(sessionText, input.template, topics, assignment, resources.length)
    : `This ${input.template.toLowerCase()} draft was created from a recorded session without enough transcript text yet. Add the main takeaways, assignments, and any student-specific context before publishing.`;
  const essentialQuestions = generateEssentialQuestions(sessionText, topics, dueDate);

  const attendance = roster.reduce<Record<string, "present" | "absent" | "late">>((acc, student) => {
    const first = student.name.split(" ")[0].toLowerCase();
    const full = student.name.toLowerCase();
    const lower = sessionText.toLowerCase();
    if (lower.includes(`${first} is absent`) || lower.includes(`${full} absent`) || lower.includes(`absent: ${first}`)) {
      acc[student.id] = "absent";
    } else if (lower.includes(`${first} late`) || lower.includes(`${full} late`)) {
      acc[student.id] = "late";
    } else {
      acc[student.id] = "present";
    }
    return acc;
  }, {});

  const participationEvents: ParticipationEvent[] = roster.flatMap((student) => {
    const first = student.name.split(" ")[0];
    const lower = sessionText.toLowerCase();
    const parsedSpoken = speakerLines
      .filter((line) => resolveSpeaker(line.speaker).studentId === student.id)
      .map((line) => line.line);
    const spoken = unique(parsedSpoken.length ? parsedSpoken : lineForStudent(lines, student, roster, resolveSpeaker)).filter(
      (line) => !shouldIgnoreParticipationLine(line),
    );
    const events: ParticipationEvent[] = spoken.slice(0, 2).map((line, index) => {
      const clean = cleanLine(line);
      const type = eventTypeFromText(clean);
      const confidence = participationConfidence(line, hasChatOnlyWarning, hasBlockingImportWarning);
      return {
        id: `p-${student.id}-${index}-${suffix}`,
        studentId: student.id,
        type,
        text:
          type === "asked_question"
            ? `Asked: ${clean}`
            : type === "answered_question"
              ? `Contributed: ${clean}`
              : `Shared: ${clean}`,
        confidence,
        approved: confidence >= 0.75 && !hasChatOnlyWarning && !hasBlockingImportWarning,
        reviewRequired: confidence < 0.75 || hasChatOnlyWarning || hasBlockingImportWarning,
        sourceLine: line,
      };
    });

    if (lower.includes(`${first.toLowerCase()} is absent`) || attendance[student.id] === "absent") {
      events.push({
        id: `p-${student.id}-absent-${suffix}`,
        studentId: student.id,
        type: "absent",
        text: "Marked absent and needs catch-up materials.",
        confidence: 0.94,
        approved: true,
        sourceLine: `${first} is absent`,
      });
    }

    if (lower.includes(`${first.toLowerCase()} is quiet`) || lower.includes(`${first.toLowerCase()} was quiet`)) {
      events.push({
        id: `p-${student.id}-quiet-${suffix}`,
        studentId: student.id,
        type: "quiet",
        text: "Present but flagged for a private confidence check-in.",
        confidence: 0.82,
        approved: true,
        sourceLine: `${first} is quiet`,
      });
    }

    return events;
  });

  const followUps: StudentFollowUp[] = roster.map((student) => {
    const events = participationEvents.filter((event) => event.studentId === student.id && event.approved);
    const isAbsent = attendance[student.id] === "absent";
    const isQuiet = events.some((event) => event.type === "quiet");
    const askedQuestion = events.find((event) => event.type === "asked_question");
    const answeredQuestion = events.find((event) => event.type === "answered_question");
    const usefulChat = events.some((event) => event.type === "chat");
    const misconceptionEvent = events.find((event) => detectsMisconception(event.text));
    const baseTasks = [assignment];
    if (isAbsent) baseTasks.unshift("Read the catch-up recap");
    if (isQuiet) baseTasks.push("Submit a quick confidence check-in");
    if (askedQuestion) baseTasks.push(`Review the answer to your question: ${shortText(askedQuestion.text.replace(/^Asked:\s*/i, ""), 72)}`);
    if (misconceptionEvent) baseTasks.push(`Redo the step connected to: ${shortText(misconceptionEvent.text.replace(/^(Asked|Contributed|Shared):\s*/i, ""), 72)}`);
    if (answeredQuestion && !misconceptionEvent) baseTasks.push("Write one sentence explaining the idea you contributed in class.");

    const readinessScore = studentReadinessScore({
      attendance: attendance[student.id],
      isQuiet,
      askedQuestion: Boolean(askedQuestion),
      hasMisconception: Boolean(misconceptionEvent),
      answeredQuestion: Boolean(answeredQuestion),
      usefulChat,
    });

    return {
      studentId: student.id,
      reminder: isAbsent
        ? `Catch up on ${topics[0]} before starting the assigned work.`
        : isQuiet
          ? `Use the recap to check your confidence on ${topics[0]}, then send a quick check-in.`
          : misconceptionEvent
            ? `Revisit the part of ${topics[0]} that caused confusion, then complete the class follow-up.`
            : askedQuestion
              ? `Start with the answer to your question, then complete the shared class follow-up.`
              : `Review ${topics[0]} and complete the assigned follow-up.`,
      catchUp: isAbsent
        ? "You were marked absent for this session. Start with the recap, then use the resources and assigned work to catch up."
        : events.length
          ? misconceptionEvent
            ? "Your dashboard includes the shared class recap plus extra review for the part that seemed confusing during class."
            : askedQuestion
              ? "Your dashboard includes the shared class recap plus a review task tied to the question you asked."
              : "Your dashboard connects your class participation to the follow-up work."
          : "You were marked present. Use the recap and resources to confirm the main takeaways.",
      tasks: unique(baseTasks),
      dueDate,
      status: "todo",
      score: readinessScore,
    };
  });

  const actionItems: ActionItem[] = [
    {
      id: `task-class-${suffix}`,
      title: actionTitleFromAssignment(assignment),
      description: hasSubstantiveSessionText
        ? `Class-level follow-up generated from the imported ${input.template.toLowerCase()} record. Assignment: ${assignment}`
        : "No reliable transcript text was available, so confirm the actual student task before publishing.",
      dueDate,
      status: "todo",
      source: "Detected from transcript, notes, or your session details.",
    },
    ...followUps
      .filter((followUp) => attendance[followUp.studentId] === "absent" || followUp.score < 55)
      .map((followUp, index) => ({
        id: `task-student-${index}-${suffix}`,
        title: `${roster.find((student) => student.id === followUp.studentId)?.name ?? "Student"} support check`,
        description: followUp.reminder,
        ownerId: followUp.studentId,
        dueDate: followUp.dueDate,
        status: followUp.status,
        source: "Generated from attendance and participation signals.",
      })),
  ];
  const submissions: StudentSubmission[] = roster.map((student) => ({
    studentId: student.id,
    sessionId: `session-generated-${suffix}`,
    status: "todo",
    note: "",
  }));

  return {
    id: `session-generated-${suffix}`,
    title: sessionTitle,
    type: input.template,
    date: toDateInput(now),
    status: "draft",
    students: roster,
    transcript: input.transcript,
    notes: input.notes,
    capture: {
      mode: input.captureMode ?? "transcript",
      sourceLabel: input.captureSourceLabel ?? "Transcript import",
      capturedAt: now.toISOString(),
      durationSeconds: input.captureDurationSeconds,
      transcriptSource: input.transcriptSource ?? (input.transcript.trim() ? "paste" : "audio_recording"),
    },
    structuredTranscript:
      input.structuredTranscript ??
      createStructuredTranscriptFromText(input.transcript, {
        title: `${sessionTitle} transcript`,
        source: input.transcriptSource ?? (input.transcript.trim() ? "paste" : "audio_recording"),
        durationSeconds: input.captureDurationSeconds,
      }),
    recap,
    essentialQuestions,
    attendance,
    resources,
    actionItems,
    participationEvents,
    followUps,
    submissions,
    unmatchedParticipants,
    importWarnings,
    transcriptAliases: {},
    emailDelivery: {
      status: "not_sent",
      recipients: [],
      skipped: [],
    },
  };
}
