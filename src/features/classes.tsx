import {
  ArrowUpRight,
  BookOpen,
  ChevronRight,
  Save,
  Settings2,
  Trash2,
  UploadCloud,
  UserPlus,
  Users,
} from "lucide-react";
import type { AttendanceStatus, ClassGroup, RosterTemplate, Session, SessionType } from "../types";
import { useEffect, useRef, useState } from "react";
import { slugify } from "../transcript";
import { EmptyState, Panel, useModalFocus } from "../app/ui";
import { formatDate } from "../app/utils";
import { navigate } from "../app/routing";
import {
  csvImportMessage,
  downloadTextFile,
  mergeImportedRoster,
  rosterStudentsFromCsv,
  rosterToCsv,
  templateOptions,
} from "../app/session";
import { RosterManager } from "../app/shared-panels";

export function ClassGroupsPage({
  groups,
  rosterTemplates,
  sessions,
  ownerEmail,
  onCreateFromTemplate,
  onCreateTemplateFromGroup,
  onCreateBlank,
  onUpdate,
  onDelete,
}: {
  groups: ClassGroup[];
  rosterTemplates: RosterTemplate[];
  sessions: Session[];
  ownerEmail: string;
  onCreateFromTemplate: (template: RosterTemplate) => void;
  onCreateTemplateFromGroup: (group: ClassGroup) => void;
  onCreateBlank: (group: ClassGroup) => void;
  onUpdate: (groupId: string, changes: Partial<ClassGroup>) => void;
  onDelete: (groupId: string) => void;
}) {
  const [activeGroupId, setActiveGroupId] = useState(groups[0]?.id ?? "");
  const activeGroup = groups.find((group) => group.id === activeGroupId) ?? groups[0];
  const groupSessions = activeGroup
    ? sessions.filter((session) => session.classGroupId === activeGroup.id || session.classGroupName === activeGroup.name)
    : [];

  useEffect(() => {
    if (groups.length && !groups.some((group) => group.id === activeGroupId)) setActiveGroupId(groups[0].id);
    if (!groups.length && activeGroupId) setActiveGroupId("");
  }, [activeGroupId, groups]);

  const createBlankClass = () => {
    const now = new Date().toISOString();
    const group: ClassGroup = {
      id: `class-group-${Date.now().toString(36)}`,
      ownerEmail,
      name: "New class",
      description: "",
      defaultSessionType: "General classroom",
      students: [],
      createdAt: now,
      updatedAt: now,
    };
    onCreateBlank(group);
    setActiveGroupId(group.id);
  };

  if (!groups.length) {
    return (
      <div className="page-stack class-group-page">
        <section className="review-banner">
          <div>
            <span className="eyebrow">Class manager</span>
            <h2>Keep each class roster ready for the next session.</h2>
            <p>Create a class manually or turn an existing saved roster into a reusable class group.</p>
          </div>
          <button className="primary-button" type="button" onClick={createBlankClass}>
            <UserPlus size={17} />
            Create class
          </button>
        </section>
        <section className={rosterTemplates.length > 0 ? "content-grid two-columns align-start" : "class-empty-center"}>
          <EmptyState
            icon={BookOpen}
            title="No classes yet"
            detail="Create a class here, then manage its roster from the Rosters tab."
            action="Create class"
            onAction={createBlankClass}
          />
          {rosterTemplates.length > 0 && (
            <Panel title="Start from a saved roster" icon={Users}>
              <div className="roster-template-list">
                {rosterTemplates.map((template) => (
                  <button key={template.id} className="roster-template-card" type="button" onClick={() => onCreateFromTemplate(template)}>
                    <strong>{template.name}</strong>
                    <span>{template.sessionType}</span>
                    <small>{template.students.length} students</small>
                  </button>
                ))}
              </div>
            </Panel>
          )}
        </section>
      </div>
    );
  }

  return (
    <div className="page-stack class-group-page">
      <section className="review-banner">
        <div>
          <span className="eyebrow">Class manager</span>
          <h2>Reusable classes and course rosters.</h2>
          <p>Use this page for class details and linked sessions. Edit student rosters from the Rosters tab.</p>
        </div>
        <button className="primary-button" type="button" onClick={createBlankClass}>
          <UserPlus size={17} />
          New class
        </button>
      </section>

      <section className="content-grid roster-template-layout align-start">
        <Panel title="Classes" icon={BookOpen}>
          <div className="roster-template-list">
            {groups.map((group) => (
              <button
                key={group.id}
                className={group.id === activeGroup.id ? "roster-template-card selected" : "roster-template-card"}
                type="button"
                onClick={() => setActiveGroupId(group.id)}
              >
                <strong>{group.name}</strong>
                <span>{group.defaultSessionType}</span>
                <small>{group.students.length} students</small>
              </button>
            ))}
          </div>
        </Panel>

        <Panel title="Class details" icon={Settings2}>
          <div className="roster-template-settings">
            <label className="field compact">
              <span>Class name</span>
              <input value={activeGroup.name} onChange={(event) => onUpdate(activeGroup.id, { name: event.target.value })} />
            </label>
            <label className="field compact">
              <span>Default template</span>
              <select
                value={activeGroup.defaultSessionType}
                onChange={(event) => onUpdate(activeGroup.id, { defaultSessionType: event.target.value as SessionType })}
              >
                {templateOptions.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </label>
            <label className="field compact class-description-field">
              <span>Description</span>
              <textarea
                value={activeGroup.description ?? ""}
                onChange={(event) => onUpdate(activeGroup.id, { description: event.target.value })}
                placeholder="Period, subject, room, norms, support notes, or context for this class"
              />
            </label>
            <div className="class-history-card">
              <strong>{activeGroup.students.length}</strong>
              <span>students in roster</span>
            </div>
            <div className="class-history-card">
              <strong>{groupSessions.length}</strong>
              <span>published sessions linked to this class</span>
            </div>
            <div className="roster-template-actions">
              <button className="ghost-button danger" type="button" onClick={() => onDelete(activeGroup.id)}>
                <Trash2 size={17} />
                Delete class
              </button>
              <button className="ghost-button" type="button" onClick={() => onCreateTemplateFromGroup(activeGroup)}>
                <Save size={17} />
                Add roster template
              </button>
              <button className="text-button" type="button" onClick={() => navigate("rosters")}>
                Manage roster
                <ChevronRight size={16} />
              </button>
            </div>
          </div>
          <div className="class-session-list">
            {groupSessions.length ? (
              groupSessions.slice(0, 8).map((session) => (
                <button
                  key={session.id}
                  className="class-session-row"
                  type="button"
                  onClick={() => navigate("report", { session: session.id })}
                >
                  <span>
                    <strong>{session.title}</strong>
                    <small>{formatDate(session.date)} · {session.followUps.length} follow-ups</small>
                  </span>
                  <ChevronRight size={16} />
                </button>
              ))
            ) : (
              <div className="inline-empty compact-empty">
                <span>
                  <BookOpen size={18} />
                </span>
                <div>
                  <strong>No linked sessions yet</strong>
                  <p>Create a session from this saved class to build class history here.</p>
                </div>
              </div>
            )}
          </div>
        </Panel>
      </section>
    </div>
  );
}

export function RosterTemplatesPage({
  templates,
  classGroups,
  ownerEmail,
  onCreate,
  onUpdate,
  onDelete,
  onCreateClassGroup,
  onUpdateClassGroup,
}: {
  templates: RosterTemplate[];
  classGroups: ClassGroup[];
  ownerEmail: string;
  onCreate: (template: RosterTemplate) => void;
  onUpdate: (templateId: string, changes: Partial<RosterTemplate>) => void;
  onDelete: (templateId: string) => void;
  onCreateClassGroup: (template: RosterTemplate) => void;
  onUpdateClassGroup: (groupId: string, changes: Partial<ClassGroup>) => void;
}) {
  const [activeTemplateId, setActiveTemplateId] = useState(templates[0]?.id ?? "");
  const [activeClassGroupId, setActiveClassGroupId] = useState(classGroups[0]?.id ?? "");
  const csvInputRef = useRef<HTMLInputElement | null>(null);
  const [csvMessage, setCsvMessage] = useState("");
  const activeTemplate = templates.find((template) => template.id === activeTemplateId) ?? templates[0];
  const activeClassGroup = classGroups.find((group) => group.id === activeClassGroupId) ?? classGroups[0];
  const activeAttendance =
    activeTemplate?.students.reduce<Record<string, AttendanceStatus>>((acc, student) => {
      acc[student.id] = "present";
      return acc;
    }, {}) ?? {};
  const activeClassAttendance =
    activeClassGroup?.students.reduce<Record<string, AttendanceStatus>>((acc, student) => {
      acc[student.id] = "present";
      return acc;
    }, {}) ?? {};

  useEffect(() => {
    if (templates.length && !templates.some((template) => template.id === activeTemplateId)) {
      setActiveTemplateId(templates[0].id);
    }
    if (!templates.length && activeTemplateId) {
      setActiveTemplateId("");
    }
  }, [activeTemplateId, templates]);

  useEffect(() => {
    if (classGroups.length && !classGroups.some((group) => group.id === activeClassGroupId)) {
      setActiveClassGroupId(classGroups[0].id);
    }
    if (!classGroups.length && activeClassGroupId) {
      setActiveClassGroupId("");
    }
  }, [activeClassGroupId, classGroups]);

  const createTemplate = () => {
    const now = new Date().toISOString();
    const template: RosterTemplate = {
      id: `roster-template-${Date.now().toString(36)}`,
      ownerEmail,
      name: "New roster",
      sessionType: "General classroom",
      students: [],
      createdAt: now,
      updatedAt: now,
    };
    onCreate(template);
    setActiveTemplateId(template.id);
  };

  const importCsvIntoActiveTemplate = async (file?: File) => {
    if (!file || !activeTemplate) return;
    setCsvMessage("");
    try {
      const { students: importedStudents, skipped } = rosterStudentsFromCsv(await file.text());
      if (!importedStudents.length) {
        setCsvMessage("No students with valid names and email addresses were found in that CSV.");
        return;
      }
      const merged = mergeImportedRoster(activeTemplate.students, importedStudents);
      onUpdate(activeTemplate.id, { students: merged.students });
      setCsvMessage(csvImportMessage(file.name, merged.students.length, skipped, merged.removed));
    } catch {
      setCsvMessage(`ClassLoop could not read ${file.name}. Export it as a CSV and try again.`);
    } finally {
      if (csvInputRef.current) csvInputRef.current.value = "";
    }
  };

  if (!templates.length && !classGroups.length) {
    return (
      <div className="page-stack roster-template-page">
        <section className="review-banner">
          <div>
            <span className="eyebrow">Roster manager</span>
            <h2>Save rosters once, reuse them later.</h2>
            <p>Create a saved roster here, or create a class first and manage the class roster from this tab.</p>
          </div>
          <button className="primary-button" type="button" onClick={createTemplate}>
            <UserPlus size={17} />
            Create roster
          </button>
        </section>
        <EmptyState
          icon={Users}
          title="No saved rosters yet"
          detail="Publish your first session or create a roster here to reuse students across future lessons."
          action="Create roster"
          onAction={createTemplate}
        />
      </div>
    );
  }

  return (
    <div className="page-stack roster-template-page">
      <section className="review-banner">
        <div>
          <span className="eyebrow">Roster manager</span>
          <h2>Class and saved rosters.</h2>
          <p>Select a class roster at the top for day-to-day editing. Saved roster templates stay reusable for new sessions.</p>
        </div>
        <button className="primary-button" type="button" onClick={createTemplate}>
          <UserPlus size={17} />
          New saved roster
        </button>
      </section>

      {activeClassGroup && (
        <Panel title="Class roster" icon={BookOpen}>
          <div className="roster-class-selector">
            <label className="field compact">
              <span>Class</span>
              <select value={activeClassGroup.id} onChange={(event) => setActiveClassGroupId(event.target.value)}>
                {classGroups.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name} · {group.students.length} students
                  </option>
                ))}
              </select>
            </label>
            <div className="class-history-card">
              <strong>{activeClassGroup.students.length}</strong>
              <span>students in this class roster</span>
            </div>
            <button className="text-button" type="button" onClick={() => navigate("classes")}>
              Edit class details
              <ChevronRight size={16} />
            </button>
          </div>
          <RosterManager
            key={activeClassGroup.id}
            students={activeClassGroup.students}
            attendance={activeClassAttendance}
            studentAccountEmails={[]}
            sessionTitle={activeClassGroup.name}
            onStudentsChange={(students) => onUpdateClassGroup(activeClassGroup.id, { students })}
            onAttendanceChange={() => undefined}
            showAttendance={false}
            wrapPanel={false}
          />
        </Panel>
      )}

      {!templates.length && (
        <EmptyState
          icon={Users}
          title="No saved roster templates yet"
          detail="Your class roster is editable above. Add a saved roster template only when you want a reusable roster that is not tied to one class."
          action="Create saved roster"
          onAction={createTemplate}
        />
      )}

      {templates.length > 0 && (
      <section className="content-grid roster-template-layout align-start">
        <Panel title="Saved rosters" icon={Users}>
          <div className="roster-template-list">
            {templates.map((template) => (
              <button
                key={template.id}
                className={template.id === activeTemplate.id ? "roster-template-card selected" : "roster-template-card"}
                type="button"
                onClick={() => setActiveTemplateId(template.id)}
              >
                <strong>{template.name}</strong>
                <span>{template.sessionType}</span>
                <small>{template.students.length} students</small>
              </button>
            ))}
          </div>
        </Panel>

        <Panel title="Roster details" icon={Settings2}>
          <div className="roster-template-settings">
            <label className="field compact">
              <span>Roster name</span>
              <input
                value={activeTemplate.name}
                onChange={(event) => onUpdate(activeTemplate.id, { name: event.target.value })}
              />
            </label>
            <label className="field compact">
              <span>Session type</span>
              <select
                value={activeTemplate.sessionType}
                onChange={(event) => onUpdate(activeTemplate.id, { sessionType: event.target.value as SessionType })}
              >
                {templateOptions.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </label>
            <button className="ghost-button danger" type="button" onClick={() => onDelete(activeTemplate.id)}>
              <Trash2 size={17} />
              Delete roster
            </button>
            <div className="roster-template-actions">
              <input
                ref={csvInputRef}
                type="file"
                accept=".csv,text/csv"
                onChange={(event) => importCsvIntoActiveTemplate(event.target.files?.[0])}
                hidden
              />
              <button className="ghost-button" type="button" onClick={() => csvInputRef.current?.click()}>
                <UploadCloud size={17} />
                Import CSV
              </button>
              <button
                className="ghost-button"
                type="button"
                onClick={() =>
                  downloadTextFile(
                    `${slugify(activeTemplate.name, "classloop-roster")}.csv`,
                    rosterToCsv(activeTemplate.students),
                    "text/csv",
                  )
                }
              >
                <ArrowUpRight size={17} />
                Export CSV
              </button>
              <button className="text-button" type="button" onClick={() => onCreateClassGroup(activeTemplate)}>
                Save as class
                <ChevronRight size={16} />
              </button>
            </div>
            {csvMessage && <p className="settings-message" role="status">{csvMessage}</p>}
          </div>
          <RosterManager
            key={activeTemplate.id}
            students={activeTemplate.students}
            attendance={activeAttendance}
            studentAccountEmails={[]}
            sessionTitle={activeTemplate.name}
            onStudentsChange={(students) => onUpdate(activeTemplate.id, { students })}
            onAttendanceChange={() => undefined}
            showAttendance={false}
            wrapPanel={false}
            showCsvActions={false}
          />
        </Panel>
      </section>
      )}
    </div>
  );
}

export function SaveRosterTemplatePrompt({
  session,
  onSave,
  onSkip,
}: {
  session: Session;
  onSave: (name: string) => void;
  onSkip: () => void;
}) {
  const [name, setName] = useState(`${session.type} roster`);
  const dialogRef = useModalFocus(onSkip);

  return (
    <div ref={dialogRef} tabIndex={-1} className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="save-roster-title">
      <form
        className="password-reset-modal roster-template-modal"
        onSubmit={(event) => {
          event.preventDefault();
          onSave(name);
        }}
      >
        <div className="modal-header">
          <div>
            <h2 id="save-roster-title">Save this roster?</h2>
            <p>Reuse these {session.students.length} students the next time you create a {session.type.toLowerCase()} session.</p>
          </div>
        </div>
        <label className="field compact">
          <span>Roster name</span>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Period 4 Geometry"
            autoFocus
          />
        </label>
        <div className="modal-actions">
          <button className="ghost-button" type="button" onClick={onSkip}>
            Not now
          </button>
          <button className="primary-button" type="submit">
            <Save size={17} />
            Save roster
          </button>
        </div>
      </form>
    </div>
  );
}
