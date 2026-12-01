import type {
  ClassGroup,
  RosterTemplate,
  Session,
  SessionCaptureMode,
  SessionType,
  StructuredTranscript,
  Student,
} from "../types";
import { CheckCircle2, Mic2, PlayCircle, Sparkles, UploadCloud, Wand2, X } from "lucide-react";
import { createPortal } from "react-dom";
import {
  createGeneratedSession,
  extractTranscriptSpeakers,
  readTranscriptFileText,
  sampleNotes,
  sampleRoster,
  sampleTranscript,
  transcriptFileMaxBytes,
} from "../data";
import { createStructuredTranscriptFromText } from "../transcript";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { ImportFormState } from "../app/types";
import { uniqueText } from "../app/utils";
import { TemplateLinkCard, useModalFocus } from "../app/ui";
import { canUseDesktopStateApi } from "../app/persistence";
import { isTextTranscriptFile, templateOptions, transcriptTooLargeMessage } from "../app/session";
import { navigate } from "../app/routing";

type SpeechRecognitionResultLike = {
  isFinal: boolean;
  0?: { transcript: string };
};

type SpeechRecognitionEventLike = {
  resultIndex?: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
};

type SpeechRecognitionLike = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event?: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

type SpeechRecognitionWindow = Window & {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
};

export const emptyImportForm: ImportFormState = {
  title: "",
  transcript: "",
  notes: "",
  roster: "",
  resources: "",
  template: "General classroom",
  templateDetails: {},
  loadedClassGroupId: "",
};

const templateDescriptions: Record<SessionType, string> = {
  "Math review": "Homework, misconceptions, problem sets, and targeted practice.",
  "CS workshop": "Debugging notes, code blockers, project tasks, and help requests.",
  "General classroom": "Recaps, attendance, resources, and daily student follow-ups.",
  "Club meeting": "Roles, decisions, owners, deadlines, and meeting catch-up.",
  "Study group": "Shared notes, peer questions, practice goals, and check-ins.",
};

const templateDetailFields: Record<SessionType, Array<{ id: string; label: string; placeholder: string }>> = {
  "Math review": [
    { id: "practiceProblems", label: "Practice problems", placeholder: "Problems 7-12, worksheet B, textbook p. 144" },
    { id: "focusSkills", label: "Skills to reinforce", placeholder: "Similar triangles, proportions, cross multiplication" },
    { id: "commonMistakes", label: "Common mistakes", placeholder: "Wrong corresponding sides, diagonal products mixed up" },
  ],
  "CS workshop": [
    { id: "projectLinks", label: "Project or repo", placeholder: "GitHub link, Replit, starter file, or branch name" },
    { id: "debugTargets", label: "Debug targets", placeholder: "Array indexing, event handlers, state updates" },
    { id: "deliverable", label: "Workshop deliverable", placeholder: "Submit fixed function, write reflection, push commit" },
  ],
  "General classroom": [],
  "Club meeting": [
    { id: "decisions", label: "Decisions made", placeholder: "Event theme, budget choice, outreach plan" },
    { id: "owners", label: "Owners", placeholder: "Who owns each next step" },
    { id: "nextCheckpoint", label: "Next checkpoint", placeholder: "Deadline, meeting date, milestone" },
  ],
  "Study group": [
    { id: "topics", label: "Topics", placeholder: "Exam units, readings, problem types" },
    { id: "peerQuestions", label: "Peer questions", placeholder: "Questions the group could not fully answer" },
    { id: "practiceGoals", label: "Practice goals", placeholder: "Timed practice, explain one solution, review flashcards" },
  ],
};

function getSpeechRecognitionConstructor() {
  const speechWindow = window as SpeechRecognitionWindow;
  return speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
}

const captureModeLabels: Record<SessionCaptureMode, string> = {
  transcript: "Transcript import",
  online_meeting: "Online meeting capture",
};

function appendCapturedText(current: string, text: string) {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return current;
  return [current.trim(), clean].filter(Boolean).join("\n");
}

function liveCaptureSpeakerLabel(segmentNumber: number) {
  return `Unknown meeting voice ${segmentNumber}`;
}

function formatRosterFromStudents(students: Student[]) {
  return students
    .map((student) => {
      const aliases = uniqueText(student.aliases ?? []).join(", ");
      return [student.name, student.email, aliases].filter(Boolean).join(", ");
    })
    .join("\n");
}

