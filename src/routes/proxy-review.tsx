import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { AppShell } from "../components/AppShell";
import { Button, Card, Modal, PageHeader, Select } from "../components/ui-kit";
import { useCollection } from "../lib/useCollection";
import { useSingleDoc } from "../lib/useSingleDoc";
import {
  dot,
  eligibleRooms,
  freeEligibleLabs,
  isValid,
  substituteOptions,
  swapEntries,
  UNSUPERVISED_FACULTY_ID,
  validateDraft,
  type Draft,
  type SlotRef,
} from "../lib/manualEngine";
import { normalizeSettings } from "../lib/scheduler";
import { toHM, toMin } from "../lib/timeUtils";
import { useTenant } from "../lib/tenantContext";
import type {
  Batch,
  Faculty,
  FacultyProxySchedule,
  ProxyDayPlan,
  Room,
  Subject,
  Settings,
} from "../lib/types";
import { DEFAULT_SETTINGS } from "../lib/types";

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
  const settings = useSingleDoc<Settings>("settings", DEFAULT_SETTINGS);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [draftPlans, setDraftPlans] = useState<Record<string, ProxyDayPlan>>(
    {},
  );
  const [editor, setEditor] = useState<{
    planId: string;
    entryId: string;
    slot: SlotRef;
  } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [moveId, setMoveId] = useState<{
    planId: string;
    entryId: string;
  } | null>(null);

  const engine = {
    subjects: subjects.items,
    faculties: faculties.items,
    rooms: rooms.items,
    batches: batches.items,
    labReservationRules: normalizeSettings(settings.doc as Partial<Settings>)
      .labReservationRules,
  };

  const storePlanEdits = (plan: ProxyDayPlan, updatedPlan: ProxyDayPlan) => {
    setDraftPlans((current) => ({ ...current, [plan.id]: updatedPlan }));
    setMessage("");
  };

  const swapPlanEntries = (
    plan: ProxyDayPlan,
    sourceEntryId: string,
    targetEntryId: string,
  ) => {
    const activePlan = draftPlans[plan.id] || plan;
    const result = swapEntries(
      engine,
      activePlan.entries,
      sourceEntryId,
      targetEntryId,
      toHM,
    );
    if (!result.ok) {
      setMessage(result.reason || "Could not safely swap these lectures.");
      return;
    }
    storePlanEdits(plan, {
      ...activePlan,
      entries: result.entries,
      updatedAt: new Date().toISOString(),
    });
    setMoveId(null);
    setMessage(
      "Proxy lectures swapped. Save edits or publish to keep the change.",
    );
  };

  const openEditor = (
    plan: ProxyDayPlan,
    change: ProxyDayPlan["changes"][number],
  ) => {
    if (moveId) {
      if (moveId.planId !== plan.id) {
        setMessage("Choose a target lecture from the same proxy plan.");
        return;
      }
      if (moveId.entryId !== change.entryId)
        return swapPlanEntries(plan, moveId.entryId, change.entryId);
      setMoveId(null);
    }
    const activePlan = draftPlans[plan.id] || plan;
    const entry = activePlan.entries.find((item) => item.id === change.entryId);
    if (!entry) return;
    setEditor({
      planId: plan.id,
      entryId: entry.id,
      slot: {
        day: entry.day,
        start: toMin(entry.start),
        end: toMin(entry.end),
      },
    });
    setDraft({
      subjectId: entry.subjectId,
      facultyId: entry.facultyId,
      batchId: entry.batchId,
      divisionName: entry.divisionName || "",
      subGroup: entry.subGroup || "",
      roomId: entry.roomId,
      isLab: entry.isLab,
    });
    setMessage("");
  };

  const applyEdit = () => {
    if (!editor || !draft) return;
    const activePlan =
      draftPlans[editor.planId] ||
      plans.items.find((item) => item.id === editor.planId);
    if (!activePlan) return;
    const change = activePlan.changes.find(
      (item) => item.entryId === editor.entryId,
    );
    if (!change) return;
    const substituteChosen = draft.facultyId !== change.originalFacultyId;
    const updatedPlan: ProxyDayPlan = {
      ...activePlan,
      entries: activePlan.entries.map((entry) =>
        entry.id === editor.entryId ? { ...entry, ...draft } : entry,
      ),
      changes: activePlan.changes.map((item) => {
        if (item.entryId !== editor.entryId) return item;
        if (substituteChosen) {
          const {
            reasons: _reasons,
            suggestions: _suggestions,
            ...rest
          } = item;
          return {
            ...rest,
            status: "Substituted" as const,
            substituteFacultyId: draft.facultyId,
            note: "Updated during committee review",
          };
        }
        const { substituteFacultyId: _substitute, ...rest } = item;
        return activePlan.absentFacultyIds.includes(change.originalFacultyId)
          ? {
              ...rest,
              status: "Unresolved" as const,
              note: "No substitute selected during committee review",
              reasons: ["No substitute selected"],
            }
          : { ...rest, status: "Unchanged" as const };
      }),
      updatedAt: new Date().toISOString(),
    };
    storePlanEdits(activePlan, updatedPlan);
    setEditor(null);
    setDraft(null);
    setMessage(
      "Proxy lecture updated. Save edits or publish to keep the change.",
    );
  };

  const removeLecture = () => {
    if (!editor) return;
    const activePlan =
      draftPlans[editor.planId] ||
      plans.items.find((item) => item.id === editor.planId);
    if (!activePlan) return;
    storePlanEdits(activePlan, {
      ...activePlan,
      entries: activePlan.entries.filter(
        (entry) => entry.id !== editor.entryId,
      ),
      changes: activePlan.changes.filter(
        (item) => item.entryId !== editor.entryId,
      ),
      updatedAt: new Date().toISOString(),
    });
    setEditor(null);
    setDraft(null);
    setMessage("Lecture removed from this dated proxy plan only.");
  };

  const modalPlan = editor
    ? draftPlans[editor.planId] ||
      plans.items.find((item) => item.id === editor.planId)
    : undefined;
  const modalEntry = modalPlan?.entries.find(
    (item) => item.id === editor?.entryId,
  );
  const modalChecks =
    editor && modalPlan && modalEntry && draft
      ? validateDraft(
          engine,
          modalPlan.entries,
          draft,
          editor.slot,
          modalEntry.id,
        )
      : [];
  const modalRooms =
    editor && draft ? eligibleRooms(engine, draft, editor.slot) : [];
  const modalFreeLabs =
    modalPlan && modalEntry
      ? freeEligibleLabs(engine, modalPlan.entries, modalEntry)
      : [];
  const options =
    modalPlan && modalEntry
      ? substituteOptions(
          engine,
          modalPlan.entries,
          modalEntry,
          modalPlan.absentFacultyIds,
          modalPlan.entries,
          { strategy: "least-load", excludeVisiting: true },
        )
      : [];

  const savePlanEdits = async (plan: ProxyDayPlan) => {
    const edited = draftPlans[plan.id];
    if (!edited) return;
    setBusy(`save:${plan.id}`);
    setMessage("");
    try {
      await plans.update(plan.id, {
        entries: edited.entries,
        changes: edited.changes,
        updatedAt: edited.updatedAt,
      });
      setDraftPlans((current) => {
        const next = { ...current };
        delete next[plan.id];
        return next;
      });
      setMessage(
        `Edits saved for ${plan.date}. You can still review before publishing.`,
      );
    } catch (cause) {
      setMessage(
        cause instanceof Error ? cause.message : "Could not save proxy edits.",
      );
    } finally {
      setBusy("");
    }
  };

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
          subjectId: entry.subjectId,
          batchId: entry.batchId,
          roomId: entry.roomId,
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
      const { stripUndefined } = await import("../lib/firestore");
      const firestore = db();
      const batch = writeBatch(firestore);
      const updatedAt = new Date().toISOString();
      for (const old of schedules.items.filter(
        (item) => item.planId === plan.id && item.published,
      )) {
        batch.set(
          doc(firestore, "facultyProxySchedules", old.id),
          stripUndefined({
            tenantId: plan.tenantId,
            planId: old.planId,
            date: old.date,
            day: old.day,
            facultyId: old.facultyId,
            lectures: old.lectures,
            published: false,
            updatedAt,
          }),
        );
      }
      for (const [facultyId, lectures] of byFaculty) {
        const id = `${plan.id}__${facultyId}`;
        batch.set(
          doc(firestore, "facultyProxySchedules", id),
          stripUndefined({
            tenantId: plan.tenantId,
            planId: plan.id,
            date: plan.date,
            day: plan.day,
            facultyId,
            lectures,
            published: true,
            updatedAt,
          }),
        );
      }
      batch.update(
        doc(firestore, "proxyDayPlans", plan.id),
        stripUndefined({
          entries: plan.entries,
          changes: plan.changes,
          status: "published",
          reviewedAt: updatedAt,
          reviewedBy: workspace.user?.uid || "",
          updatedAt,
        }),
      );
      await batch.commit();
      setDraftPlans((current) => {
        const next = { ...current };
        delete next[plan.id];
        return next;
      });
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
            {pendingPlans.map((savedPlan) => {
              const plan = draftPlans[savedPlan.id] || savedPlan;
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
                    {draftPlans[plan.id] && (
                      <Button
                        variant="secondary"
                        disabled={!!busy || workspace.mode !== "cloud"}
                        onClick={() => void savePlanEdits(plan)}
                      >
                        {busy === `save:${plan.id}`
                          ? "Saving edits…"
                          : "Save edits"}
                      </Button>
                    )}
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
                      <p className="text-xs text-slate-500">
                        Edit the cover faculty or room, remove the proxy
                        lecture, or move/swap it before saving or publishing.
                        The main timetable stays unchanged.
                      </p>
                      {moveId?.planId === plan.id && (
                        <p className="rounded bg-indigo-50 p-2 text-xs text-indigo-800">
                          Select another affected lecture below to swap its time
                          slot with the selected lecture.
                          <button
                            type="button"
                            className="ml-2 font-semibold underline"
                            onClick={() => setMoveId(null)}
                          >
                            Cancel move
                          </button>
                        </p>
                      )}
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
                            <div className="space-y-2">
                              <p>
                                {original} →{" "}
                                {change.status === "Unresolved"
                                  ? "No substitute yet"
                                  : change.status === "Merged"
                                    ? "Merged with another group"
                                    : substitute}
                              </p>
                              <p
                                className={
                                  change.status === "Unresolved"
                                    ? "text-xs text-rose-700"
                                    : "text-xs text-emerald-700"
                                }
                              >
                                {change.status === "Unresolved"
                                  ? (change.reasons || []).join("; ")
                                  : change.note || "Ready for review"}
                              </p>
                            </div>
                            <div className="flex items-start justify-end gap-2">
                              <Button
                                variant="secondary"
                                disabled={
                                  !!busy || !entry || workspace.mode !== "cloud"
                                }
                                onClick={() => openEditor(plan, change)}
                              >
                                {moveId?.planId === plan.id &&
                                moveId.entryId !== change.entryId
                                  ? "Swap here"
                                  : "Edit"}
                              </Button>
                            </div>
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
      <Modal
        open={!!editor}
        onClose={() => {
          setEditor(null);
          setDraft(null);
        }}
        title="Edit proxy lecture"
        footer={
          <div className="flex w-full justify-between gap-2">
            <div className="flex gap-2">
              <Button variant="danger" onClick={removeLecture}>
                Remove
              </Button>
              <Button
                variant="secondary"
                disabled={!editor}
                onClick={() => {
                  if (!editor) return;
                  setMoveId({ planId: editor.planId, entryId: editor.entryId });
                  setEditor(null);
                  setDraft(null);
                  setMessage(
                    "Select another affected lecture in this plan to swap time slots.",
                  );
                }}
              >
                Move / Swap
              </Button>
            </div>
            <div className="flex gap-2">
              <Button
                variant="secondary"
                onClick={() => {
                  setEditor(null);
                  setDraft(null);
                }}
              >
                Cancel
              </Button>
              <Button
                onClick={applyEdit}
                disabled={!draft || !isValid(modalChecks)}
              >
                Apply
              </Button>
            </div>
          </div>
        }
      >
        {editor && modalPlan && modalEntry && draft && (
          <div className="space-y-3">
            <div className="text-sm text-slate-600">
              {subjects.items.find((item) => item.id === modalEntry.subjectId)
                ?.name || "Class"}
              {draft.isLab ? " (Lab)" : ""} ·{" "}
              {batches.items.find((item) => item.id === modalEntry.batchId)
                ?.name || "Class"}{" "}
              {modalEntry.divisionName} · {editor.slot.day}{" "}
              {toHM(editor.slot.start)}–{toHM(editor.slot.end)}
            </div>

            {!!modalFreeLabs.length && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-indigo-50 p-2.5 text-xs">
                <span className="font-medium text-indigo-900">
                  Free eligible lab available:{" "}
                  {modalFreeLabs.map((room) => room.name).join(", ")}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {modalFreeLabs.map((room) => (
                    <Button
                      key={room.id}
                      variant="secondary"
                      onClick={() =>
                        setDraft({ ...draft, isLab: true, roomId: room.id })
                      }
                    >
                      Use {room.name}
                    </Button>
                  ))}
                  {draft.isLab && !modalEntry.isLab && (
                    <Button
                      variant="secondary"
                      onClick={() =>
                        setDraft({
                          ...draft,
                          isLab: false,
                          roomId: modalEntry.roomId,
                          facultyId:
                            draft.facultyId === UNSUPERVISED_FACULTY_ID
                              ? modalEntry.facultyId
                              : draft.facultyId,
                        })
                      }
                    >
                      Back to theory room
                    </Button>
                  )}
                </div>
              </div>
            )}

            <div className="rounded-lg border bg-slate-50 p-3">
              <div className="mb-2 text-xs font-semibold text-slate-600">
                Possible substitutes (fewest lectures today, availability, and
                class fit)
              </div>
              <ul className="max-h-48 space-y-1 overflow-auto text-sm">
                {options.map((option) => (
                  <li key={option.facultyId}>
                    <button
                      type="button"
                      disabled={option.state !== "ok"}
                      onClick={() => {
                        if (option.isUnsupervised && option.labRoomId) {
                          setDraft({
                            ...draft,
                            facultyId: UNSUPERVISED_FACULTY_ID,
                            roomId: option.labRoomId,
                            isLab: true,
                          });
                        } else
                          setDraft({ ...draft, facultyId: option.facultyId });
                      }}
                      className={`w-full rounded px-1 text-left ${option.state === "ok" ? "hover:bg-emerald-50" : "cursor-not-allowed opacity-70"} ${draft.facultyId === option.facultyId ? "bg-emerald-100" : ""}`}
                    >
                      {dot(option.state)} {option.name} — {option.message}
                    </button>
                  </li>
                ))}
                {!options.length && (
                  <li className="text-slate-500">
                    No other faculty configured.
                  </li>
                )}
              </ul>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Select
                label="Faculty"
                value={draft.facultyId}
                onChange={(event) => {
                  const facultyId = event.target.value;
                  if (
                    facultyId === UNSUPERVISED_FACULTY_ID &&
                    modalFreeLabs.length
                  )
                    setDraft({
                      ...draft,
                      facultyId,
                      isLab: true,
                      roomId: modalFreeLabs[0].id,
                    });
                  else setDraft({ ...draft, facultyId });
                }}
              >
                {faculties.items.map((faculty) => {
                  const count = modalPlan.entries.filter(
                    (entry) =>
                      entry.id !== modalEntry.id &&
                      entry.facultyId === faculty.id &&
                      entry.day === editor.slot.day,
                  ).length;
                  const absent = modalPlan.absentFacultyIds.includes(
                    faculty.id,
                  );
                  return (
                    <option key={faculty.id} value={faculty.id}>
                      {faculty.name} ({count} lec today
                      {absent ? " · Absent" : ""})
                    </option>
                  );
                })}
                <option value={UNSUPERVISED_FACULTY_ID}>
                  Unsupervised Lab (No Faculty)
                </option>
              </Select>
              <Select
                label="Room"
                value={draft.roomId}
                onChange={(event) =>
                  setDraft({ ...draft, roomId: event.target.value })
                }
              >
                <option value="">Select room…</option>
                {modalRooms.map((room) => (
                  <option key={room.id} value={room.id}>
                    {room.name}
                  </option>
                ))}
              </Select>
            </div>

            <div className="rounded-lg border bg-slate-50 p-3">
              <div className="mb-2 text-xs font-semibold text-slate-600">
                Live availability
              </div>
              <ul className="space-y-1 text-sm">
                {modalChecks.map((check) => (
                  <li key={check.label}>
                    {dot(check.state)} <b>{check.label}:</b> {check.message}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </Modal>
    </AppShell>
  );
}
