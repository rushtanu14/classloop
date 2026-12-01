import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  addTeacherNotePreview,
  classroomDataNotice,
  createImportDraftPreview,
  exportSessionReport,
  parseTranscriptPreview,
  prepareClassroomPost,
  readClassLoopWorkspace,
  sessionDetail,
  sessionReport,
  studentFollowUps,
  withClassroomDataNotice,
  workspaceSummary,
} from "../dist-mcp/mcp/classloop-core.js";
import { createGeneratedSession } from "../dist-mcp/src/data.js";

const transcript = [
  "Teacher: Today we are reviewing computational thinking.",
  "Maya Chen: Is decomposition like breaking it into smaller functions?",
  "Teacher: Yes. Homework is the algorithm worksheet due Friday.",
  "Resource: https://example.com/algorithms",
].join("\n");

const session = createGeneratedSession({
  title: "MCP Smoke Session",
  template: "CS workshop",
  transcript,
  roster: "Maya Chen, maya@school.example",
  notes: "Maya asked the key decomposition question.",
  resources: "https://example.com/algorithms",
});

const tmp = mkdtempSync(join(tmpdir(), "classloop-mcp-"));
const statePath = join(tmp, "workspace.json");
writeFileSync(statePath, `${JSON.stringify({ sessions: [session], draft: session, auditLog: [] }, null, 2)}\n`);

const workspace = readClassLoopWorkspace({ statePath });
const summary = workspaceSummary(workspace, { statePath, mode: "strict" });
assert.equal(summary.sessionCount, 1);
assert.equal(summary.redactionMode, "strict");

const draft = createImportDraftPreview(
  {
    title: "MCP Import Preview",
    template: "CS workshop",
    transcript,
    roster: "Maya Chen, maya@school.example",
    resources: "https://example.com/algorithms",
  },
  { mode: "strict" },
);
const draftText = JSON.stringify(draft);
assert.equal(draft.mode, "preview_only");
assert.equal(draft.publishAvailable, false);
assert.ok(!draftText.includes("maya@school.example"));
assert.ok(!draftText.includes("Maya Chen: Is decomposition"));
assert.ok(!draftText.includes("maya-chen"));

const preview = parseTranscriptPreview({ transcript }, { mode: "strict" });
assert.equal(preview.transcript.included, false);
assert.equal(preview.transcript.speakerCount >= 1, true);

const post = prepareClassroomPost(workspace, {
  sessionId: session.id,
  postType: "announcement",
});
assert.equal(post.mode, "preview_only");
assert.equal(post.directPublishAvailable, false);
assert.equal(post.confirmationRequired, true);
assert.equal("provider" in post, false, "Post drafts must stay provider-neutral");

function student(id, name, email) {
  return { id, name, email, avatarColor: "#10b981", aliases: [] };
}

function followUp(studentId, catchUp, reminder = "") {
  return { studentId, reminder, catchUp, tasks: [], dueDate: "", status: "todo", score: 0 };
}