function MeetingCaptureHelpModal({ onClose, onStart }: { onClose: () => void; onStart: () => void }) {
  const dialogRef = useModalFocus(onClose);
  return createPortal(
    <div ref={dialogRef} tabIndex={-1} className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="meeting-capture-title">
      <section className="password-reset-modal capture-help-modal">
        <div className="modal-header">
          <div>
            <span className="eyebrow">Online meeting capture</span>
            <h2 id="meeting-capture-title">Share the meeting tab or window with audio.</h2>
            <p>
              Your browser will ask what to capture. Choose the tab or window where Zoom, Meet, or Teams is running, enable audio sharing if it appears, then keep ClassLoop open.
            </p>
          </div>
          <button className="icon-button" type="button" onClick={onClose} aria-label="Close meeting capture help">
            <X size={18} />
          </button>
        </div>
        <ol className="tutorial-steps">
          <li>
            <strong>Click Start capture</strong>
            <span>ClassLoop will request screen or tab audio if your browser supports it.</span>
          </li>
          <li>
            <strong>Pick the meeting source</strong>
            <span>Select the meeting tab/window and turn on shared audio when prompted.</span>
          </li>
          <li>
            <strong>Paste the platform transcript after class</strong>
            <span>Live text comes from this device's microphone, so it misses student voices in the meeting. The platform transcript is the source for student speech.</span>
          </li>
        </ol>
        <div className="modal-actions">
          <button className="ghost-button" type="button" onClick={onClose}>
            Not now
          </button>
          <button className="primary-button" type="button" onClick={onStart}>
            <PlayCircle size={17} />
            Start capture
          </button>
        </div>
      </section>
    </div>,
    document.body,
  );
}

