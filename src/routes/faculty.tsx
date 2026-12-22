import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { AppShell } from "../components/AppShell";
import {
  PageHeader,
  Card,
  Button,
  Select,
  TextField,
} from "../components/ui-kit";
import { useCollection } from "../lib/useCollection";
import { useTenant } from "../lib/tenantContext";
import {
  DAYS,
  type Faculty,
  type FacultyAvailabilityWindow,
  type FacultyLeaveRequest,
  type FacultyScheduleShare,
  type FacultyProxySchedule,
  type FacultyAssignmentPreference,
  type Subject,
  type Batch,
  type Day,
} from "../lib/types";

export const Route = createFileRoute("/faculty")({
  head: () => ({ meta: [{ title: "Faculty workspace — Class Timetable" }] }),
  component: FacultyWorkspacePage,
});

const today = () => new Date().toISOString().slice(0, 10);
const currentWeekday = (): Day => DAYS[(new Date().getDay() + 6) % 7];

function FacultyWorkspacePage() {
  const workspace = useTenant();
  const facultyCollection = useCollection<Faculty>("faculties");
  const schedulesCollection =
    useCollection<FacultyScheduleShare>("facultySchedules");
  const requestsCollection = useCollection<FacultyLeaveRequest>(
    "facultyLeaveRequests",
  );
  const proxySchedules = useCollection<FacultyProxySchedule>(
    "facultyProxySchedules",
  );
  const subjectsCollection = useCollection<Subject>("subjects");
  const batchesCollection = useCollection<Batch>("batches");
  const assignmentPreferences = useCollection<FacultyAssignmentPreference>(
    "facultyAssignmentPreferences",
  );
  const [preferenceSubjectId, setPreferenceSubjectId] = useState("");
  const [preferenceDivision, setPreferenceDivision] = useState("");
  const [preferenceGroup, setPreferenceGroup] = useState("");
  const [preferenceTheory, setPreferenceTheory] = useState(0);
  const [preferencePractical, setPreferencePractical] = useState(0);
  const [previewFacultyId, setPreviewFacultyId] = useState("");
  const [selectedTimetableDay, setSelectedTimetableDay] =
    useState<Day>(currentWeekday);
  const [showWholeWeek, setShowWholeWeek] = useState(false);
  const [day, setDay] = useState<Day>("Mon");
  const [start, setStart] = useState("08:00");
  const [end, setEnd] = useState("16:00");
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const [kind, setKind] = useState<FacultyLeaveRequest["kind"]>("Planned");
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const isFacultyAccount = workspace.tenant?.role === "faculty";
  const activeFacultyId = isFacultyAccount
    ? workspace.tenant?.facultyId || ""
    : previewFacultyId ||
      workspace.tenant?.facultyId ||
      facultyCollection.items[0]?.id ||
      "";
  const canRequestLeave =
    isFacultyAccount ||
    (!!workspace.tenant?.facultyId &&
      activeFacultyId === workspace.tenant.facultyId);
  const faculty = facultyCollection.items.find(
    (item) => item.id === activeFacultyId,
  );
  const publishedSchedules = schedulesCollection.items.filter(
    (schedule) => schedule.published === true,
  );
  const visibleSchedules = publishedSchedules.length
    ? publishedSchedules
    : schedulesCollection.items;
  const lectures = useMemo(
    () =>
      visibleSchedules
        .filter((schedule) => schedule.facultyId === activeFacultyId)
        .flatMap((schedule) =>
          schedule.lectures.map((lecture) => ({
            ...lecture,
            timetableName: schedule.timetableName,
            academicYear: schedule.academicYear,
          })),
        )
        .sort(
          (a, b) =>
            DAYS.indexOf(a.day) - DAYS.indexOf(b.day) ||
            a.start.localeCompare(b.start),
        ),
    [visibleSchedules, activeFacultyId],
  );
  const visibleTimetableLectures = showWholeWeek
    ? lectures
    : lectures.filter((lecture) => lecture.day === selectedTimetableDay);
  const ownRequests = requestsCollection.items
    .filter((request) => request.facultyId === activeFacultyId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const ownAssignmentPreferences = assignmentPreferences.items
    .filter((item) => item.facultyId === activeFacultyId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const preferenceSubject = subjectsCollection.items.find(
    (item) => item.id === preferenceSubjectId,
  );
  const preferenceBatch = batchesCollection.items.find(
    (item) => item.id === preferenceSubject?.batchId,
  );
  const ownProxySchedules = proxySchedules.items
    .filter(
      (schedule) =>
        schedule.facultyId === activeFacultyId && schedule.published,
    )
    .sort((a, b) => a.date.localeCompare(b.date));

  const submitAssignmentPreference = async () => {
    if (
      !faculty ||
      !preferenceSubject ||
      preferenceTheory < 0 ||
      preferencePractical < 0 ||
      (preferenceTheory === 0 && preferencePractical === 0)
    ) {
      setMessage("Choose a subject/class and request at least one credit.");
      return;
    }
    setBusy(true);
    try {
      await assignmentPreferences.add({
        facultyId: faculty.id,
        subjectId: preferenceSubject.id,
        batchId: preferenceSubject.batchId,
        semester: preferenceSubject.semester || "",
        divisionName: preferenceDivision,
        group: preferenceGroup,
        theory: Math.floor(preferenceTheory),
        practical: Math.floor(preferencePractical),
        status: "pending",
        createdAt: new Date().toISOString(),
      });
      setMessage("Assignment preference sent for principal/committee review.");
      setPreferenceTheory(0);
      setPreferencePractical(0);
    } catch (cause) {
      setMessage(
        cause instanceof Error
          ? cause.message
          : "Could not submit assignment preference.",
      );
    } finally {
      setBusy(false);
    }
  };

  const addAvailability = async () => {
    if (!faculty || start >= end) {
      setMessage("Check the faculty and availability time range.");
      return;
    }
    const window: FacultyAvailabilityWindow = { day, start, end };
    setBusy(true);
    try {
      await facultyCollection.update(faculty.id, {
        availability: [...(faculty.availability || []), window],
      });
      setMessage(`Availability added for ${day}.`);
    } catch (cause) {
      setMessage(
        cause instanceof Error ? cause.message : "Could not save availability.",
      );
    } finally {
      setBusy(false);
    }
  };

  const removeAvailability = async (index: number) => {
    if (!faculty) return;
    setBusy(true);
    try {
      await facultyCollection.update(faculty.id, {
        availability: faculty.availability.filter((_, i) => i !== index),
      });
      setMessage("Availability window removed.");
    } catch (cause) {
      setMessage(
        cause instanceof Error
          ? cause.message
          : "Could not update availability.",
      );
    } finally {
      setBusy(false);
    }
  };

  const submitLeave = async () => {
    if (!faculty || !from || !to || from > to) {
      setMessage("Choose a valid leave date range.");
      return;
    }
    setBusy(true);
    try {
      await requestsCollection.add({
        facultyId: faculty.id,
        from,
        to,
        kind,
        reason: reason.trim() || undefined,
        status: "pending",
        createdAt: new Date().toISOString(),
      });
      setReason("");
      setMessage("Leave request submitted to the institution administrator.");
    } catch (cause) {
      setMessage(
        cause instanceof Error
          ? cause.message
          : "Could not submit leave request.",
      );
    } finally {
      setBusy(false);
    }
  };

  if (workspace.mode === "cloud" && workspace.status !== "ready")
    return (
      <AppShell>
        <div />
      </AppShell>
    );

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-6 md:px-8">
      <div className="mx-auto max-w-5xl">
        <PageHeader
          title="Faculty workspace"
          subtitle={`${workspace.tenant?.name || "Institution"} · Your timetable, availability and leave requests`}
          actions={
            <div className="flex flex-wrap gap-2">
              {workspace.tenant?.canManageProxy && (
                <Link
                  to="/proxy-review"
                  className="rounded-md border bg-white px-3 py-2 text-sm"
                >
                  Review proxy plans
                </Link>
              )}
              {(workspace.tenant?.role === "admin" ||
                workspace.tenant?.canManageTimetable) && (
                <Link
                  to="/"
                  className="rounded-md border bg-white px-3 py-2 text-sm"
                >
                  Back to college dashboard
                </Link>
              )}
              {workspace.mode === "cloud" && (
                <button
                  type="button"
                  onClick={() => void workspace.signOut()}
                  className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white"
                >
                  Sign out · Back to login
                </button>
              )}
            </div>
          }
        />

        {workspace.mode === "local" && (
          <Card className="mb-5 p-4 text-sm text-amber-900 border-amber-200 bg-amber-50">
            Local preview only: choose a faculty below to inspect the portal. In
            cloud mode, faculty accounts are restricted to their own records.
          </Card>
        )}
        {(workspace.tenant?.role === "admin" ||
          workspace.tenant?.canManageTimetable) &&
          workspace.mode === "cloud" && (
            <Card className="mb-5 p-4 text-sm text-indigo-900 border-indigo-200 bg-indigo-50">
              Administrator/committee preview. Faculty accounts see only their
              own schedule, availability and leave requests.
            </Card>
          )}

        {!isFacultyAccount && facultyCollection.items.length > 0 && (
          <div className="mb-5 max-w-sm">
            <Select
              label="Preview faculty"
              value={activeFacultyId}
              onChange={(event) => setPreviewFacultyId(event.target.value)}
            >
              {facultyCollection.items.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </Select>
          </div>
        )}

        {!faculty && (
          <Card className="p-5 text-sm text-slate-600">
            {facultyCollection.ready
              ? "No linked faculty profile was found. Ask the institution administrator to check your invitation."
              : "Loading faculty profile…"}
          </Card>
        )}

        {faculty && (
          <>
            <Card className="mb-5 p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold">{faculty.name}</h2>
                  <p className="text-sm text-slate-500">
                    {faculty.shift} shift · {faculty.maxCredits ?? "—"} weekly
                    credits
                  </p>
                </div>
                <span className="rounded-full bg-indigo-50 px-3 py-1 text-xs font-medium text-indigo-700">
                  {lectures.length} scheduled lecture(s)
                </span>
              </div>
            </Card>

            {(workspace.tenant?.allowFacultyAssignmentRequests ||
              ownAssignmentPreferences.length > 0) && (
              <Card className="mb-5 p-5">
                <h2 className="mb-1 font-semibold">Assignment preferences</h2>
                <p className="mb-3 text-sm text-slate-600">
                  Request subjects, classes and weekly credits. The principal or
                  timetable committee reviews each request; this does not assign
                  workload until an authorized manager applies it.
                </p>
                {isFacultyAccount &&
                  workspace.tenant?.allowFacultyAssignmentRequests && (
                    <div className="grid gap-3 md:grid-cols-2">
                      <Select
                        label="Subject"
                        value={preferenceSubjectId}
                        onChange={(event) => {
                          setPreferenceSubjectId(event.target.value);
                          setPreferenceDivision("");
                          setPreferenceGroup("");
                        }}
                      >
                        <option value="">Choose subject…</option>
                        {subjectsCollection.items.map((subject) => (
                          <option key={subject.id} value={subject.id}>
                            {subject.code ? `${subject.code} · ` : ""}
                            {subject.name}
                          </option>
                        ))}
                      </Select>
                      <Select
                        label="Class / division"
                        value={preferenceDivision}
                        onChange={(event) =>
                          setPreferenceDivision(event.target.value)
                        }
                      >
                        <option value="">All divisions</option>
                        {(preferenceBatch?.divisions || []).map((division) => (
                          <option key={division.name} value={division.name}>
                            {division.name}
                          </option>
                        ))}
                      </Select>
                      <Select
                        label="Group / course"
                        value={preferenceGroup}
                        onChange={(event) =>
                          setPreferenceGroup(event.target.value)
                        }
                      >
                        <option value="">Entire division</option>
                        {(preferenceBatch?.divisions || [])
                          .filter(
                            (division) =>
                              !preferenceDivision ||
                              division.name === preferenceDivision,
                          )
                          .flatMap((division) => division.courses)
                          .filter(
                            (group, index, groups) =>
                              groups.indexOf(group) === index,
                          )
                          .map((group) => (
                            <option key={group} value={group}>
                              {group}
                            </option>
                          ))}
                      </Select>
                      <div className="grid grid-cols-2 gap-3">
                        <TextField
                          label="Theory credits / week"
                          type="number"
                          min={0}
                          max={40}
                          value={preferenceTheory}
                          onChange={(event) =>
                            setPreferenceTheory(Number(event.target.value))
                          }
                        />
                        <TextField
                          label="Practical credits / week"
                          type="number"
                          min={0}
                          max={40}
                          value={preferencePractical}
                          onChange={(event) =>
                            setPreferencePractical(Number(event.target.value))
                          }
                        />
                      </div>
                      <Button
                        disabled={busy || !preferenceSubject}
                        onClick={() => void submitAssignmentPreference()}
                      >
                        Submit preference
                      </Button>
                    </div>
                  )}
                {!workspace.tenant?.allowFacultyAssignmentRequests && (
                  <p className="text-sm text-slate-500">
                    New assignment preference requests are currently disabled by
                    the college.
                  </p>
                )}
                <div className="mt-4 space-y-2">
                  {ownAssignmentPreferences.map((request) => (
                    <div
                      key={request.id}
                      className="rounded border p-3 text-sm"
                    >
                      <b>
                        {subjectsCollection.items.find(
                          (subject) => subject.id === request.subjectId,
                        )?.name || "Subject"}
                      </b>
                      <span>
                        {" "}
                        · {request.divisionName || "All divisions"} ·{" "}
                        {request.group || "Entire division"} · T{request.theory}
                        /P{request.practical}
                      </span>
                      <span className="ml-2 rounded-full bg-slate-100 px-2 py-1 text-xs capitalize">
                        {request.status}
                      </span>
                      {request.reviewNote && (
                        <p className="mt-1 text-xs text-slate-600">
                          {request.reviewNote}
                        </p>
                      )}
                    </div>
                  ))}
                  {!ownAssignmentPreferences.length && (
                    <p className="text-sm text-slate-500">
                      No assignment preferences submitted.
                    </p>
                  )}
                </div>
              </Card>
            )}

            <Card className="mb-5 p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-semibold">My timetable</h2>
                  <p className="text-xs text-slate-500">
                    {showWholeWeek
                      ? "Showing the whole week"
                      : `Showing ${selectedTimetableDay}`}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {!showWholeWeek && (
                    <div className="flex flex-wrap gap-1">
                      {DAYS.map((weekday) => (
                        <button
                          key={weekday}
                          type="button"
                          aria-pressed={selectedTimetableDay === weekday}
                          onClick={() => setSelectedTimetableDay(weekday)}
                          className={`rounded-md px-2.5 py-1.5 text-xs font-medium ${
                            selectedTimetableDay === weekday
                              ? "bg-indigo-600 text-white"
                              : "border bg-white text-slate-600 hover:bg-slate-50"
                          }`}
                        >
                          {weekday}
                        </button>
                      ))}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowWholeWeek((value) => !value)}
                    className="rounded-md border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                  >
                    {showWholeWeek ? "Show one day" : "View whole week"}
                  </button>
                </div>
              </div>
              {!lectures.length ? (
                <p className="text-sm text-slate-500">
                  No timetable has been shared with this faculty yet. Ask the
                  administrator to save the latest timetable.
                </p>
              ) : !visibleTimetableLectures.length ? (
                <p className="text-sm text-slate-500">
                  No classes are scheduled for {selectedTimetableDay}. Choose
                  another day or view the whole week.
                </p>
              ) : (
                <div className="space-y-2">
                  {visibleTimetableLectures.map((lecture) => (
                    <div
                      key={`${lecture.timetableName}-${lecture.id}`}
                      className="grid gap-1 rounded-lg border bg-white p-3 sm:grid-cols-[5rem_8rem_1fr_1fr] sm:items-center"
                    >
                      <b>{lecture.day}</b>
                      <span className="text-sm text-indigo-700">
                        {lecture.start}–{lecture.end}
                      </span>
                      <span className="font-medium">{lecture.subjectName}</span>
                      <span className="text-sm text-slate-600">
                        {lecture.className}
                        {lecture.divisionName
                          ? ` · ${lecture.divisionName}`
                          : ""}
                        {lecture.group ? ` · ${lecture.group}` : ""}
                        {` · ${lecture.roomName}`}
                        {lecture.isLab ? " · Practical" : ""}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            <Card className="mb-5 p-5">
              <h2 className="mb-3 font-semibold">My approved proxy lectures</h2>
              {ownProxySchedules.length ? (
                <div className="space-y-2">
                  {ownProxySchedules.flatMap((schedule) =>
                    schedule.lectures.map((lecture) => (
                      <div
                        key={`${schedule.id}-${lecture.id}`}
                        className="grid gap-1 rounded-lg border bg-indigo-50 p-3 sm:grid-cols-[7rem_8rem_1fr_1fr] sm:items-center"
                      >
                        <b>{schedule.date}</b>
                        <span className="text-sm text-indigo-700">
                          {lecture.start}–{lecture.end}
                        </span>
                        <span className="font-medium">
                          {lecture.subjectName}
                        </span>
                        <span className="text-sm text-slate-600">
                          {lecture.className}
                          {lecture.divisionName
                            ? ` · ${lecture.divisionName}`
                            : ""}
                          {lecture.group ? ` · ${lecture.group}` : ""} ·{" "}
                          {lecture.roomName}
                        </span>
                      </div>
                    )),
                  )}
                </div>
              ) : (
                <p className="text-sm text-slate-500">
                  No approved proxy lectures assigned.
                </p>
              )}
            </Card>

            <div className="grid gap-5 lg:grid-cols-2">
              <Card className="p-5">
                <h2 className="mb-3 font-semibold">My availability</h2>
                <div className="mb-4 flex flex-wrap gap-2">
                  {(faculty.availability || []).map((window, index) => (
                    <span
                      key={`${window.day}-${window.start}-${index}`}
                      className="inline-flex items-center gap-2 rounded bg-slate-100 px-2 py-1 text-xs"
                    >
                      {window.day} {window.start}–{window.end}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void removeAvailability(index)}
                        className="font-bold text-rose-700"
                        aria-label={`Remove ${window.day} availability`}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                  {!faculty.availability?.length && (
                    <span className="text-sm text-slate-500">
                      No availability windows saved.
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Select
                    label="Day"
                    value={day}
                    onChange={(event) => setDay(event.target.value as Day)}
                  >
                    {DAYS.map((value) => (
                      <option key={value}>{value}</option>
                    ))}
                  </Select>
                  <TextField
                    label="Start"
                    type="time"
                    value={start}
                    onChange={(event) => setStart(event.target.value)}
                  />
                  <TextField
                    label="End"
                    type="time"
                    value={end}
                    onChange={(event) => setEnd(event.target.value)}
                  />
                  <Button
                    disabled={busy}
                    onClick={() => void addAvailability()}
                  >
                    Add window
                  </Button>
                </div>
                <p className="mt-3 text-xs text-slate-500">
                  Changes update your faculty availability record. The
                  administrator still controls published timetables.
                </p>
              </Card>

              <Card className="p-5">
                <h2 className="mb-3 font-semibold">Request leave</h2>
                <div className="grid grid-cols-2 gap-2">
                  <TextField
                    label="From"
                    type="date"
                    value={from}
                    onChange={(event) => setFrom(event.target.value)}
                  />
                  <TextField
                    label="To"
                    type="date"
                    value={to}
                    onChange={(event) => setTo(event.target.value)}
                  />
                  <Select
                    label="Request type"
                    value={kind}
                    onChange={(event) =>
                      setKind(event.target.value as FacultyLeaveRequest["kind"])
                    }
                  >
                    <option>Planned</option>
                    <option>Emergency</option>
                  </Select>
                  <TextField
                    label="Reason (optional)"
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                  />
                </div>
                {!canRequestLeave && (
                  <p className="mt-3 text-xs text-slate-500">
                    Link your account to a faculty profile to request leave as
                    faculty.
                  </p>
                )}
                <Button
                  className="mt-3"
                  disabled={busy || !canRequestLeave}
                  onClick={() => void submitLeave()}
                >
                  Submit request
                </Button>
                <div className="mt-4 space-y-2">
                  {ownRequests.map((request) => (
                    <div
                      key={request.id}
                      className="flex flex-wrap justify-between gap-2 rounded border p-2 text-xs"
                    >
                      <span>
                        {request.from}–{request.to} · {request.kind}
                      </span>
                      <b
                        className={
                          request.status === "approved"
                            ? "text-emerald-700"
                            : request.status === "rejected"
                              ? "text-rose-700"
                              : "text-amber-700"
                        }
                      >
                        {request.status}
                      </b>
                    </div>
                  ))}
                </div>
              </Card>
            </div>
          </>
        )}

        {message && (
          <div className="mt-5 rounded-md border bg-white px-3 py-2 text-sm text-slate-700">
            {message}
          </div>
        )}
      </div>
    </main>
  );
}