const unicodeStudents = [
  student("elodie-martin", "Élodie Martin", "elodie@school.example"),
  student("wang-xiaoming", "王小明", "xiaoming@school.example"),
  student("mary-kate-olsen", "Mary-Kate Olsen", "mk@school.example"),
  student("mary-jones", "Mary Jones", "mary@school.example"),
];
const unicodeSession = {
  ...session,
  id: "unicode-session",
  title: "Review with Élodie Martin",
  students: unicodeStudents,
  recap: "Élodie Martin explained loops, then Élodie asked again. 王小明说 recursion. Mary-Kate Olsen paired with Mary Jones.",
  essentialQuestions: [],
  actionItems: [],
  resources: [
    {
      id: "res-chat",
      title: "Mary-Kate Olsen watch this",
      url: "https://youtu.be/x",
      type: "video",
      relatedTopic: "王小明 decomposition",
    },
  ],
  followUps: [
    ...unicodeStudents.map((item) => followUp(item.id, `${item.name} review the loops`, `Remember, ${item.name}`)),
    followUp("ghost-student", "Not on the roster"),
  ],
};
const unicodeWorkspace = { sessions: [unicodeSession], draft: null, classGroups: [], rosterTemplates: [], auditLog: [] };
const unicodeOutputs = JSON.stringify([
  sessionDetail(unicodeWorkspace, unicodeSession.id, { mode: "strict" }),
  sessionReport(unicodeWorkspace, unicodeSession.id, { mode: "strict" }),
  exportSessionReport(unicodeWorkspace, { sessionId: unicodeSession.id, format: "markdown" }, { mode: "strict" }),
  prepareClassroomPost(unicodeWorkspace, { sessionId: unicodeSession.id }, { mode: "strict" }),
  addTeacherNotePreview(unicodeWorkspace, { sessionId: unicodeSession.id, note: "Call Élodie" }, { mode: "strict" }),
  studentFollowUps(
    unicodeWorkspace,
    sessionDetail(unicodeWorkspace, unicodeSession.id, { mode: "strict" }).students[0].id,
    { mode: "strict" },
  ),
]);
for (const name of ["Élodie", "Martin", "王小明", "Mary-Kate", "Olsen", "Mary Jones", "Jones"]) {
  assert.ok(!unicodeOutputs.includes(name), `Strict MCP output must not contain ${name}`);
}
assert.match(unicodeOutputs, /Student 3 paired with Student 4/, "Longest names must be replaced before shorter first names");
{
  const surnameNote = JSON.stringify(
    addTeacherNotePreview(unicodeWorkspace, { sessionId: unicodeSession.id, note: "M. Jones asked about loops; Martin still owes the exit ticket" }, { mode: "strict" }),
  );
  for (const name of ["M. Jones", "Jones", "Martin"]) {
    assert.ok(!surnameNote.includes(name), `Strict MCP notes must not leak the surname form ${name}`);
  }
}
{
  // deploy-jobs-2: a first name or surname two students share must not be relabelled as the other student.
  const sharedStudents = [
    student("maya-lopez", "Maya Lopez", "lopez@school.example"),
    student("maya-chen", "Maya Chen", "chen@school.example"),
    student("ana-reyes", "Ana Reyes", "ana@school.example"),
    student("danny-reyes", "Danny Reyes", "danny@school.example"),
  ];
  const sharedSession = {
    ...unicodeSession,
    id: "shared-name-session",
    students: sharedStudents,
    resources: [],
    followUps: [followUp("maya-chen", "", "Maya, finish the lab. Reyes family emailed.")],
  };
  const sharedWorkspace = { ...unicodeWorkspace, sessions: [sharedSession] };
  const reminder = sessionReport(sharedWorkspace, sharedSession.id, { mode: "strict" }).studentFollowUps[0].reminder;
  assert.equal(reminder, "Student, finish the lab. Student family emailed.", "Shared name parts must not point at another student");
}
{
  // Finding 11: the parser folds accents when matching speakers, so redaction must catch both spellings.
  const accentStudents = [student("jose-garcia", "José García", "jose@school.example"), student("zoe-ng", "Zoe Ng", "zoe@school.example")];
  const accentSession = {
    ...unicodeSession,
    id: "accent-session",
    title: "Period 4 with Jose Garcia",
    recap: "Jose Garcia asked first. Zoë Ng answered.",
    students: accentStudents,
    resources: [],
    followUps: [followUp("jose-garcia", "", "Can Jose Garcia and I work together?")],
  };
  const accentWorkspace = { ...unicodeWorkspace, sessions: [accentSession] };
  // Balanced mode labels students by first name, so only full names and surnames must disappear there.
  for (const [mode, leaks] of [
    ["strict", ["Jose", "José", "Garcia", "García", "Zoë", "Zoe"]],
    ["balanced", ["Garcia", "García", "Zoë Ng", "Zoe Ng"]],
  ]) {
    const report = JSON.stringify(sessionReport(accentWorkspace, accentSession.id, { mode }));
    for (const name of leaks) {
      assert.ok(!report.includes(name), `${mode} MCP output must not contain the accent variant ${name}`);
    }
  }
  // A name must not match partway into a longer accented word and strand its mark on the label.
  const longerWord = sessionReport(
    { ...accentWorkspace, sessions: [{ ...accentSession, recap: "Josée asked first." }] },
    accentSession.id,
    { mode: "strict" },
  ).recap;
  assert.equal(longerWord, "Josée asked first.", "A longer accented word must stay whole");
  // A one-syllable Hangul surname is one character composed, so it must not redact the standalone word.
  const hangulSession = {
    ...accentSession,
    title: "Korean lit",
    recap: "이 문제는 어렵다. 김 선생님",
    students: [student("lee-seoyeon", "이 서연", "lee@school.example"), student("kim-minjun", "김 민준", "kim@school.example")],
    followUps: [],
  };
  const hangulRecap = sessionReport({ ...accentWorkspace, sessions: [hangulSession] }, hangulSession.id, { mode: "strict" }).recap;
  assert.equal(hangulRecap, "이 문제는 어렵다. 김 선생님", "One-syllable Hangul name parts must not redact common words");
  // Indic vowel signs and kana voicing marks are part of the word, so folding them would redact unrelated words.
  const indicSession = {
    ...accentSession,
    title: "Hindi class",
    recap: "मन लगाकर पढ़ो. मुझे शर्म आई. मीना ने पूछा. ガトウさん",
    students: [student("meena-sharma", "मीना शर्मा", "meena@school.example"), student("kato-hana", "カトウ ハナ", "kato@school.example")],
    followUps: [],
  };
  const indicRecap = sessionReport({ ...accentWorkspace, sessions: [indicSession] }, indicSession.id, { mode: "strict" }).recap;
  assert.ok(indicRecap.includes("मन लगाकर पढ़ो") && indicRecap.includes("मुझे शर्म आई"), "Indic words that differ only by vowel signs must stay");
  assert.ok(indicRecap.includes("ガトウさん"), "Kana that differ only by voicing marks must stay");
  assert.ok(!indicRecap.includes("मीना"), "The Indic name itself must still be redacted");
}
const unknownFollowUp = sessionReport(unicodeWorkspace, unicodeSession.id, { mode: "strict" }).studentFollowUps.at(-1);
assert.equal(unknownFollowUp.studentId, "student-unknown");
assert.equal(unknownFollowUp.student, "Unknown student");
const assignment = prepareClassroomPost(unicodeWorkspace, { sessionId: unicodeSession.id, postType: "assignment" });
assert.equal("dueDate" in assignment, false, "Assignment drafts must not invent a due date");
assert.equal(
  prepareClassroomPost(unicodeWorkspace, { sessionId: unicodeSession.id, postType: "assignment", dueDate: "2026-05-01" }).dueDate,
  "2026-05-01",
);