export function ImportSession({
  ownerEmail,
  setDraft,
  confirmReplaceDraft,
  onDraftCreated,
  onUseDemo,
  recordingConsentRequired,
  rosterTemplates,
  classGroups,
  canCreateSession,
  canUseLiveCapture,
  dailySessionsUsed,
  planName,
  classTemplateCopyUrl,
  initialFormState,
  onFormStateChange,
}: {
  ownerEmail: string;
  setDraft: (session: Session) => void;
  confirmReplaceDraft: () => boolean;
  onDraftCreated: (session: Session) => void;
  onUseDemo: () => void;
  recordingConsentRequired: boolean;
  rosterTemplates: RosterTemplate[];
  classGroups: ClassGroup[];
  canCreateSession: boolean;
  canUseLiveCapture: boolean;
  dailySessionsUsed: number;
  planName: string;
  classTemplateCopyUrl?: string;
  initialFormState: ImportFormState;
  onFormStateChange: (state: ImportFormState) => void;
}) {
  const [title, setTitle] = useState(initialFormState.title);
  const [template, setTemplate] = useState<SessionType>(initialFormState.template);
  const [transcript, setTranscript] = useState(initialFormState.transcript);
  const [notes, setNotes] = useState(initialFormState.notes);
  const [roster, setRoster] = useState(initialFormState.roster);
  const [resources, setResources] = useState(initialFormState.resources);
  const [fileName, setFileName] = useState("");
  const [templateDetails, setTemplateDetails] = useState<Record<string, string>>(initialFormState.templateDetails);
  const [captureMode, setCaptureMode] = useState<SessionCaptureMode>("transcript");
  const [captureStatus, setCaptureStatus] = useState<"idle" | "recording" | "stopped">("idle");
  const [captureMessage, setCaptureMessage] = useState("");
  const [planMessage, setPlanMessage] = useState("");
  const [recordedSeconds, setRecordedSeconds] = useState(0);
  const [recordedAudioUrl, setRecordedAudioUrl] = useState("");
  const [recordedAudioLabel, setRecordedAudioLabel] = useState("");
  const [structuredTranscript, setStructuredTranscript] = useState<StructuredTranscript | undefined>();
  const [whisperStatus, setWhisperStatus] = useState("");
  const [showMeetingHelp, setShowMeetingHelp] = useState(false);
  const [transcriptionAvailable, setTranscriptionAvailable] = useState(true);
  const [recordingConsent, setRecordingConsent] = useState(!recordingConsentRequired);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<BlobPart[]>([]);
  const speechRecognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const captureTimerRef = useRef<number | null>(null);
  const captureStartedAtRef = useRef<number | null>(null);
  const liveSegmentCountRef = useRef(0);
  const activeTemplateFields = templateDetailFields[template];
  const matchingRosterTemplates = useMemo(
    () => rosterTemplates.filter((templateItem) => templateItem.sessionType === template),
    [rosterTemplates, template],
  );
  const [loadedRosterTemplateId, setLoadedRosterTemplateId] = useState("");
  const matchingClassGroups = useMemo(
    () => classGroups.filter((group) => group.defaultSessionType === template || !template),
    [classGroups, template],
  );
  const [loadedClassGroupId, setLoadedClassGroupId] = useState(initialFormState.loadedClassGroupId);
  const loadedTemplateRoster = rosterTemplates.find((templateItem) => templateItem.id === loadedRosterTemplateId);
  const loadedRosterStudents =
    classGroups.find((group) => group.id === loadedClassGroupId)?.students ?? loadedTemplateRoster?.students;
  // The name/email text drops revoked access, guardians and email-less students, so draft from the saved
  // students themselves while the teacher has not edited the preloaded text.
  const rosterStudentsForDraft =
    loadedRosterStudents && roster === formatRosterFromStudents(loadedRosterStudents) ? loadedRosterStudents : undefined;

  useEffect(() => {
    onFormStateChange({ title, transcript, notes, roster, resources, template, templateDetails, loadedClassGroupId });
  }, [loadedClassGroupId, notes, onFormStateChange, resources, roster, template, templateDetails, title, transcript]);
  // Speaker parsing walks every transcript line, so keep typing responsive on long pastes.
  const deferredTranscript = useDeferredValue(transcript);
  const transcriptSpeakerCount = useMemo(
    () => (deferredTranscript.trim() ? extractTranscriptSpeakers(deferredTranscript).length : 0),
    [deferredTranscript],
  );
  const transcriptFormatWarning =
    deferredTranscript.trim().length > 80 && transcriptSpeakerCount === 0
      ? "No speaker labels were detected. ClassLoop can still draft from the roster, notes, and transcript text, but review matching before publishing."
      : "";
  const hasSessionContext = Boolean(transcript.trim() || notes.trim() || Object.values(templateDetails).some((value) => value.trim()));
  const importPreflightWarnings = [
    !hasSessionContext ? "Add transcript text, meeting notes, or template details before generating a draft." : "",
    !roster.trim()
      ? "No roster is loaded yet. ClassLoop can estimate speaker names, but you will still need to confirm the roster and add student emails before publishing."
      : "",
  ].filter(Boolean);
  const malformedResourceLineCount = useMemo(
    () =>
      resources
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !/https?:\/\/[^\s)]+/i.test(line)).length,
    [resources],
  );
  const resourceFormatWarning = malformedResourceLineCount
    ? String(malformedResourceLineCount) +
      " resource " +
      (malformedResourceLineCount === 1 ? "line needs" : "lines need") +
      " http:// or https://. ClassLoop will ignore malformed links until corrected."
    : "";

  useEffect(() => {
    const matchingTemplate = rosterTemplates.find((templateItem) => templateItem.sessionType === template);
    if (!matchingTemplate) {
      setLoadedRosterTemplateId("");
      return;
    }
    const templateRoster = formatRosterFromStudents(matchingTemplate.students);
    // Also re-link on return to the page, so a preloaded roster still drafts from the saved students.
    if (!roster.trim() || roster === templateRoster) {
      setRoster(templateRoster);
      setLoadedRosterTemplateId(matchingTemplate.id);
    }
  }, [rosterTemplates, template]);

  const stopCapture = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }
    mediaRecorderRef.current = null;
    const recognition = speechRecognitionRef.current;
    speechRecognitionRef.current = null;
    recognition?.stop();
    mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    mediaStreamRef.current = null;
    if (captureTimerRef.current) window.clearInterval(captureTimerRef.current);
    captureTimerRef.current = null;

    const duration = captureStartedAtRef.current
      ? Math.max(1, Math.round((Date.now() - captureStartedAtRef.current) / 1000))
      : recordedSeconds;
    captureStartedAtRef.current = null;
    setRecordedSeconds(duration);
    setCaptureStatus("stopped");
    setCaptureMessage(
      `${captureModeLabels[captureMode]} stopped${transcriptionAvailable ? "." : ". Add notes if the browser did not create a live transcript."}`,
    );
  };
  // Track "ended" handlers outlive the render that started capture, so they call the latest stopCapture.
  const stopCaptureRef = useRef(stopCapture);
  stopCaptureRef.current = stopCapture;

  const startSpeechRecognition = () => {
    const SpeechRecognitionCtor = getSpeechRecognitionConstructor();
    if (!SpeechRecognitionCtor) {
      setTranscriptionAvailable(false);
      setCaptureMessage("Capture is active, but live transcription is not available in this browser. Paste a platform transcript or add notes before generating.");
      return;
    }

    const recognition = new SpeechRecognitionCtor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = "en-US";
    recognition.onresult = (event) => {
      let finalText = "";
      for (let index = event.resultIndex ?? 0; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (result?.isFinal && result[0]?.transcript) {
          finalText = appendCapturedText(finalText, result[0].transcript);
        }
      }
      if (finalText) {
        liveSegmentCountRef.current += 1;
        rapidEnds = 0;
        const speakerLabel = liveCaptureSpeakerLabel(liveSegmentCountRef.current);
        setTranscript((current) => appendCapturedText(current, `${speakerLabel}: ${finalText}`));
      }
    };
    const pauseTranscription = () => {
      if (speechRecognitionRef.current === recognition) speechRecognitionRef.current = null;
      setTranscriptionAvailable(false);
      setCaptureMessage("Capture is active, but transcription paused. Add short notes or paste the meeting transcript before generating.");
    };
    let startedAt = Date.now();
    let rapidEnds = 0;
    recognition.onerror = (event) => {
      // no-speech, network and aborted only end this listening session; onend restarts it.
      if (["not-allowed", "service-not-allowed", "audio-capture"].includes(event?.error ?? "")) pauseTranscription();
    };
    recognition.onend = () => {
      // Chrome ends continuous recognition after silence or a network blip; keep listening until Stop.
      // stopCapture and unmount clear the ref before stop(), so this never restarts a finished capture.
      if (speechRecognitionRef.current !== recognition) return;
      rapidEnds = Date.now() - startedAt < 1000 ? rapidEnds + 1 : 0;
      if (rapidEnds >= 3) {
        pauseTranscription();
        return;
      }
      try {
        startedAt = Date.now();
        recognition.start();
      } catch {
        pauseTranscription();
      }
    };
    recognition.start();
    speechRecognitionRef.current = recognition;
    setTranscriptionAvailable(true);
  };

  const meetingCaptureUnsupportedMessage = "This browser cannot capture a meeting tab. Paste or upload the platform transcript.";
  // The desktop shells have no tab picker or speech recognition backend, so capture there would record nothing useful.
  const meetingCaptureInDesktopShell = canUseDesktopStateApi();

  const startOnlineMeetingCapture = async () => {
    const mode: SessionCaptureMode = "online_meeting";
    if (!canUseLiveCapture) {
      setPlanMessage("Online meeting capture is a Pro feature. Upgrade to Pro to unlock it.");
      return;
    }
    if (recordingConsentRequired && !recordingConsent) {
      setCaptureMessage("Confirm recording/capture permission before starting.");
      return;
    }
    // No microphone fallback: recording the room is the removed in-person capture mode.
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setCaptureMessage(meetingCaptureUnsupportedMessage);
      return;
    }
    if (captureStatus === "recording") stopCapture();
    setCaptureMode(mode);
    setCaptureMessage("");
    setStructuredTranscript(undefined);
    liveSegmentCountRef.current = 0;

    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      const startedMessage =
        stream.getAudioTracks().length > 0
          ? "Online meeting capture is running and recording the shared audio for local playback. Live text comes from this device's microphone, so paste the platform transcript after class for student speech."
          : "Online meeting capture is running, but no meeting audio track was shared. Live text comes from this device's microphone only; paste the platform transcript after class for student speech.";

      // Track the acquired source before constructing dependent resources so
      // every later failure path can release camera/microphone/screen tracks.
      mediaStreamRef.current = stream;
      // The browser's own "Stop sharing" ends the tracks; finish the capture instead of showing Recording forever.
      // onended rather than addEventListener so simple track mocks keep working.
      stream.getTracks().forEach((track) => {
        track.onended = () => {
          if (mediaStreamRef.current === stream) stopCaptureRef.current();
        };
      });
      if (recordedAudioUrl) {
        setRecordedAudioUrl("");
        setRecordedAudioLabel("");
      }
      recordedChunksRef.current = [];
      const audioTracks = stream.getAudioTracks();
      // Without shared audio there is nothing to record; an audio recorder on the screen video would fail or buffer video.
      if (typeof MediaRecorder !== "undefined" && audioTracks.length > 0) {
        const recorderStream = new MediaStream(audioTracks);
        const mimeType = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "";
        const recorder = new MediaRecorder(recorderStream, mimeType ? { mimeType } : undefined);
        recorder.ondataavailable = (event) => {
          if (event.data.size > 0) recordedChunksRef.current.push(event.data);
        };
        const recorderStartedAt = Date.now();
        recorder.onstop = () => {
          if (!recordedChunksRef.current.length) return;
          const blob = new Blob(recordedChunksRef.current, { type: recorder.mimeType || "audio/webm" });
          const nextUrl = URL.createObjectURL(blob);
          setRecordedAudioUrl(nextUrl);
          setRecordedAudioLabel(
            `${captureModeLabels[mode]} · ${Math.max(1, Math.round((Date.now() - recorderStartedAt) / 1000))}s`,
          );
        };
        mediaRecorderRef.current = recorder;
        recorder.start();
      }

      captureStartedAtRef.current = Date.now();
      setRecordedSeconds(0);
      setCaptureStatus("recording");
      setCaptureMessage(startedMessage);

      captureTimerRef.current = window.setInterval(() => {
        if (captureStartedAtRef.current) {
          setRecordedSeconds(Math.max(1, Math.round((Date.now() - captureStartedAtRef.current) / 1000)));
        }
      }, 1000);

      startSpeechRecognition();
    } catch (error) {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // The recorder itself failed; the source tracks still need cleanup.
        }
      }
      mediaRecorderRef.current = null;
      const recognition = speechRecognitionRef.current;
      speechRecognitionRef.current = null;
      recognition?.stop();
      mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
      if (captureTimerRef.current !== null) window.clearInterval(captureTimerRef.current);
      captureTimerRef.current = null;
      captureStartedAtRef.current = null;
      setCaptureStatus("idle");
      setCaptureMessage(
        error instanceof DOMException && error.name === "NotSupportedError"
          ? meetingCaptureUnsupportedMessage
          : "Capture permission was not granted, or this browser cannot capture that source. You can still paste or upload the transcript.",
      );
    }
  };

  useEffect(() => {
    return () => {
      // Detach the handlers first: after unmount onstop would create an object URL nobody revokes.
      const recorder = mediaRecorderRef.current;
      mediaRecorderRef.current = null;
      if (recorder) {
        recorder.onstop = null;
        recorder.ondataavailable = null;
        if (recorder.state !== "inactive") recorder.stop();
      }
      recordedChunksRef.current = [];
      const recognition = speechRecognitionRef.current;
      speechRecognitionRef.current = null;
      recognition?.stop();
      const stream = mediaStreamRef.current;
      mediaStreamRef.current = null;
      stream?.getTracks().forEach((track) => track.stop());
      if (captureTimerRef.current) window.clearInterval(captureTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!recordedAudioUrl) return;
    return () => URL.revokeObjectURL(recordedAudioUrl);
  }, [recordedAudioUrl]);

  const loadSample = () => {
    if (captureStatus === "recording") stopCapture();
    setTitle("Geometry Review: Similar Triangles + Algebra");
    setTemplate("Math review");
    setCaptureMode("transcript");
    setTranscript(sampleTranscript);
    setStructuredTranscript(
      createStructuredTranscriptFromText(sampleTranscript, {
        title: "Geometry Review transcript",
        source: "paste",
      }),
    );
    setNotes(sampleNotes);
    setRoster(sampleRoster);
    setResources("https://example.com/similar-triangles-review");
    setTemplateDetails({
      practiceProblems: "Problems 7-12 on the similar triangles worksheet",
      focusSkills: "AA similarity, corresponding sides, proportions, and missing side lengths",
      commonMistakes: "Cross-multiplication order and matching the wrong sides",
    });
    onUseDemo();
  };

  const handleTranscriptFile = async (file?: File) => {
    if (!file) return;
    if (captureStatus === "recording") stopCapture();
    setCaptureMode("transcript");
    if (!isTextTranscriptFile(file)) {
      setWhisperStatus("Upload a .txt, .vtt, or .srt transcript. ClassLoop does not send recordings to a paid transcription service.");
      return;
    }
    // A rejected, empty or unreadable file leaves the transcript already pasted or captured in place.
    try {
      const text = await readTranscriptFileText(file);
      if (!text.trim()) {
        setCaptureMessage("");
        setWhisperStatus(`${file.name} is empty. Choose another transcript or paste transcript text.`);
        return;
      }
      setFileName(file.name);
      setStructuredTranscript(
        createStructuredTranscriptFromText(text, {
          title: `${title || file.name} transcript`,
          source: "file",
        }),
      );
      setCaptureMessage(`Loaded ${file.name}.`);
      setWhisperStatus("");
      setTranscript(text);
    } catch (error) {
      setCaptureMessage("");
      setWhisperStatus(
        file.size > transcriptFileMaxBytes && error instanceof Error
          ? error.message
          : `ClassLoop could not read ${file.name}. Choose a .txt, .vtt, or .srt file, or paste the transcript.`,
      );
    }
  };

  const generateDraft = () => {
    if (!hasSessionContext) {
      setPlanMessage("Add transcript text, meeting notes, or template details before generating a draft.");
      return;
    }
    const tooLargeMessage = transcriptTooLargeMessage(transcript);
    if (tooLargeMessage) {
      setPlanMessage(tooLargeMessage);
      return;
    }
    if (!canCreateSession) {
      setPlanMessage(
        `${planName} lets you generate 1 session per day. You have used ${Math.min(
          dailySessionsUsed,
          1,
        )}/1 today. Upgrade to Pro for unlimited sessions, or come back after midnight.`,
      );
      return;
    }
    if (!confirmReplaceDraft()) return;
    setPlanMessage("");
    // Generating mid-capture unmounts this page, so measure the running capture here.
    const captureSeconds = captureStartedAtRef.current
      ? Math.max(1, Math.round((Date.now() - captureStartedAtRef.current) / 1000))
      : recordedSeconds;
    const detailNotes = activeTemplateFields
      .map((field) => {
        const value = templateDetails[field.id]?.trim();
        return value ? `${field.label}: ${value}` : "";
      })
      .filter(Boolean)
      .join("\n");
    const captureNotes =
      captureMode === "transcript"
        ? ""
        : [
            `Capture method: ${captureModeLabels[captureMode]}.`,
            captureSeconds ? `Captured duration: ${captureSeconds} seconds.` : "",
            recordingConsent ? "Audio capture consent was confirmed before capture." : "",
            captureMode === "online_meeting"
              ? "Online meeting capture recorded shared tab/window audio for local playback only. Live text came from this device's microphone, so student speech needs the platform transcript."
              : "",
            transcriptionAvailable ? "Live transcript was added when available." : "No live transcript was available; teacher notes should guide the draft.",
          ]
            .filter(Boolean)
            .join("\n");
    const transcriptSource =
      captureMode !== "transcript"
        ? transcript.trim()
          ? "live_transcription"
          : "audio_recording"
        : fileName
          ? "file"
          : "paste";
    const session = {
      ...createGeneratedSession({
        title,
        template,
        transcript,
        notes: [notes, detailNotes, captureNotes].filter(Boolean).join("\n\n"),
        roster,
        rosterStudents: rosterStudentsForDraft,
        resources,
        captureMode,
        captureSourceLabel: captureModeLabels[captureMode],
        captureDurationSeconds: captureSeconds || undefined,
        transcriptSource,
        structuredTranscript:
          structuredTranscript ??
          createStructuredTranscriptFromText(transcript, {
            title: `${title || "Class session"} transcript`,
            source: transcriptSource,
            durationSeconds: captureSeconds || undefined,
          }),
      }),
    };
    const selectedGroup = classGroups.find((group) => group.id === loadedClassGroupId);
    setDraft({
      ...session,
      ownerEmail,
      classGroupId: selectedGroup?.id,
      classGroupName: selectedGroup?.name,
    });
    onDraftCreated(session);
    navigate("processing", { session: session.id });
  };

  const updateTemplateDetail = (id: string, value: string) => {
    setTemplateDetails((current) => ({ ...current, [id]: value }));
  };

  const useSavedRoster = (templateId: string) => {
    setLoadedRosterTemplateId(templateId);
    setLoadedClassGroupId("");
    const selectedTemplate = rosterTemplates.find((templateItem) => templateItem.id === templateId);
    if (selectedTemplate) {
      setRoster(formatRosterFromStudents(selectedTemplate.students));
    }
  };

  const useClassGroup = (groupId: string) => {
    setLoadedClassGroupId(groupId);
    setLoadedRosterTemplateId("");
    const selectedGroup = classGroups.find((group) => group.id === groupId);
    if (selectedGroup) {
      setTemplate(selectedGroup.defaultSessionType);
      setRoster(formatRosterFromStudents(selectedGroup.students));
    }
  };

  const chooseTemplate = (option: SessionType) => {
    setTemplate(option);
    setTemplateDetails({});
    const savedRoster = rosterTemplates.find((templateItem) => templateItem.sessionType === option);
    // Only replace an empty roster or one still equal to the saved roster preloaded earlier, never pasted text.
    const rosterIsReplaceable =
      !roster.trim() || Boolean(loadedTemplateRoster && roster === formatRosterFromStudents(loadedTemplateRoster.students));
    if (savedRoster && rosterIsReplaceable) {
      setRoster(formatRosterFromStudents(savedRoster.students));
      setLoadedRosterTemplateId(savedRoster.id);
      setLoadedClassGroupId("");
    } else {
      setLoadedRosterTemplateId("");
    }
  };

  return (
    <div className="page-stack">
      <section className="import-layout">
        <div className="import-main">
          <div className="section-heading">
            <span className="eyebrow">New class record</span>
            <h2>Import a transcript, notes, or both.</h2>
            <p>ClassLoop will draft your review page, then wait for your approval before students see anything.</p>
          </div>

          <div className="form-grid">
            <label className="field wide">
              <span>Session title</span>
              <input value={title} onChange={(event) => setTitle(event.target.value)} />
            </label>
            <label className="field wide">
              <span>Session template</span>
              <select value={template} onChange={(event) => chooseTemplate(event.target.value as SessionType)}>
                {templateOptions.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
              <small className="field-helper">{templateDescriptions[template]}</small>
            </label>
            <p className="field-helper wide">
              Drafts use a pasted roster, a saved class roster, or a saved roster template. Import and manage external
              class data from the Classes or Rosters pages.
            </p>
            {(matchingRosterTemplates.length > 0 || matchingClassGroups.length > 0) && (
              <div className="saved-roster-row wide">
                {matchingClassGroups.length > 0 && (
                  <label className="field compact">
                    <span>Preload class roster</span>
                    <select value={loadedClassGroupId} onChange={(event) => useClassGroup(event.target.value)}>
                      <option value="">Choose a saved class</option>
                      {matchingClassGroups.map((group) => (
                        <option key={group.id} value={group.id}>
                          {group.name} · {group.students.length} students
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {matchingRosterTemplates.length > 0 && (
                  <label className="field compact">
                    <span>Preload saved roster</span>
                    <select value={loadedRosterTemplateId} onChange={(event) => useSavedRoster(event.target.value)}>
                      <option value="">Choose a saved roster</option>
                      {matchingRosterTemplates.map((templateItem) => (
                        <option key={templateItem.id} value={templateItem.id}>
                          {templateItem.name} · {templateItem.students.length} students
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            )}
            {activeTemplateFields.length > 0 && (
              <div className="template-detail-card wide">
                <div>
                  <strong>{template} details</strong>
                  <small>These optional fields shape the draft without adding extra review work later.</small>
                </div>
                <div className="template-detail-grid">
                  {activeTemplateFields.map((field) => (
                    <label key={field.id} className="field compact">
                      <span>{field.label}</span>
                      <textarea
                        value={templateDetails[field.id] ?? ""}
                        onChange={(event) => updateTemplateDetail(field.id, event.target.value)}
                        placeholder={field.placeholder}
                      />
                    </label>
                  ))}
                </div>
              </div>
            )}
            <div className="capture-panel wide">
              <div>
                <span className="eyebrow">Capture source</span>
                <h3>Use a transcript or meeting audio.</h3>
                <p>
                  Transcript paste/upload stays the most reliable path. Live capture is best-effort, consent-first, and keeps speaker matching in your hands.
                </p>
              </div>
              <div className="capture-mode-grid">
                <button
                  type="button"
                  className={captureMode === "transcript" ? "capture-mode-card active" : "capture-mode-card"}
                  onClick={() => {
                    if (captureStatus === "recording") stopCapture();
                    setCaptureMode("transcript");
                  }}
                >
                  <UploadCloud size={18} />
                  <strong>Transcript</strong>
                  <small>Upload or paste Zoom, Meet, text, VTT, or notes.</small>
                </button>
                <button
                  type="button"
                  className={[
                    "capture-mode-card",
                    captureMode === "online_meeting" ? "active" : "",
                    canUseLiveCapture ? "" : "locked",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  disabled={meetingCaptureInDesktopShell}
                  onClick={() => {
                    if (!canUseLiveCapture) {
                      setPlanMessage("Online meeting capture is available with Pro.");
                      return;
                    }
                    setCaptureMode("online_meeting");
                    setShowMeetingHelp(true);
                  }}
                >
                  <PlayCircle size={18} />
                  <strong>Online meeting</strong>
                  <small>
                    {meetingCaptureInDesktopShell
                      ? "Not available in the desktop app. Paste or upload the meeting transcript, or capture from ClassLoop on the web in Chrome or Edge."
                      : "Capture a tab or window with audio when the browser supports it."}
                  </small>
                  {!canUseLiveCapture && <small className="pro-lock-note">Pro only</small>}
                </button>
              </div>
              {(captureMode !== "transcript" || captureStatus === "recording") && (
                <div className="capture-controls">
                  <div>
                    <strong>
                      {captureStatus === "recording"
                          ? "Recording now"
                          : captureModeLabels[captureMode]}
                    </strong>
                    <small>
                      {captureStatus === "recording"
                        ? `${recordedSeconds}s captured`
                        : "Start capture when the call begins. If live text is incomplete, paste the platform transcript afterward."}
                    </small>
                  </div>
                  {recordingConsentRequired && (
                    <label className="capture-consent">
                      <input
                        type="checkbox"
                        checked={recordingConsent}
                        onChange={(event) => setRecordingConsent(event.target.checked)}
                      />
                      <span>I have permission to capture audio notes for this class session.</span>
                    </label>
                  )}
                  <div className="capture-buttons">
                    <button
                      type="button"
                      className="primary-button"
                      onClick={startOnlineMeetingCapture}
                      disabled={captureStatus === "recording" || (recordingConsentRequired && !recordingConsent)}
                    >
                      <Mic2 size={17} />
                      Start capture
                    </button>
                    <button
                      type="button"
                      className="ghost-button"
                      onClick={stopCapture}
                      disabled={captureStatus !== "recording"}
                    >
                      <CheckCircle2 size={17} />
                      Stop
                    </button>
                  </div>
                </div>
              )}
              {recordedAudioUrl && (
                <div className="recording-review">
                  <div>
                    <strong>Recording ready</strong>
                    <small>{recordedAudioLabel || `${captureModeLabels[captureMode]} captured`}</small>
                  </div>
                  <audio controls src={recordedAudioUrl} />
                  <small>Playback stays local. Live browser speech segments stay reviewable in the transcript box below.</small>
                </div>
              )}
              {captureMode !== "transcript" && (
                <div className="capture-guidance">
                  <CheckCircle2 size={17} />
                  <div>
                    <strong>No voiceprints are created.</strong>
                    <small>
                      ClassLoop labels live speech as unknown voice segments. After the draft is created, link each segment to a roster student,
                      add a new student, or leave it unassigned.
                    </small>
                  </div>
                </div>
              )}
              {captureMessage && <p className="capture-message">{captureMessage}</p>}
              {whisperStatus && <p className="capture-message">{whisperStatus}</p>}
            </div>
            {captureMode === "transcript" && (
              <>
                <label className="upload-zone wide">
                  <UploadCloud size={24} />
                  <strong>{fileName || "Upload a transcript"}</strong>
                  <small>Use a .txt, .vtt, or .srt export. Audio and video are never uploaded for paid transcription.</small>
                  <input
                    type="file"
                    accept=".txt,.vtt,.srt,text/plain,text/vtt"
                    onChange={(event) => {
                      const input = event.currentTarget;
                      // Clear the picker afterwards so the same file can be chosen again.
                      void handleTranscriptFile(input.files?.[0]).finally(() => {
                        input.value = "";
                      });
                    }}
                  />
                </label>
              </>
            )}
            {/* Shown in both modes: live capture text lands here and online mode can paste the platform transcript. */}
            <label className="field paste-field large-paste wide">
              <span>Paste transcript text</span>
              <textarea
                value={transcript}
                onChange={(event) => {
                  setTranscript(event.target.value);
                  setStructuredTranscript(undefined);
                  setFileName("");
                }}
                placeholder="Paste the raw transcript here..."
              />
            </label>
          </div>
        </div>

        <aside className="import-summary">
          <div className="summary-card">
            <span className="summary-icon">
              <Sparkles size={22} />
            </span>
            <h3>Draft will include</h3>
            <ul>
              <li>Clean teacher recap</li>
              <li>Homework and due dates</li>
              <li>Personal student reminders</li>
              <li>Attendance and quiet flags</li>
              <li>Student dashboard updates</li>
            </ul>
            <button className="text-button sample-link" onClick={loadSample}>
              <PlayCircle size={18} />
              Use geometry sample
            </button>
            {transcriptFormatWarning && (
              <p className="settings-message" role="status">
                {transcriptFormatWarning}
              </p>
            )}
            {resourceFormatWarning && (
              <p className="settings-message" role="status">
                {resourceFormatWarning}
              </p>
            )}
            {importPreflightWarnings.map((warning) => (
              <p key={warning} className="settings-message" role="status">
                {warning}
              </p>
            ))}
            <button className="primary-button full" onClick={generateDraft} disabled={!canCreateSession || !hasSessionContext}>
              <Wand2 size={18} />
              Generate draft
            </button>
            <TemplateLinkCard
              title="Google Docs class template"
              detail="Make a copy, fill in class context, roster notes, resources, questions, and due dates, then paste or upload the meeting record here."
              url={classTemplateCopyUrl}
            />
            {!canCreateSession && !planMessage && (
              <p className="settings-message">
                Free accounts can generate 1 session per day. This unlocks again after midnight, or you can upgrade to Pro.
              </p>
            )}
            {(planMessage || !canCreateSession) && (
              <>
                {planMessage && <p className="settings-message">{planMessage}</p>}
                <button className="ghost-button full" type="button" onClick={() => navigate("billing")}>
                  View plan options
                </button>
              </>
            )}
          </div>
          <div className="summary-input-card">
            <div className="summary-fields">
              <label className="field compact">
                <span>Meeting notes</span>
                <textarea
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  placeholder="Quick reminders, homework notes, absences"
                />
              </label>
              <label className="field compact">
                <span>Roster</span>
                <textarea
                  value={roster}
                  onChange={(event) => setRoster(event.target.value)}
                  placeholder="Name, email per line"
                />
              </label>
              <label className="field compact">
                <span>Resources</span>
                <textarea
                  value={resources}
                  onChange={(event) => setResources(event.target.value)}
                  placeholder="Paste links or resources"
                />
              </label>
            </div>
          </div>
        </aside>
      </section>
      {showMeetingHelp && (
        <MeetingCaptureHelpModal
          onClose={() => setShowMeetingHelp(false)}
          onStart={() => {
            setShowMeetingHelp(false);
            void startOnlineMeetingCapture();
          }}
        />
      )}
    </div>
  );
}

const processingSteps = [
  "Reading transcript and notes",
  "Finding participation signals",
  "Drafting student follow-ups",
  "Preparing teacher review",
];

export function Processing({ draft }: { draft: Session | null }) {
  const [step, setStep] = useState(0);
  const steps = processingSteps;

  useEffect(() => {
    setStep(0);
    const timers = steps.map((_, index) => window.setTimeout(() => setStep(index), index * 520));
    return () => timers.forEach(window.clearTimeout);
  }, [draft?.id, steps]);

  useEffect(() => {
    if (step < steps.length - 1) return undefined;
    // Replace, not push, so browser Back from Review skips this transient page.
    const finish = window.setTimeout(
      () => window.location.replace(`${window.location.pathname}${window.location.search}#/review`),
      650,
    );
    return () => window.clearTimeout(finish);
  }, [step, steps.length]);

  return (
    <div className="processing-page">
      <div className="processing-core">
        <span className="processing-orbit">
          <Sparkles size={34} />
        </span>
        <span className="eyebrow">Draft in progress</span>
        <h2>{draft?.title ?? "Preparing draft"}</h2>
        <p>ClassLoop is turning the messy record into a teacher-editable follow-up loop.</p>
        <div className="processing-steps">
          {steps.map((item, index) => (
            <div key={item} className={index <= step ? "processing-step active" : "processing-step"}>
              <CheckCircle2 size={17} />
              <span>{item}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
