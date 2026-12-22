import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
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
import { useSingleDoc } from "../lib/useSingleDoc";
import { useTenant } from "../lib/tenantContext";
import { useTenantMembers } from "../lib/useTenantMembers";
import { defaultAvailability } from "../lib/scheduler";
import {
  DAYS,
  DEFAULT_SETTINGS,
  type Faculty,
  type FacultyInvite,
  type FacultyLeaveRequest,
  type ProxyDayPlan,
  type FacultyProxySchedule,
  type TimetablePublication,
  type Room,
  type Batch,
  type Subject,
  type Settings,
  type ShiftType,
  type FacultyAvailabilityWindow,
  type Day,
} from "../lib/types";
import { facultyColor, FACULTY_PALETTE } from "../lib/facultyColors";
import {
  approvedAbsencesOnDate,
  buildProxyDayPlan,
  isoDatesInRange,
  weekdayForISODate,
} from "../lib/proxyWorkflow";

function ColorPicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1 text-sm">
      <span className="text-slate-600">Timetable colour</span>
      <div className="flex items-center gap-2 flex-wrap">
        {FACULTY_PALETTE.map((c) => (
          <button
            key={c}
            type="button"
            title={c}
            onClick={() => onChange(c)}
            className={`h-6 w-6 rounded-full border-2 ${value.toLowerCase() === c ? "border-slate-900" : "border-white"} shadow-sm`}
            style={{ backgroundColor: c }}
          />
        ))}
        <input
          type="color"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="h-8 w-10 rounded border border-slate-300 bg-white"
          title="Custom colour"
        />
      </div>
    </div>
  );
}

export const Route = createFileRoute("/faculties")({
  head: () => ({ meta: [{ title: "Faculties — College Timetable" }] }),
  component: FacultiesPage,
});

