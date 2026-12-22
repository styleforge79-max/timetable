import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { AppShell } from "../components/AppShell";
import {
  Button,
  Card,
  PageHeader,
  Select,
  TextField,
} from "../components/ui-kit";
import { useCollection } from "../lib/useCollection";
import { useTenant } from "../lib/tenantContext";
import type { Faculty, FacultyLeaveRequest } from "../lib/types";

export const Route = createFileRoute("/leave")({
  head: () => ({ meta: [{ title: "Leave requests — College Timetable" }] }),
  component: LeaveRequestsPage,
});

const todayISO = () => new Date().toISOString().slice(0, 10);

function LeaveRequestsPage() {
  const workspace = useTenant();
  const faculties = useCollection<Faculty>("faculties");
  const requests = useCollection<FacultyLeaveRequest>("facultyLeaveRequests");
  const localFaculty = workspace.mode === "local";
  const [selectedFacultyId, setSelectedFacultyId] = useState("");
  const [from, setFrom] = useState(todayISO());
  const [to, setTo] = useState(todayISO());
  const [kind, setKind] = useState<FacultyLeaveRequest["kind"]>("Planned");
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const facultyId = localFaculty
    ? selectedFacultyId || faculties.items[0]?.id || ""
    : workspace.tenant?.facultyId || "";
  const faculty = faculties.items.find((item) => item.id === facultyId);
  const canReviewRequests =
    workspace.tenant?.role === "admin" ||
    workspace.tenant?.canManageTimetable === true;
  const pendingCount = requests.items.filter(
    (request) => request.status === "pending",
  ).length;
  const mayRequestLeave =
    localFaculty ||
    (!!facultyId &&
      (workspace.tenant?.role === "faculty" ||
        workspace.tenant?.role === "admin"));
  const ownRequests = useMemo(
    () =>
      requests.items
        .filter((request) => request.facultyId === facultyId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [requests.items, facultyId],
  );

  const submitRequest = async () => {
    if (!faculty || !from || !to || from > to) {
      setMessage("Choose a valid faculty profile and leave date range.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      await requests.add({
        facultyId: faculty.id,
        from,
        to,
        kind,
        reason: reason.trim() || undefined,
        status: "pending",
        createdAt: new Date().toISOString(),
      });
      setReason("");
      setMessage("Leave request submitted for review.");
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

  return (
    <AppShell>
      <div className="mx-auto max-w-4xl p-5 md:p-8">
        <PageHeader
          title="Leave requests"
          subtitle={`${workspace.tenant?.name || "Institution"} · Submit a request and track its review status`}
          actions={
            <Link
              to="/faculty"
              className="rounded-md border bg-white px-3 py-2 text-sm"
            >
              Back to faculty workspace
            </Link>
          }
        />

        {canReviewRequests && (
          <Card className="mb-5 flex flex-wrap items-center justify-between gap-3 p-4">
            <div>
              <h2 className="font-semibold">Leave requests for review</h2>
              <p className="text-sm text-slate-600">
                {pendingCount} pending request(s). Only the principal can
                approve; committee members can reject.
              </p>
            </div>
            <Link
              to="/faculties"
              className="rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white"
            >
              Open leave review
            </Link>
          </Card>
        )}

        <Card className="mb-5 p-5">
          <h2 className="mb-1 font-semibold">Submit a leave request</h2>
          <p className="mb-4 text-sm text-slate-600">
            The principal reviews leave requests. Timetable committee members
            may reject a request, but cannot approve it.
          </p>
          {localFaculty && faculties.items.length > 0 && (
            <div className="mb-3 max-w-sm">
              <Select
                label="Faculty profile (local preview)"
                value={facultyId}
                onChange={(event) => setSelectedFacultyId(event.target.value)}
              >
                {faculties.items.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </Select>
            </div>
          )}
          {!faculty && (
            <p className="mb-3 text-sm text-amber-800">
              {faculties.ready
                ? "Your account is not linked to a faculty profile yet. Ask the college administrator to link it."
                : "Loading your faculty profile…"}
            </p>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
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
              <option value="Planned">Planned</option>
              <option value="Emergency">Emergency</option>
            </Select>
            <TextField
              label="Reason (optional)"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={300}
            />
          </div>
          <Button
            className="mt-4"
            disabled={busy || !mayRequestLeave || !faculty}
            onClick={() => void submitRequest()}
          >
            {busy ? "Submitting…" : "Submit leave request"}
          </Button>
          {message && (
            <p className="mt-3 text-sm text-slate-700" role="status">
              {message}
            </p>
          )}
        </Card>

        <Card className="p-5">
          <h2 className="mb-3 font-semibold">My requests</h2>
          <div className="space-y-2">
            {ownRequests.map((request) => (
              <div
                key={request.id}
                className="flex flex-wrap justify-between gap-2 rounded border p-3 text-sm"
              >
                <div>
                  <b>
                    {request.from}–{request.to}
                  </b>
                  <span className="ml-2 text-slate-600">{request.kind}</span>
                  {request.reason && (
                    <p className="mt-1 text-xs text-slate-500">
                      {request.reason}
                    </p>
                  )}
                </div>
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
            {requests.ready && !ownRequests.length && (
              <p className="py-3 text-sm text-slate-500">
                You have not submitted any leave requests.
              </p>
            )}
          </div>
        </Card>
      </div>
    </AppShell>
  );
}