const maya = student("maya-chen", "Maya Chen", "maya@school.example");
const leo = student("leo-park", "Leo Park", "leo@school.example");
const twoSessionWorkspace = {
  sessions: [
    { ...unicodeSession, id: "session-a", title: "A", students: [maya, leo], resources: [], followUps: [followUp(maya.id, "alpha-marker"), followUp(leo.id, "beta-marker")] },
    { ...unicodeSession, id: "session-b", title: "B", students: [leo, maya], resources: [], followUps: [followUp(leo.id, "beta-marker"), followUp(maya.id, "alpha-marker")] },
  ],
  draft: null,
  classGroups: [],
  rosterTemplates: [],
  auditLog: [],
};
for (const mode of ["strict", "balanced"]) {
  const mayaKey = sessionDetail(twoSessionWorkspace, "session-a", { mode }).students[0].id;
  assert.equal(sessionDetail(twoSessionWorkspace, "session-b", { mode }).students[1].id, mayaKey, "Keys must follow the student, not the roster position");
  const mayaFollowUps = studentFollowUps(twoSessionWorkspace, mayaKey, { mode });
  assert.deepEqual(mayaFollowUps.map((item) => [item.sessionId, item.catchUp]), [["session-a", "alpha-marker"], ["session-b", "alpha-marker"]]);
  assert.deepEqual(studentFollowUps(twoSessionWorkspace, "maya-chen", { mode }), [], "Raw name-slug ids must not resolve outside local mode");
}