function FacultiesPage() {
  const { items, add, update, remove } = useCollection<Faculty>("faculties");
  const invites = useCollection<FacultyInvite>("facultyInvites");
  const leaveRequests = useCollection<FacultyLeaveRequest>(
    "facultyLeaveRequests",
  );
  const publications = useCollection<TimetablePublication>(
    "timetablePublications",
  );
  const proxyPlans = useCollection<ProxyDayPlan>("proxyDayPlans");
  const proxySchedules = useCollection<FacultyProxySchedule>(
    "facultyProxySchedules",
  );
  const rooms = useCollection<Room>("rooms");
  const batches = useCollection<Batch>("batches");
  const subjects = useCollection<Subject>("subjects");
  const settingsDoc = useSingleDoc<Settings>("settings", DEFAULT_SETTINGS);
  const workspace = useTenant();
  const {
    members,
    ready: membersReady,
    error: membersError,
    setMemberRole,
    setFacultyProfile,
    setProxyCommittee,
  } = useTenantMembers();
  const [committeeError, setCommitteeError] = useState("");
  const [roleError, setRoleError] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteFacultyId, setInviteFacultyId] = useState("");
  const [createdInviteCode, setCreatedInviteCode] = useState("");
  const [createdInviteUrl, setCreatedInviteUrl] = useState("");
  const [inviteShareStatus, setInviteShareStatus] = useState("");
  const [inviteError, setInviteError] = useState("");
  const [leaveError, setLeaveError] = useState("");
  const [preferenceConfigError, setPreferenceConfigError] = useState("");
  const [savingPreferenceConfig, setSavingPreferenceConfig] = useState(false);
  const [name, setName] = useState("");
  const [shift, setShift] = useState<ShiftType>("Morning");
  const [maxCredits, setMaxCredits] = useState<number>(20);
  const [extraAfternoon, setExtraAfternoon] = useState<boolean>(false);
  const [color, setColor] = useState<string>(FACULTY_PALETTE[0]);
  const [editing, setEditing] = useState<Faculty | null>(null);

  const reviewLeaveRequest = async (
    request: FacultyLeaveRequest,
    status: "approved" | "rejected",
  ) => {
    if (
      workspace.mode === "cloud" &&
      status === "approved" &&
      workspace.tenant?.role !== "admin"
    ) {
      setLeaveError("Only the principal can approve leave requests.");
      return;
    }
    if (
      workspace.mode === "cloud" &&
      workspace.tenant?.role !== "admin" &&
      !workspace.tenant?.canManageTimetable
    ) {
      setLeaveError(
        "Only the principal or timetable committee can review leave requests.",
      );
      return;
    }
    setLeaveError("");
    try {
      if (status === "approved") {
        const faculty = items.find((item) => item.id === request.facultyId);
        if (!faculty) throw new Error("Linked faculty record was not found.");
        if (workspace.mode === "cloud" && !publications.items.length)
          throw new Error(
            "Publish the main timetable before approving leave so a proxy plan can be created.",
          );
        const approvedLeave = {
          id: request.id,
          from: request.from,
          to: request.to,
          kind: request.kind,
          reason: request.reason,
          status: "Approved" as const,
        };
        await update(faculty.id, {
          leaves: [
            ...(faculty.leaves || []).filter(
              (leave) => leave.id !== request.id,
            ),
            approvedLeave,
          ],
        });
      }
      const reviewedAt = new Date().toISOString();
      await leaveRequests.update(request.id, { status, reviewedAt });

      if (
        status === "approved" &&
        workspace.mode === "cloud" &&
        workspace.tenant?.role === "admin"
      ) {
        const publication = publications.items[0];
        if (!publication)
          throw new Error(
            "No published timetable is available for proxy planning.",
          );
        const approvedRequests = [
          ...leaveRequests.items.filter(
            (item) => item.id !== request.id && item.status === "approved",
          ),
          { ...request, status: "approved" as const },
        ];
        const settings = settingsDoc.doc;
        const engine = {
          subjects: subjects.items,
          faculties: items,
          rooms: rooms.items,
          batches: batches.items,
          labReservationRules: settings.labReservationRules || [],
        };
        for (const date of isoDatesInRange(request.from, request.to)) {
          const leaveDay = weekdayForISODate(date);
          if (!leaveDay) continue;
          const dayEntries = publication.entries.filter(
            (entry) => entry.day === leaveDay,
          );
          if (!dayEntries.length) continue;
          const absentIds = approvedAbsencesOnDate(approvedRequests, date);
          const planId = `${workspace.tenant.id}_${date}`;
          const plan = buildProxyDayPlan({
            id: planId,
            tenantId: workspace.tenant.id,
            date,
            sourceTimetableId: publication.timetableId,
            sourceTimetableName: publication.timetableName,
            sourceEntries: publication.entries,
            absences: absentIds,
            engine,
            createdAt: proxyPlans.items.find((item) => item.id === planId)
              ?.createdAt,
          });
          if (!plan) continue;
          for (const share of proxySchedules.items.filter(
            (item) => item.planId === planId && item.published,
          ))
            await proxySchedules.update(share.id, { published: false });
          await proxyPlans.add(plan, planId);
        }
      }
    } catch (cause) {
      setLeaveError(
        cause instanceof Error
          ? cause.message
          : "Could not review leave request.",
      );
    }
  };

  return (
    <AppShell>
      <PageHeader
        title="Faculties & Staff Access"
        subtitle="Manage faculty workload, availability, staff invitations, and leave requests."
      />
      {workspace.mode === "cloud" &&
        (workspace.tenant?.role === "admin" ||
          workspace.tenant?.canManageTimetable) && (
          <Card className="mb-6 p-5">
            <h2 className="font-semibold">Faculty assignment preferences</h2>
            <p className="mb-3 mt-1 text-sm text-slate-600">
              When enabled, faculty can request subject, class and credit
              assignments. The principal or timetable committee reviews
              requests; assignments remain controlled by authorized managers.
            </p>
            {preferenceConfigError && (
              <p className="mb-2 text-sm text-rose-700">
                {preferenceConfigError}
              </p>
            )}
            <label className="flex items-center gap-3 text-sm">
              <input
                type="checkbox"
                checked={
                  workspace.tenant.allowFacultyAssignmentRequests === true
                }
                disabled={savingPreferenceConfig}
                onChange={async (event) => {
                  const tenant = workspace.tenant;
                  if (!tenant) return;
                  setSavingPreferenceConfig(true);
                  setPreferenceConfigError("");
                  try {
                    await workspace.updateWorkspace({
                      name: tenant.name,
                      institutionType: tenant.institutionType,
                      academicYear: tenant.academicYear,
                      allowFacultyAssignmentRequests: event.target.checked,
                    });
                  } catch (cause) {
                    setPreferenceConfigError(
                      cause instanceof Error
                        ? cause.message
                        : "Could not update this setting.",
                    );
                  } finally {
                    setSavingPreferenceConfig(false);
                  }
                }}
              />
              Allow faculty to submit assignment preferences
            </label>
          </Card>
        )}
      <Card className="mb-6 p-5 border-indigo-200">
        <h2 className="font-semibold">Invite a faculty member</h2>
        <p className="mb-4 mt-1 text-xs text-slate-500">
          Create an email-bound, one-time invite code. Share it with the faculty
          member through a trusted channel; the invited email must match their
          account.
        </p>
        <form
          className="grid gap-3 md:grid-cols-[1fr_1fr_auto] items-end"
          onSubmit={async (event) => {
            event.preventDefault();
            setInviteError("");
            setCreatedInviteCode("");
            setCreatedInviteUrl("");
            setInviteShareStatus("");
            if (!inviteEmail.trim() || !inviteFacultyId) {
              setInviteError("Choose a faculty profile and enter their email.");
              return;
            }
            const code = crypto.randomUUID();
            try {
              await invites.add(
                {
                  email: inviteEmail.trim().toLowerCase(),
                  facultyId: inviteFacultyId,
                  role: "faculty",
                  status: "pending",
                  createdAt: new Date().toISOString(),
                  institutionName: workspace.tenant?.name,
                  institutionType: workspace.tenant?.institutionType,
                },
                code,
              );
              setCreatedInviteCode(code);
              setCreatedInviteUrl(
                `${window.location.origin}/?invite=${encodeURIComponent(code)}`,
              );
              setInviteEmail("");
              setInviteFacultyId("");
            } catch (cause) {
              setInviteError(
                cause instanceof Error
                  ? cause.message
                  : "Could not create the invite.",
              );
            }
          }}
        >
          <TextField
            label="Faculty email"
            type="email"
            required
            value={inviteEmail}
            onChange={(event) => setInviteEmail(event.target.value)}
            placeholder="teacher@institution.edu"
          />
          <Select
            label="Link to faculty record"
            value={inviteFacultyId}
            onChange={(event) => setInviteFacultyId(event.target.value)}
            required
          >
            <option value="">Choose faculty…</option>
            {items.map((faculty) => (
              <option key={faculty.id} value={faculty.id}>
                {faculty.name}
              </option>
            ))}
          </Select>
          <Button type="submit" disabled={!items.length}>
            Create invite
          </Button>
        </form>
        {createdInviteCode && createdInviteUrl && (
          <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm">
            <div className="font-medium text-emerald-900">
              Faculty invite link ready
            </div>
            <p className="mt-1 text-xs text-emerald-800">
              Send this one-time link. Faculty open it on mobile, use the
              invited email, create their own password and verify the email. The
              invite code is filled in automatically.
            </p>
            <code className="mt-2 block break-all rounded bg-white p-2 text-xs text-slate-700">
              {createdInviteUrl}
            </code>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                variant="secondary"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(createdInviteUrl);
                    setInviteShareStatus("Invite link copied.");
                  } catch {
                    setInviteShareStatus(
                      "Copy the link shown above and send it manually.",
                    );
                  }
                }}
              >
                Copy invite link
              </Button>
              <a
                href={`https://wa.me/?text=${encodeURIComponent(
                  `You are invited to ${workspace.tenant?.name || "the college"} faculty portal. Open this link on your phone: ${createdInviteUrl}`,
                )}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center rounded-md bg-emerald-700 px-3 py-2 text-sm font-medium text-white hover:bg-emerald-800"
              >
                Share on WhatsApp
              </a>
            </div>
            {inviteShareStatus && (
              <p className="mt-2 text-xs text-emerald-900">
                {inviteShareStatus}
              </p>
            )}
          </div>
        )}
        {inviteError && (
          <p className="mt-3 text-sm text-rose-700">{inviteError}</p>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          {invites.items.map((invite) => (
            <span
              key={invite.id}
              className="rounded-full bg-slate-100 px-3 py-1 text-xs"
            >
              {invite.email} · {invite.status}
              {invite.status === "pending" && (
                <button
                  type="button"
                  onClick={() => void invites.remove(invite.id)}
                  className="ml-2 font-semibold text-rose-700"
                  aria-label={`Revoke invite for ${invite.email}`}
                >
                  Revoke
                </button>
              )}
            </span>
          ))}
        </div>
      </Card>
      {workspace.mode === "cloud" &&
        (workspace.tenant?.role === "admin" ||
          workspace.tenant?.canManageTimetable) && (
          <Card className="mb-6 p-5">
            <h2 className="font-semibold">
              Workspace roles & faculty profiles
            </h2>
            <p className="mb-3 mt-1 text-xs text-slate-500">
              Link members to faculty profiles and manage college account roles.
              Committee members can manage roles but cannot promote their own
              account to principal.
            </p>
            {roleError && (
              <p className="mb-2 text-sm text-rose-700">{roleError}</p>
            )}
            <div className="space-y-2">
              {members.map((member) => (
                <label
                  key={member.uid}
                  className="flex flex-wrap items-center gap-3 rounded-md border p-3 text-sm"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">
                      {items.find((item) => item.id === member.facultyId)
                        ?.name ||
                        member.email ||
                        "Workspace member"}
                    </span>
                    <span className="text-xs text-slate-500">
                      {member.email || member.uid}
                    </span>
                  </span>
                  <select
                    aria-label={`Faculty profile for ${member.email || member.uid}`}
                    value={member.facultyId || ""}
                    onChange={(event) => {
                      setRoleError("");
                      void setFacultyProfile(
                        member.uid,
                        event.target.value,
                      ).catch((cause) =>
                        setRoleError(
                          cause instanceof Error
                            ? cause.message
                            : "Could not link the faculty profile.",
                        ),
                      );
                    }}
                    className="rounded border bg-white px-2 py-1"
                  >
                    <option value="">No faculty profile</option>
                    {items.map((faculty) => (
                      <option
                        key={faculty.id}
                        value={faculty.id}
                        disabled={members.some(
                          (other) =>
                            other.uid !== member.uid &&
                            other.facultyId === faculty.id,
                        )}
                      >
                        {faculty.name}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label={`Role for ${member.email || member.uid}`}
                    value={member.role}
                    disabled={member.uid === workspace.user?.uid}
                    onChange={(event) => {
                      setRoleError("");
                      void setMemberRole(
                        member.uid,
                        event.target.value as "admin" | "faculty",
                      ).catch((cause) =>
                        setRoleError(
                          cause instanceof Error
                            ? cause.message
                            : "Could not update the account role.",
                        ),
                      );
                    }}
                    className="rounded border bg-white px-2 py-1"
                  >
                    <option value="admin">College administrator</option>
                    <option value="faculty">Faculty</option>
                  </select>
                  {member.facultyId && (
                    <span className="w-full text-xs text-emerald-700">
                      Linked to faculty profile — can teach
                    </span>
                  )}
                </label>
              ))}
              {membersReady && !members.length && (
                <p className="text-sm text-slate-500">
                  No college members are linked yet. Invite the principal and
                  faculty first.
                </p>
              )}
            </div>
          </Card>
        )}
      {workspace.mode === "cloud" &&
        (workspace.tenant?.role === "admin" ||
          workspace.tenant?.canManageTimetable) && (
          <Card className="mb-6 p-5">
            <h2 className="font-semibold">Timetable committee</h2>
            <p className="mb-3 mt-1 text-xs text-slate-500">
              Assign up to three faculty members to the timetable committee.
              They can manage college data and timetables, but cannot approve or
              reject faculty leave requests.
            </p>
            {membersError && (
              <p className="mb-2 text-sm text-rose-700">{membersError}</p>
            )}
            {committeeError && (
              <p className="mb-2 text-sm text-rose-700">{committeeError}</p>
            )}
            <div className="space-y-2">
              {members
                .filter(
                  (member) => member.role === "faculty" && member.facultyId,
                )
                .map((member) => {
                  const facultyName =
                    items.find((item) => item.id === member.facultyId)?.name ||
                    "Faculty profile";
                  return (
                    <label
                      key={member.uid}
                      className="flex items-center gap-3 rounded-md border p-3 text-sm"
                    >
                      <input
                        type="checkbox"
                        checked={
                          member.canManageTimetable === true ||
                          member.canManageProxy === true
                        }
                        onChange={(event) => {
                          setCommitteeError("");
                          void setProxyCommittee(
                            member.uid,
                            event.target.checked,
                          ).catch((cause) =>
                            setCommitteeError(
                              cause instanceof Error
                                ? cause.message
                                : "Could not update committee access.",
                            ),
                          );
                        }}
                      />
                      <span className="font-medium">{facultyName}</span>
                      <span className="text-slate-500">
                        {member.email || ""}
                      </span>
                      {(member.canManageTimetable || member.canManageProxy) && (
                        <span className="ml-auto rounded-full bg-indigo-50 px-2 py-1 text-xs text-indigo-700">
                          Timetable committee
                        </span>
                      )}
                    </label>
                  );
                })}
              {!membersReady && (
                <p className="text-sm text-slate-500">
                  Loading invited faculty accounts…
                </p>
              )}
              {membersReady &&
                !members.some(
                  (member) => member.role === "faculty" && member.facultyId,
                ) && (
                  <p className="text-sm text-slate-500">
                    Invite faculty first; their accounts will appear here.
                  </p>
                )}
            </div>
          </Card>
        )}
      <Card className="p-5 mb-6">
        <h2 className="font-semibold">Faculty leave requests</h2>
        <p className="mb-3 mt-1 text-xs text-slate-500">
          Only the principal can approve leave; timetable committee members may
          reject requests but cannot approve them. Approved leave creates a
          date-specific proxy plan from the published timetable for committee
          review.
        </p>
        {workspace.mode === "cloud" &&
          publications.ready &&
          !publications.items.length && (
            <p className="mb-3 rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              Publish a timetable from Saved Timetables or Manual Timetable
              before approving leave.
            </p>
          )}
        {leaveError && (
          <p className="mb-3 text-sm text-rose-700">{leaveError}</p>
        )}
        <div className="space-y-2">
          {leaveRequests.items.map((request) => {
            const faculty = items.find((item) => item.id === request.facultyId);
            return (
              <div
                key={request.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3"
              >
                <div className="text-sm">
                  <b>{faculty?.name || "Unknown faculty"}</b>
                  <div className="text-xs text-slate-500">
                    {request.from}–{request.to} · {request.kind}
                    {request.reason ? ` · ${request.reason}` : ""}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs capitalize">{request.status}</span>
                  {request.status === "pending" &&
                    (workspace.tenant?.role === "admin" ||
                      workspace.tenant?.canManageTimetable) && (
                      <>
                        <Button
                          variant="secondary"
                          onClick={() =>
                            void reviewLeaveRequest(request, "rejected")
                          }
                        >
                          Reject
                        </Button>
                        {workspace.tenant?.role === "admin" && (
                          <Button
                            disabled={
                              workspace.mode === "cloud" &&
                              (!publications.ready ||
                                !publications.items.length)
                            }
                            onClick={() =>
                              void reviewLeaveRequest(request, "approved")
                            }
                          >
                            Approve
                          </Button>
                        )}
                      </>
                    )}
                </div>
              </div>
            );
          })}
          {!leaveRequests.items.length && (
            <p className="py-4 text-center text-sm text-slate-400">
              No leave requests yet.
            </p>
          )}
        </div>
      </Card>
      <Card className="p-5 mb-6">
        <form
          className="flex flex-col gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!name.trim()) return;
            await add({
              name: name.trim(),
              color,
              shift,
              maxCredits: Number(maxCredits),
              extraAfternoon: shift === "Morning" ? extraAfternoon : false,
              availability: defaultAvailability(shift),
              unavailableDates: [],
            });
            setName("");
            setShift("Morning");
            setMaxCredits(20);
            setExtraAfternoon(false);
            setColor(FACULTY_PALETTE[0]);
          }}
        >
          <div className="flex gap-3 items-end flex-wrap">
            <TextField
              label="Faculty name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Prof. Sharma"
            />
            <Select
              label="Shift"
              value={shift}
              onChange={(e) => setShift(e.target.value as ShiftType)}
            >
              <option>Morning</option>
              <option>Afternoon</option>
              <option>Visiting</option>
            </Select>
            <TextField
              label="Max Credits"
              type="number"
              value={maxCredits.toString()}
              onChange={(e) => setMaxCredits(Number(e.target.value))}
            />
            <ColorPicker value={color} onChange={setColor} />
            <Button type="submit">Add Faculty</Button>
          </div>

          {shift === "Morning" && (
            <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
              <input
                type="checkbox"
                checked={extraAfternoon}
                onChange={(e) => setExtraAfternoon(e.target.checked)}
                className="h-4 w-4"
              />
              Can take extra lectures in Afternoon?
            </label>
          )}
        </form>
      </Card>

      <div className="space-y-4">
        {items.map((f) => (
          <FacultyCard
            key={f.id}
            faculty={f}
            onEdit={() => setEditing(f)}
            onUpdate={(p) => update(f.id, p)}
            onDelete={() => {
              if (confirm(`Delete faculty "${f.name}"?`)) remove(f.id);
            }}
          />
        ))}
        {!items.length && (
          <div className="text-center text-slate-400 py-10">
            No faculties yet.
          </div>
        )}
      </div>

      {editing && (
        <EditFacultyModal
          key={editing.id}
          faculty={editing}
          onClose={() => setEditing(null)}
          onSave={async (patch) => {
            await update(editing.id, patch);
            setEditing(null);
          }}
        />
      )}
    </AppShell>
  );
}

function FacultyCard({
  faculty,
  onUpdate,
  onDelete,
  onEdit,
}: {
  faculty: Faculty;
  onUpdate: (p: Partial<Faculty>) => void;
  onDelete: () => void;
  onEdit: () => void;
}) {
  const [day, setDay] = useState<Day>("Tue");
  const [start, setStart] = useState("10:00");
  const [end, setEnd] = useState("12:00");

  const addWindow = () => {
    const w: FacultyAvailabilityWindow = { day, start, end };
    onUpdate({ availability: [...faculty.availability, w] });
  };
  const removeWindow = (i: number) => {
    onUpdate({
      availability: faculty.availability.filter((_, idx) => idx !== i),
    });
  };

  return (
    <Card className="p-5">
      <div className="flex justify-between items-start mb-3">
        <div>
          <div className="font-semibold text-lg flex items-center gap-2">
            <span
              className="h-4 w-4 rounded-full border border-slate-300"
              style={{ backgroundColor: facultyColor(faculty) }}
            />
            {faculty.name}
          </div>
          <div className="text-xs text-slate-500 mt-1">
            Shift: <b className="text-slate-700">{faculty.shift}</b>• Morning
            Credits:{" "}
            <b className="text-slate-700">{faculty.maxCredits ?? "—"}</b>•
            Afternoon Credits:{" "}
            <b className="text-slate-700">{faculty.afternoonCredits ?? "0"}</b>
          </div>
        </div>
        <div className="flex gap-1">
          <IconButton title="Edit details" onClick={onEdit}>
            ✎
          </IconButton>
          <IconButton variant="danger" title="Delete" onClick={onDelete}>
            🗑
          </IconButton>
        </div>
      </div>

      <div className="mb-3">
        <div className="text-xs text-slate-500 mb-2">Availability windows</div>
        <div className="flex flex-wrap gap-2">
          {faculty.availability.map((w, i) => (
            <span
              key={i}
              className="px-2 py-1 bg-slate-100 rounded text-xs flex items-center gap-2"
            >
              {w.day} {w.start}–{w.end}
              <button
                onClick={() => removeWindow(i)}
                className="text-red-600 hover:text-red-800"
              >
                ×
              </button>
            </span>
          ))}
          {!faculty.availability.length && (
            <span className="text-xs text-slate-400">None — add below.</span>
          )}
        </div>
      </div>

      <div className="flex gap-2 items-end">
        <Select
          label="Day"
          value={day}
          onChange={(e) => setDay(e.target.value as Day)}
        >
          {DAYS.map((d) => (
            <option key={d}>{d}</option>
          ))}
        </Select>
        <TextField
          label="Start"
          type="time"
          value={start}
          onChange={(e) => setStart(e.target.value)}
        />
        <TextField
          label="End"
          type="time"
          value={end}
          onChange={(e) => setEnd(e.target.value)}
        />
        <Button variant="secondary" onClick={addWindow}>
          Add window
        </Button>
      </div>
    </Card>
  );
}

function EditFacultyModal({
  faculty,
  onClose,
  onSave,
}: {
  faculty: Faculty;
  onClose: () => void;
  onSave: (p: Partial<Faculty>) => Promise<void>;
}) {
  const [name, setName] = useState(faculty.name);
  const [shift, setShift] = useState<ShiftType>(faculty.shift);
  const [maxCredits, setMaxCredits] = useState<number>(
    faculty.maxCredits || 20,
  );

  // 1. આ નવી લાઈન ઉમેરો
  const [afternoonCredits, setAfternoonCredits] = useState<number>(
    faculty.afternoonCredits || 0,
  );

  const [extraAfternoon, setExtraAfternoon] = useState<boolean>(
    faculty.extraAfternoon || false,
  );
  const [color, setColor] = useState<string>(facultyColor(faculty));
  const [resetAvail, setResetAvail] = useState(false);

  return (
    <Modal
      open
      onClose={onClose}
      title={`Edit: ${faculty.name}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => {
              const patch: Partial<Faculty> = {
                name: name.trim() || faculty.name,
                color,
                shift,
                maxCredits: Number(maxCredits),
                // 2. અહીં afternoonCredits ને પ్యాచ్ માં ઉમેરો
                afternoonCredits: Number(afternoonCredits),
                extraAfternoon: shift === "Morning" ? extraAfternoon : false,
              };
              if (resetAvail || shift !== faculty.shift)
                patch.availability = defaultAvailability(shift);
              onSave(patch);
            }}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <TextField
          label="Faculty name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Select
          label="Shift"
          value={shift}
          onChange={(e) => setShift(e.target.value as ShiftType)}
        >
          <option>Morning</option>
          <option>Afternoon</option>
          <option>Visiting</option>
        </Select>
        <ColorPicker value={color} onChange={setColor} />
        <TextField
          label="Morning Max Credits"
          type="number"
          value={maxCredits.toString()}
          onChange={(e) => setMaxCredits(Number(e.target.value))}
        />

        {/* 3. આ ફિલ્ડ ઉમેરો */}
        <TextField
          label="Afternoon Max Credits"
          type="number"
          value={afternoonCredits.toString()}
          onChange={(e) => setAfternoonCredits(Number(e.target.value))}
        />

        {shift === "Morning" && (
          <label className="flex items-center gap-2 text-sm font-medium text-slate-700 border p-2 rounded bg-slate-50">
            <input
              type="checkbox"
              checked={extraAfternoon}
              onChange={(e) => setExtraAfternoon(e.target.checked)}
              className="h-4 w-4"
            />
            Can take extra lectures in Afternoon?
          </label>
        )}
        {/* ... બાકીનું Modal નો કોડ ... */}
      </div>
    </Modal>
  );
}
