import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { AppShell } from "../components/AppShell";
import { Button, Card, PageHeader } from "../components/ui-kit";
import { useCollection } from "../lib/useCollection";
import { useTenant } from "../lib/tenantContext";
import type {
  Batch,
  Faculty,
  FacultyProxySchedule,
  ProxyDayPlan,
  Room,
  Subject,
} from "../lib/types";

export const Route = createFileRoute("/proxy-review")({
  head: () => ({ meta: [{ title: "Proxy review — College Timetable" }] }),
  component: ProxyReviewPage,
});

function ProxyReviewPage() {
  const workspace = useTenant();
  const plans = useCollection<ProxyDayPlan>("proxyDayPlans");
  const schedules = useCollection<FacultyProxySchedule>(
    "facultyProxySchedules",
  );
  const faculties = useCollection<Faculty>("faculties");
  const subjects = useCollection<Subject>("subjects");
  const batches = useCollection<Batch>("batches");
  const rooms = useCollection<Room>("rooms");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");

  const publishPlan = async (plan: ProxyDayPlan) => {
    if (
      workspace.mode !== "cloud" ||
      !workspace.tenant ||
      (workspace.tenant.role !== "admin" && !workspace.tenant.canManageProxy)
    ) {
      setMessage(
        "Only an administrator or timetable committee member can publish a proxy plan.",
      );
      return;
    }
    setBusy(plan.id);
    setMessage("");
    try {
      const byFaculty = new Map<string, FacultyProxySchedule["lectures"]>();
      for (const change of plan.changes) {
        if (
          change.status !== "Substituted" ||
          !change.substituteFacultyId ||
          change.substituteFacultyId === "__UNSUPERVISED__"
        )
          continue;
        const entry = plan.entries.find((item) => item.id === change.entryId);
        if (!entry) continue;
        const lecture: FacultyProxySchedule["lectures"][number] = {
          id: entry.id,
          day: entry.day,
          start: entry.start,
          end: entry.end,
          subjectName:
            subjects.items.find((item) => item.id === entry.subjectId)?.name ||
            "Scheduled class",
          className:
            batches.items.find((item) => item.id === entry.batchId)?.name ||
            "Class",
          roomName:
            rooms.items.find((item) => item.id === entry.roomId)?.name ||
            "Room not assigned",
          divisionName: entry.divisionName,
          group: entry.subGroup,
          isLab: entry.isLab,
        };
        const current = byFaculty.get(change.substituteFacultyId) || [];
        byFaculty.set(change.substituteFacultyId, [...current, lecture]);
      }

      const { doc, writeBatch } = await import("firebase/firestore");
      const { db } = await import("../lib/firebase");
      const firestore = db();
      const batch = writeBatch(firestore);
      const updatedAt = new Date().toISOString();
      for (const old of schedules.items.filter(
        (item) => item.planId === plan.id && item.published,
      )) {
        batch.set(doc(firestore, "facultyProxySchedules", old.id), {
          tenantId: plan.tenantId,
          planId: old.planId,
          date: old.date,
          day: old.day,
          facultyId: old.facultyId,
          lectures: old.lectures,
          published: false,
          updatedAt,
        });
      }
      for (const [facultyId, lectures] of byFaculty) {
        const id = `${plan.id}__${facultyId}`;
        batch.set(doc(firestore, "facultyProxySchedules", id), {
          tenantId: plan.tenantId,
          planId: plan.id,
          date: plan.date,
          day: plan.day,
          facultyId,
          lectures,
          published: true,
          updatedAt,
        });
      }
      batch.update(doc(firestore, "proxyDayPlans", plan.id), {
        status: "published",
        reviewedAt: updatedAt,
        reviewedBy: workspace.user?.uid || "",
        updatedAt,
      });
      await batch.commit();
      setMessage(
        `Proxy timetable for ${plan.date} is published to the assigned faculty.`,
      );
    } catch (cause) {
      setMessage(
        cause instanceof Error
          ? cause.message
          : "Could not publish the proxy timetable.",
      );
    } finally {
      setBusy("");
    }
  };

  const pendingPlans = plans.items
    .filter((plan) => plan.status === "pendingReview")
    .sort((a, b) => a.date.localeCompare(b.date));
  const publishedPlans = plans.items
    .filter((plan) => plan.status === "published")
    .sort((a, b) => b.date.localeCompare(a.date));
  const facultyName = (id?: string) =>
    faculties.items.find((item) => item.id === id)?.name || "Unknown faculty";

  if (
    workspace.mode === "cloud" &&
    workspace.tenant?.role !== "admin" &&
    !workspace.tenant?.canManageProxy
  )
    return (
      <AppShell>
        <Card className="m-6 p-5">
          You do not have timetable committee access.
        </Card>
      </AppShell>
    );

  return (
    <AppShell>
      <div className="mx-auto max-w-6xl p-5 md:p-8">
        <PageHeader
          title="Proxy timetable review"
          subtitle="Review automatically prepared plans based on the currently published timetable. Publishing shares dated proxy lectures with the assigned faculty only."
        />
        {message && <Card className="mb-4 p-3 text-sm">{message}</Card>}
        {workspace.mode !== "cloud" && (
          <Card className="mb-4 border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            Proxy review requires a signed-in Firebase workspace. Local preview
            cannot publish assignments.
          </Card>
        )}
        <Card className="mb-6 p-5">
          <h2 className="mb-3 font-semibold">Waiting for committee review</h2>
          <div className="space-y-4">
            {pendingPlans.map((plan) => {
              const changed = plan.changes.filter(
                (change) =>
                  change.status === "Substituted" ||
                  change.status === "Unresolved" ||
                  change.status === "Merged",
              );
              const unresolved = changed.filter(
                (change) => change.status === "Unresolved",
              ).length;
              return (
                <section key={plan.id} className="rounded-lg border p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h3 className="font-semibold">
                        {plan.date} · {plan.day}
                      </h3>
                      <p className="text-sm text-slate-500">
                        Based on {plan.sourceTimetableName}; absent:{" "}
                        {plan.absentFacultyIds.map(facultyName).join(", ") ||
                          "—"}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        {changed.length} changed lecture(s) · {unresolved}{" "}
                        unresolved
                      </p>
                    </div>
                    <Button
                      disabled={!!busy || workspace.mode !== "cloud"}
                      onClick={() => void publishPlan(plan)}
                    >
                      {busy === plan.id
                        ? "Publishing…"
                        : "Review complete — publish"}
                    </Button>
                  </div>
                  {changed.length > 0 ? (
                    <div className="mt-3 space-y-2">
                      {changed.map((change) => {
                        const entry = plan.entries.find(
                          (item) => item.id === change.entryId,
                        );
                        const original = facultyName(change.originalFacultyId);
                        const substitute = facultyName(
                          change.substituteFacultyId,
                        );
                        const subject =
                          subjects.items.find(
                            (item) => item.id === entry?.subjectId,
                          )?.name || "Class";
                        const batch =
                          batches.items.find(
                            (item) => item.id === entry?.batchId,
                          )?.name || "";
                        const room =
                          rooms.items.find((item) => item.id === entry?.roomId)
                            ?.name || "";
                        return (
                          <div
                            key={change.entryId}
                            className="grid gap-1 rounded-md bg-slate-50 p-3 text-sm md:grid-cols-[1.2fr_1fr_1fr]"
                          >
                            <span>
                              <b>
                                {entry?.start}–{entry?.end}
                              </b>{" "}
                              · {subject} · {batch}
                              {entry?.divisionName
                                ? ` / ${entry.divisionName}`
                                : ""}{" "}
                              · {room}
                            </span>
                            <span>
                              {original} →{" "}
                              {change.status === "Unresolved"
                                ? "No substitute yet"
                                : substitute}
                            </span>
                            <span
                              className={
                                change.status === "Unresolved"
                                  ? "text-rose-700"
                                  : "text-emerald-700"
                              }
                            >
                              {change.status === "Unresolved"
                                ? (change.reasons || []).join("; ")
                                : change.note || "Ready for review"}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="mt-3 text-sm text-slate-500">
                      No affected lectures were found for this date.
                    </p>
                  )}
                </section>
              );
            })}
            {!plans.ready && (
              <p className="text-sm text-slate-500">Loading proxy plans…</p>
            )}
            {plans.ready && !pendingPlans.length && (
              <p className="py-3 text-sm text-slate-500">
                No proxy plans are waiting for review.
              </p>
            )}
          </div>
        </Card>
        <Card className="p-5">
          <h2 className="mb-3 font-semibold">Published proxy plans</h2>
          <div className="space-y-2">
            {publishedPlans.map((plan) => (
              <div
                key={plan.id}
                className="flex flex-wrap justify-between gap-2 rounded border p-3 text-sm"
              >
                <span>
                  {plan.date} · {plan.day} · {plan.sourceTimetableName}
                </span>
                <span className="text-emerald-700">
                  Published{" "}
                  {plan.reviewedAt
                    ? `· ${new Date(plan.reviewedAt).toLocaleString()}`
                    : ""}
                </span>
              </div>
            ))}
            {plans.ready && !publishedPlans.length && (
              <p className="py-3 text-sm text-slate-500">
                No published proxy plans yet.
              </p>
            )}
          </div>
        </Card>
      </div>
    </AppShell>
  );
}
