import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { AppShell } from "../components/AppShell";
import {
  PageHeader,
  Card,
  Button,
  TextField,
  Select,
  Modal,
  IconButton,
} from "../components/ui-kit";
import { useCollection } from "../lib/useCollection";
import type {
  Batch,
  Faculty,
  Subject,
  SubjectAssignment,
  SubjectPriority,
  SubjectType,
  FacultyAssignmentPreference,
} from "../lib/types";
import { useTenant } from "../lib/tenantContext";

export const Route = createFileRoute("/subjects")({
  head: () => ({
    meta: [
      { title: "Subject Configuration — College Timetable" },
      {
        name: "description",
        content:
          "Configure a subject completely on one screen: code, type, weekly theory and practical lectures, and unlimited faculty-division-group workload rows.",
      },
      { property: "og:title", content: "Subject Configuration" },
      {
        property: "og:description",
        content:
          "Single-screen subject setup with admin-entered workload as the source of truth.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: SubjectsPage,
});

interface SubjectForm {
  code: string;
  name: string;
  subjectType: SubjectType;
  priority: SubjectPriority;
  theoryCredits: number;
  practicalCredits: number;
  batchId: string;
  semester: string;
  parallelWithId: string;
  assignments: SubjectAssignment[];
}

const EMPTY_ROW: SubjectAssignment = {
  facultyId: "",
  divisionName: "",
  group: "",
  theory: 0,
  practical: 0,
};
const EMPTY: SubjectForm = {
  code: "",
  name: "",
  subjectType: "Both",
  priority: 0,
  theoryCredits: 0,
  practicalCredits: 0,
  batchId: "",
  semester: "",
  parallelWithId: "",
  assignments: [{ ...EMPTY_ROW }],
};

const sum = (rows: SubjectAssignment[], k: "theory" | "practical") =>
  rows.reduce((a, r) => a + (Math.floor(Number(r[k])) || 0), 0);

function toSubject(form: SubjectForm): Omit<Subject, "id"> {
  const rows = form.assignments
    .filter((r) => r.facultyId && (r.theory > 0 || r.practical > 0))
    .map((r) => ({
      facultyId: r.facultyId,
      divisionName: r.divisionName || "",
      group: r.group || "",
      theory: Math.max(0, Math.floor(Number(r.theory) || 0)),
      practical: Math.max(0, Math.floor(Number(r.practical) || 0)),
    }));
  const normalizedPriority: SubjectPriority =
    form.priority === -1 ? -1 : (Number(form.priority || 0) as SubjectPriority);
  return {
    code: form.code.trim(),
    name: form.name.trim(),
    subjectType: form.subjectType,
    priority: normalizedPriority,
    theoryCredits: Math.max(0, Math.floor(Number(form.theoryCredits) || 0)),
    practicalCredits: Math.max(
      0,
      Math.floor(Number(form.practicalCredits) || 0),
    ),
    batchId: form.batchId,
    semester: form.semester.trim(),
    divisionName: "",
    subGroup: "",
    assignments: rows,
    facultyIds: Array.from(new Set(rows.map((r) => r.facultyId))),
    parallelWithId: form.parallelWithId || "",
  };
}

function validate(form: SubjectForm): string | null {
  if (!form.name.trim()) return "Subject name is required.";
  if (!form.batchId) return "Select a batch.";

  const rows = form.assignments.filter(
    (r) => r.facultyId && (r.theory > 0 || r.practical > 0),
  );

  if (!rows.length) {
    return "Add at least one faculty assignment row with lectures.";
  }

  const theoryCredits = Math.floor(Number(form.theoryCredits) || 0);
  const practicalCredits = Math.floor(Number(form.practicalCredits) || 0);

  if (form.subjectType === "Theory" && practicalCredits > 0) {
    return "Subject type is Theory — practical lectures must be 0.";
  }

  if (form.subjectType === "Practical" && theoryCredits > 0) {
    return "Subject type is Practical — theory lectures must be 0.";
  }

  // Group rows by Division + Academic Group
  const grouped = new Map<
    string,
    {
      division: string;
      group: string;
      theory: number;
      practical: number;
    }
  >();

  for (const row of rows) {
    const division = row.divisionName || "__ALL__";
    const group = row.group || "__ENTIRE__";

    const key = `${division}::${group}`;

    if (!grouped.has(key)) {
      grouped.set(key, {
        division,
        group,
        theory: 0,
        practical: 0,
      });
    }

    const g = grouped.get(key)!;
    g.theory += Math.max(0, Number(row.theory) || 0);
    g.practical += Math.max(0, Number(row.practical) || 0);
  }

  for (const g of grouped.values()) {
    if (g.theory !== theoryCredits) {
      return `${g.division === "__ALL__" ? "All divisions" : g.division} (${g.group === "__ENTIRE__" ? "Entire Division" : g.group}) has ${g.theory} theory lectures but should have ${theoryCredits}.`;
    }

    if (g.practical !== practicalCredits) {
      return `${g.division === "__ALL__" ? "All divisions" : g.division} (${g.group === "__ENTIRE__" ? "Entire Division" : g.group}) has ${g.practical} practical lectures but should have ${practicalCredits}.`;
    }
  }

  return null;
}

function SubjectsPage() {
  const subjects = useCollection<Subject>("subjects");
  const batches = useCollection<Batch>("batches");
  const faculties = useCollection<Faculty>("faculties");
  const preferences = useCollection<FacultyAssignmentPreference>(
    "facultyAssignmentPreferences",
  );
  const workspace = useTenant();
  const [form, setForm] = useState<SubjectForm>(EMPTY);
  const [editing, setEditing] = useState<Subject | null>(null);
  const [preferenceReviewError, setPreferenceReviewError] = useState("");

  const reviewPreference = async (
    preference: FacultyAssignmentPreference,
    status: "approved" | "rejected",
  ) => {
    setPreferenceReviewError("");
    try {
      await preferences.update(preference.id, {
        status,
        reviewedAt: new Date().toISOString(),
        reviewedBy: workspace.user?.uid || "",
      });
    } catch (cause) {
      setPreferenceReviewError(
        cause instanceof Error
          ? cause.message
          : "Could not review the request.",
      );
    }
  };

  const handleAdd = async () => {
    const err = validate(form);
    if (err) return alert(err);
    try {
      await subjects.add(toSubject(form));
      setForm({ ...EMPTY, assignments: [{ ...EMPTY_ROW }] });
    } catch (e) {
      console.error(e);
      alert("Could not save the subject — check the console for details.");
    }
  };

  return (
    <AppShell>
      <PageHeader
        title="Subject Configuration"
        subtitle="Everything for a subject on one screen — code, type, weekly load and unlimited faculty × division × group assignment rows."
      />

      <Card className="p-5 mb-6 border-t-4 border-t-indigo-600">
        <SubjectFormFields
          form={form}
          setForm={setForm}
          batches={batches.items}
          faculties={faculties.items}
          otherSubjects={subjects.items}
        />
        <div className="flex justify-end mt-5 pt-4 border-t">
          <Button onClick={handleAdd}>Save Subject</Button>
        </div>
      </Card>

      {(workspace.tenant?.allowFacultyAssignmentRequests ||
        preferences.items.some((item) => item.status === "pending")) && (
        <Card className="mb-6 p-5">
          <h2 className="mb-2 font-semibold">
            Faculty assignment preference review
          </h2>
          <p className="mb-3 text-sm text-slate-600">
            Approving records the faculty preference as accepted. Authorized
            managers still apply or adjust actual workload in Subject
            Configuration.
          </p>
          {preferenceReviewError && (
            <p className="mb-2 text-sm text-rose-700">
              {preferenceReviewError}
            </p>
          )}
          <div className="space-y-2">
            {preferences.items
              .filter((item) => item.status === "pending")
              .map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center gap-3 rounded border p-3 text-sm"
                >
                  <div className="min-w-0 flex-1">
                    <b>
                      {faculties.items.find(
                        (faculty) => faculty.id === item.facultyId,
                      )?.name || "Faculty"}
                    </b>
                    <span> requests </span>
                    <b>
                      {subjects.items.find(
                        (subject) => subject.id === item.subjectId,
                      )?.name || "Subject"}
                    </b>
                    <span>
                      {" "}
                      ·{" "}
                      {batches.items.find((batch) => batch.id === item.batchId)
                        ?.name || "Class"}
                      {item.semester ? ` / ${item.semester}` : ""} ·{" "}
                      {item.divisionName || "All divisions"} ·{" "}
                      {item.group || "Entire division"} · T{item.theory}/P
                      {item.practical}
                    </span>
                  </div>
                  <Button
                    variant="secondary"
                    onClick={() => void reviewPreference(item, "rejected")}
                  >
                    Reject
                  </Button>
                  <Button
                    onClick={() => void reviewPreference(item, "approved")}
                  >
                    Approve
                  </Button>
                </div>
              ))}
            {!preferences.items.some((item) => item.status === "pending") && (
              <p className="text-sm text-slate-500">
                No pending assignment preferences.
              </p>
            )}
          </div>
        </Card>
      )}

      <Card>
        <table className="w-full text-sm">
          <thead className="bg-slate-100 text-slate-700 border-b-2 border-slate-200">
            <tr>
              <th className="text-left p-3">Code</th>
              <th className="text-left p-3">Subject</th>
              <th className="p-3">Type</th>
              <th className="p-3">T / week</th>
              <th className="p-3">P / week</th>
              <th className="text-left p-3">Assignments</th>
              <th className="p-3 w-28">Actions</th>
            </tr>
          </thead>
          <tbody>
            {subjects.items.map((s) => {
              const b = batches.items.find((x) => x.id === s.batchId);
              const rows = s.assignments || [];
              return (
                <tr key={s.id} className="border-t hover:bg-slate-50 align-top">
                  <td className="p-3 font-mono text-xs text-slate-500">
                    {s.code || "—"}
                  </td>
                  <td className="p-3 font-bold text-slate-800">
                    {s.name}
                    <div className="text-xs font-normal text-slate-500">
                      {b?.name}
                      {s.priority === -1
                        ? " · Off"
                        : s.priority
                          ? ` · P${s.priority}`
                          : ""}
                    </div>
                  </td>
                  <td className="p-3 text-center text-xs">
                    {s.subjectType || "Both"}
                  </td>
                  <td className="p-3 text-center text-blue-700 font-bold">
                    {s.theoryCredits}
                  </td>
                  <td className="p-3 text-center text-emerald-700 font-bold">
                    {s.practicalCredits}
                  </td>
                  <td className="p-3 text-xs space-y-1">
                    {rows.map((r, i) => (
                      <div key={i} className="flex gap-2 items-center">
                        <span className="font-semibold">
                          {faculties.items.find((f) => f.id === r.facultyId)
                            ?.name || "?"}
                        </span>
                        <span className="text-slate-500">
                          {r.divisionName || "All divisions"} ·{" "}
                          {r.group || "Entire Division"}
                        </span>
                        <span className="px-1.5 rounded bg-slate-100">
                          T{r.theory} / P{r.practical}
                        </span>
                      </div>
                    ))}
                    {!rows.length && (
                      <span className="text-slate-400">
                        Legacy subject — open Edit to add assignment rows.
                      </span>
                    )}
                  </td>
                  <td className="p-3 text-right">
                    <div className="inline-flex gap-1">
                      <IconButton title="Edit" onClick={() => setEditing(s)}>
                        ✎
                      </IconButton>
                      <IconButton
                        variant="danger"
                        title="Delete"
                        onClick={() => {
                          if (confirm(`Delete subject "${s.name}"?`))
                            subjects.remove(s.id);
                        }}
                      >
                        🗑
                      </IconButton>
                    </div>
                  </td>
                </tr>
              );
            })}
            {!subjects.items.length && (
              <tr>
                <td colSpan={7} className="p-8 text-center text-slate-400">
                  No subjects yet — configure your first subject above.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>

      {editing && (
        <EditSubjectModal
          key={editing.id}
          subject={editing}
          batches={batches.items}
          faculties={faculties.items}
          otherSubjects={subjects.items.filter((x) => x.id !== editing.id)}
          onClose={() => setEditing(null)}
          onSave={async (patch) => {
            await subjects.update(editing.id, patch);
            setEditing(null);
          }}
        />
      )}
    </AppShell>
  );
}

function SubjectFormFields({
  form,
  setForm,
  batches,
  faculties,
  otherSubjects,
}: {
  form: SubjectForm;
  setForm: (f: SubjectForm) => void;
  batches: Batch[];
  faculties: Faculty[];
  otherSubjects: Subject[];
}) {
  const batch = batches.find((b) => b.id === form.batchId);
  const divisions = batch?.divisions || [];
  const groupsFor = (divisionName: string) => {
    const d = divisions.find((x) => x.name === divisionName);
    return d
      ? d.courses
      : Array.from(new Set(divisions.flatMap((x) => x.courses)));
  };

  const setRow = (i: number, patch: Partial<SubjectAssignment>) =>
    setForm({
      ...form,
      assignments: form.assignments.map((r, idx) =>
        idx === i ? { ...r, ...patch } : r,
      ),
    });

  const totals = useMemo(
    () => ({
      t: sum(form.assignments, "theory"),
      p: sum(form.assignments, "practical"),
    }),
    [form.assignments],
  );
  const tOk = totals.t === Math.floor(Number(form.theoryCredits) || 0);
  const pOk = totals.p === Math.floor(Number(form.practicalCredits) || 0);
  const theoryDisabled = form.subjectType === "Practical";
  const practicalDisabled = form.subjectType === "Theory";

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <TextField
          label="Subject Code"
          value={form.code}
          onChange={(e) => setForm({ ...form, code: e.target.value })}
          placeholder="e.g. CS-301"
          maxLength={20}
        />
        <TextField
          label="Subject Name"
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
          placeholder="e.g. Advanced Java"
          maxLength={100}
        />
        <Select
          label="Subject Type"
          value={form.subjectType}
          onChange={(e) => {
            const st = e.target.value as SubjectType;
            setForm({
              ...form,
              subjectType: st,
              theoryCredits: st === "Practical" ? 0 : form.theoryCredits,
              practicalCredits: st === "Theory" ? 0 : form.practicalCredits,
            });
          }}
        >
          <option value="Theory">Theory</option>
          <option value="Practical">Practical</option>
          <option value="Both">Both</option>
        </Select>
        <Select
          label="Batch (Year)"
          value={form.batchId}
          onChange={(e) =>
            setForm({
              ...form,
              batchId: e.target.value,
              assignments: form.assignments.map((r) => ({
                ...r,
                divisionName: "",
                group: "",
              })),
            })
          }
        >
          <option value="">Select Batch…</option>
          {batches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </Select>
        <TextField
          label="Semester"
          value={form.semester}
          onChange={(e) => setForm({ ...form, semester: e.target.value })}
          placeholder="e.g. Semester 3"
          maxLength={40}
        />

        <TextField
          label="Theory Lectures / week"
          type="number"
          min={0}
          max={40}
          disabled={theoryDisabled}
          value={form.theoryCredits}
          onChange={(e) =>
            setForm({ ...form, theoryCredits: Number(e.target.value) })
          }
        />
        <TextField
          label="Practical Lectures / week"
          type="number"
          min={0}
          max={40}
          disabled={practicalDisabled}
          value={form.practicalCredits}
          onChange={(e) =>
            setForm({ ...form, practicalCredits: Number(e.target.value) })
          }
        />
        <Select
          label="Priority (Slot Preference)"
          value={String(form.priority)}
          onChange={(e) =>
            setForm({
              ...form,
              priority: Number(e.target.value) as SubjectPriority,
            })
          }
        >
          <option value="-1">Off (No early/late preference)</option>
          <option value="0">Auto (by credits: 6→High, 4→Med, 2→Low)</option>
          <option value="1">1 — High (Early slots)</option>
          <option value="2">2 — Medium</option>
          <option value="3">3 — Low (Last slots)</option>
        </Select>
        <Select
          label="Parallel / Elective Subject"
          value={form.parallelWithId}
          onChange={(e) => setForm({ ...form, parallelWithId: e.target.value })}
        >
          <option value="">None</option>
          {otherSubjects.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
      </div>

      <div>
        <div className="flex items-center justify-between mb-2">
          <span className="font-semibold text-slate-700 text-sm">
            Faculty Assignments{" "}
            <span className="font-normal text-slate-500">
              (admin-entered workload is the source of truth — lectures are
              allocated sequentially, row by row)
            </span>
          </span>
          <Button
            variant="secondary"
            onClick={() =>
              setForm({
                ...form,
                assignments: [...form.assignments, { ...EMPTY_ROW }],
              })
            }
          >
            + Add Row
          </Button>
        </div>
        <div className="space-y-2">
          {form.assignments.map((row, i) => (
            <div
              key={i}
              className="grid grid-cols-2 md:grid-cols-6 gap-2 items-end bg-slate-50 p-3 rounded-md"
            >
              <Select
                label="Faculty"
                value={row.facultyId}
                onChange={(e) => setRow(i, { facultyId: e.target.value })}
              >
                <option value="">Select…</option>
                {faculties.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name} ({f.shift})
                  </option>
                ))}
              </Select>
              <Select
                label="Division / Class"
                value={row.divisionName}
                onChange={(e) =>
                  setRow(i, { divisionName: e.target.value, group: "" })
                }
              >
                <option value="">All divisions</option>
                {divisions.map((d) => (
                  <option key={d.name} value={d.name}>
                    {d.name}
                  </option>
                ))}
              </Select>
              <div>
                <Select
                  label="Scope (group)"
                  value={row.group}
                  onChange={(e) => setRow(i, { group: e.target.value })}
                >
                  <option value="">
                    Entire Division — all groups together
                  </option>
                  {groupsFor(row.divisionName).map((g) => (
                    <option key={g} value={g}>
                      Only {g}
                    </option>
                  ))}
                </Select>
                <div className="mt-1 text-[11px] text-slate-500">
                  {row.group
                    ? `Applies to ${row.group} only.`
                    : `One common lecture for: ${groupsFor(row.divisionName).join(" + ") || "the whole class"}. Counted once.`}
                </div>
              </div>
              <TextField
                label="Theory / week"
                type="number"
                min={0}
                max={40}
                disabled={theoryDisabled}
                value={row.theory}
                onChange={(e) => setRow(i, { theory: Number(e.target.value) })}
              />
              <TextField
                label="Practical / week"
                type="number"
                min={0}
                max={40}
                disabled={practicalDisabled}
                value={row.practical}
                onChange={(e) =>
                  setRow(i, { practical: Number(e.target.value) })
                }
              />
              <div className="flex justify-end">
                <IconButton
                  variant="danger"
                  title="Remove row"
                  onClick={() =>
                    setForm({
                      ...form,
                      assignments: form.assignments.filter(
                        (_, idx) => idx !== i,
                      ),
                    })
                  }
                >
                  🗑
                </IconButton>
              </div>
            </div>
          ))}
          {!form.assignments.length && (
            <div className="text-xs text-slate-400 p-3">
              No assignment rows — add at least one.
            </div>
          )}
        </div>
        <div className="flex gap-3 mt-3 text-xs">
          <span
            className={`px-2 py-1 rounded ${tOk ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}`}
          >
            Theory rows: {totals.t} /{" "}
            {Math.floor(Number(form.theoryCredits) || 0)}
          </span>
          <span
            className={`px-2 py-1 rounded ${pOk ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}`}
          >
            Practical rows: {totals.p} /{" "}
            {Math.floor(Number(form.practicalCredits) || 0)}
          </span>
          <span className="px-2 py-1 rounded bg-slate-100 text-slate-700">
            Total weekly slots: {totals.t + totals.p}
          </span>
        </div>
      </div>
    </div>
  );
}

function EditSubjectModal({
  subject,
  batches,
  faculties,
  otherSubjects,
  onClose,
  onSave,
}: {
  subject: Subject;
  batches: Batch[];
  faculties: Faculty[];
  otherSubjects: Subject[];
  onClose: () => void;
  onSave: (p: Partial<Subject>) => Promise<void>;
}) {
  const [form, setForm] = useState<SubjectForm>({
    code: subject.code || "",
    name: subject.name,
    subjectType:
      subject.subjectType ||
      (subject.practicalCredits > 0 && subject.theoryCredits > 0
        ? "Both"
        : subject.practicalCredits > 0
          ? "Practical"
          : "Theory"),
    priority: subject.priority ?? 0,
    theoryCredits: subject.theoryCredits,
    practicalCredits: subject.practicalCredits,
    batchId: subject.batchId,
    semester: subject.semester || "",
    parallelWithId: subject.parallelWithId || "",
    assignments: subject.assignments?.length
      ? subject.assignments.map((a) => ({ ...a }))
      : (subject.facultyIds || []).map((fid, i) => ({
          facultyId: fid,
          divisionName: subject.divisionName || "",
          group: subject.subGroup || "",
          theory: i === 0 ? subject.theoryCredits : 0,
          practical: i === 0 ? subject.practicalCredits : 0,
        })),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title={`Edit Subject: ${subject.name}`}
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => {
              const err = validate(form);
              if (err) return alert(err);
              onSave(toSubject(form));
            }}
          >
            Save Changes
          </Button>
        </>
      }
    >
      <SubjectFormFields
        form={form}
        setForm={setForm}
        batches={batches}
        faculties={faculties}
        otherSubjects={otherSubjects}
      />
    </Modal>
  );
}