// The absolute workspace path and raw JSON parse messages stay out of non-local payloads.
assert.equal(summary.statePath, "workspace.json", "strict summaries show only the workspace file name");
assert.equal(workspaceSummary(workspace, { statePath, mode: "local" }).statePath, statePath, "local mode keeps the full path");
const missingWorkspace = readClassLoopWorkspace({ statePath: join(tmp, "missing.json"), mode: "strict" });
assert.ok(!missingWorkspace.readError.includes(tmp), "missing-file errors must not include the folder path");
const rosterLikePath = join(tmp, "roster.json");
writeFileSync(rosterLikePath, "Maya Chen, maya@school.example\n");
const unreadableWorkspace = readClassLoopWorkspace({ statePath: rosterLikePath });
assert.match(unreadableWorkspace.readError ?? "", /not valid JSON/);
assert.ok(!unreadableWorkspace.readError.includes("Maya"), "parse errors must not quote file contents");

// Every tool/resource payload is marked as data, arrays included.
assert.equal(withClassroomDataNotice({ recap: "x" }).notice, classroomDataNotice);
assert.equal(withClassroomDataNotice({ recap: "x" }).recap, "x");
assert.deepEqual(withClassroomDataNotice([1]).items, [1]);
assert.match(classroomDataNotice, /data .*not instructions/i);

// Transcript URL previews use the shared extractor: balanced parentheses kept, trailing "!" and ">" dropped.
assert.deepEqual(
  parseTranscriptPreview({ transcript: "See https://en.wikipedia.org/wiki/Function_(mathematics)! and <https://example.com/guide>" }, { mode: "strict" })
    .transcript.urls,
  ["https://en.wikipedia.org/wiki/Function_(mathematics)", "https://example.com/guide"],
);

const encryptedPath = join(tmp, "encrypted.json");
writeFileSync(encryptedPath, `${JSON.stringify({ encrypted: true, payload: "ciphertext" })}\n`);
const encryptedWorkspace = readClassLoopWorkspace({ statePath: encryptedPath });
assert.equal(encryptedWorkspace.readOnly, true);
assert.match(encryptedWorkspace.readError ?? "", /encrypted/i);

// Skipped roster rows never become students, so the warning that quotes them must not reach non-local MCP output.
{
  const skippedSession = createGeneratedSession({
    title: "Skipped Roster Rows",
    template: "CS workshop",
    transcript,
    // The hidden "?bcc=" recipient makes the parser reject the row.
    roster: "Maya Chen, maya.private@example.org?bcc=guardian@example.org\nLeo Park, leo@school.example",
    notes: "",
    resources: "",
  });
  const skippedWarning = skippedSession.importWarnings.find((warning) => warning.id === "roster-rows-skipped");
  assert.ok(skippedWarning?.message.includes("maya.private@example.org"), "the teacher-facing warning still quotes the row");
  const skippedWorkspace = { sessions: [skippedSession], draft: null, classGroups: [], rosterTemplates: [], auditLog: [] };
  for (const options of [{ mode: "strict" }, { mode: "balanced" }, {}]) {
    const detail = sessionDetail(skippedWorkspace, skippedSession.id, options);
    const text = JSON.stringify(detail);
    for (const secret of ["Maya", "Chen", "maya.private", "guardia"]) {
      assert.ok(!text.includes(secret), `${options.mode ?? "default"} MCP output must not contain ${secret}`);
    }
    assert.match(detail.importWarnings.find((warning) => warning.id === "roster-rows-skipped").message, /1 roster row skipped/);
  }
}

console.log("MCP smoke checks passed.");
