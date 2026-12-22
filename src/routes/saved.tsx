import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { AppShell } from "../components/AppShell";
import {
  PageHeader,
  Card,
  Button,
  Modal,
  TextField,
} from "../components/ui-kit";
import { useCollection } from "../lib/useCollection";
import { useSingleDoc } from "../lib/useSingleDoc";
import { useTenant } from "../lib/tenantContext";
import { publishTimetable as publishSavedTimetable } from "../lib/publishTimetable";
import type {
  Batch,
  Faculty,
  Room,
  SavedTimetable,
  FacultyScheduleShare,
  TimetablePublication,
  ProxyDayPlan,
  Settings,
  Subject,
  TimetableEntry,
} from "../lib/types";
import { DAYS, DEFAULT_SETTINGS } from "../lib/types";
import { allSlots, normalizeSettings } from "../lib/scheduler";
import {
  collegeCell,
  exportSectionsToPdf,
  exportSheetsToExcel,
  flatRows,
  gridMatrix,
  metaRows,
  type ExportContext,
  type ExportMeta,
} from "../lib/exporters";

export const Route = createFileRoute("/saved")({
  head: () => ({
    meta: [
      { title: "Saved Timetables — College Timetable" },
      {
        name: "description",
        content:
          "View, rename, duplicate, export and delete every saved college timetable.",
      },
      { property: "og:title", content: "Saved Timetables — College Timetable" },
      {
        property: "og:description",
        content:
          "Manage all saved timetables: view, rename, duplicate, export to PDF or Excel, delete.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: SavedPage,
});

function SavedPage() {
  const saved = useCollection<SavedTimetable>("timetables");
  const facultyShares = useCollection<FacultyScheduleShare>("facultySchedules");
  const publications = useCollection<TimetablePublication>(
    "timetablePublications",
  );
  const proxyPlans = useCollection<ProxyDayPlan>("proxyDayPlans");
  const workspace = useTenant();
  const subjects = useCollection<Subject>("subjects");
  const faculties = useCollection<Faculty>("faculties");
  const rooms = useCollection<Room>("rooms");
  const batches = useCollection<Batch>("batches");
  const settingsDoc = useSingleDoc<Settings>("settings", DEFAULT_SETTINGS);
  const navigate = useNavigate();

  const cfg = useMemo(
    () => normalizeSettings(settingsDoc.doc as Partial<Settings>),
    [settingsDoc.doc],
  );
  const slots = useMemo(() => allSlots(cfg), [cfg]);
  const days = useMemo(
    () => DAYS.filter((d) => cfg.workingDays.includes(d)),
    [cfg],
  );

  const [renaming, setRenaming] = useState<SavedTimetable | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<SavedTimetable | null>(
    null,
  );
  const [busy, setBusy] = useState("");
  const [status, setStatus] = useState("");

  const ctxFor = (t: SavedTimetable): ExportContext => ({
    entries: t.entries || [],
    slots,
    days,
    subjects: subjects.items,
    faculties: faculties.items,
    rooms: rooms.items,
    batches: batches.items,
    meta: metaFor(t),
  });
  const metaFor = (t: SavedTimetable): ExportMeta => ({
    collegeName: t.collegeName || "College Timetable",
    academicYear: t.academicYear || "",
    timetableName: t.name || "Untitled Timetable",
  });
  const fileBase = (t: SavedTimetable) =>
    (t.name || "timetable").replace(/\s+/g, "-").toLowerCase();

  const publishedTimetableId = publications.items[0]?.timetableId || "";
  const publishTimetable = async (t: SavedTimetable) => {
    if (
      workspace.mode !== "cloud" ||
      (workspace.tenant?.role !== "admin" &&
        !workspace.tenant?.canManageTimetable)
    ) {
      setStatus(
        "Sign in as an institution administrator to publish a timetable.",
      );
      return;
    }
    if (
      !facultyShares.ready ||
      !publications.ready ||
      !subjects.ready ||
      !faculties.ready ||
      !rooms.ready ||
      !batches.ready ||
      !proxyPlans.ready
    ) {
      setStatus(
        "Wait for timetable and faculty data to finish loading, then publish.",
      );
      return;
    }
    const activePublication = publications.items[0];
    if (
      activePublication &&
      activePublication.timetableId !== t.id &&
      proxyPlans.items.some((plan) => plan.status === "pendingReview")
    ) {
      setStatus(
        "Finish reviewing pending proxy plans before changing the published timetable.",
      );
      return;
    }
    setBusy(`publish:${t.id}`);
    setStatus("Publishing timetable to faculty…");
    try {
      await publishSavedTimetable({
        tenantId: workspace.tenant.id,
        publishedBy: workspace.user?.uid || "",
        timetableId: t.id,
        sourceType: "generated",
        timetableName: t.name || "Untitled Timetable",
        academicYear: t.academicYear,
        entries: t.entries || [],
        existingShares: facultyShares.items,
        subjects: subjects.items,
        faculties: faculties.items,
        rooms: rooms.items,
        batches: batches.items,
      });
      setStatus(
        `“${t.name || "Untitled Timetable"}” is now the published timetable and proxy-planning source.`,
      );
    } catch (cause) {
      setStatus(
        `Publish failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    } finally {
      setBusy("");
    }
  };

  const downloadPdf = async (t: SavedTimetable) => {
    setBusy(t.id);
    setStatus("Generating PDF…");
    try {
      const ctx = ctxFor(t);
      const grid = gridMatrix(ctx, () => true, collegeCell(ctx));
      const facRows = flatRows(ctx);
      await exportSectionsToPdf(
        [
          { title: "College Timetable", head: grid.head, body: grid.body },
          {
            title: "Faculty Timetable",
            head: [
              "Faculty",
              "Day",
              "Time",
              "Subject",
              "Year",
              "Division",
              "Room / Lab",
              "Type",
              "Note",
            ],
            body: facRows.map((r) => [
              r.faculty,
              r.day,
              r.time,
              r.subject,
              r.year,
              r.division,
              r.room,
              r.type,
              r.temporary,
            ]),
          },
        ],
        metaFor(t),
        `${fileBase(t)}.pdf`,
        (pct, label) => setStatus(`${label} (${pct}%)`),
      );
      setStatus("PDF downloaded");
    } catch (err) {
      setStatus(
        `PDF failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setBusy("");
    }
  };

  const downloadExcel = async (t: SavedTimetable) => {
    setBusy(t.id);
    setStatus("Generating Excel…");
    try {
      const ctx = ctxFor(t);
      const grid = gridMatrix(ctx, () => true, collegeCell(ctx));
      const m1 = metaRows(metaFor(t), "College Timetable", grid.head.length);
      const facHead = [
        "Faculty",
        "Day",
        "Time",
        "Subject",
        "Year",
        "Division",
        "Room / Lab",
        "Type",
        "Note",
      ];
      const m2 = metaRows(metaFor(t), "Faculty Timetable", facHead.length);
      const facRows = flatRows(ctx);
      await exportSheetsToExcel(
        [
          {
            name: "College Timetable",
            rows: [...m1.rows, grid.head, ...grid.body],
            merges: m1.merges,
          },
          {
            name: "Faculty Timetable",
            rows: [
              ...m2.rows,
              facHead,
              ...facRows.map((r) => [
                r.faculty,
                r.day,
                r.time,
                r.subject,
                r.year,
                r.division,
                r.room,
                r.type,
                r.temporary,
              ]),
            ],
            merges: m2.merges,
          },
        ],
        `${fileBase(t)}.xlsx`,
      );
      setStatus("Excel downloaded");
    } catch (err) {
      setStatus(
        `Excel failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setBusy("");
    }
  };

  const duplicate = async (t: SavedTimetable) => {
    setBusy(t.id);
    setStatus("Duplicating…");
    try {
      const now = new Date().toISOString();
      await saved.add({
        name: `${t.name || "Untitled"} (copy)`,
        collegeName: t.collegeName || "",
        academicYear: t.academicYear || "",
        entries: (t.entries || []).map((e: TimetableEntry) => ({
          ...e,
          id: crypto.randomUUID(),
        })),
        createdAt: now,
        updatedAt: now,
      } as Omit<SavedTimetable, "id">);
      setStatus("Timetable duplicated");
    } catch (err) {
      setStatus(
        `Duplicate failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setBusy("");
    }
  };

  const doDelete = async (t: SavedTimetable) => {
    if (
      publications.items.some((publication) => publication.timetableId === t.id)
    ) {
      setStatus(
        "Publish another timetable before deleting the active published timetable.",
      );
      setConfirmDelete(null);
      return;
    }
    setBusy(t.id);
    setStatus("Deleting…");
    try {
      // Cascade: drop the timetable document (its session records are embedded).
      await saved.remove(t.id);
      for (const share of facultyShares.items.filter(
        (item) => item.timetableId === t.id,
      ))
        await facultyShares.remove(share.id);
      setStatus("Timetable deleted");
    } catch (err) {
      setStatus(
        `Delete failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setBusy("");
      setConfirmDelete(null);
    }
  };

  return (
    <AppShell>
      <PageHeader
        title="Saved Timetables"
        subtitle="View, rename, duplicate, export or delete any saved timetable."
      />

      {status && <Card className="p-3 mb-4 text-sm bg-slate-50">{status}</Card>}

      <Card>
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-slate-600">
            <tr>
              <th className="text-left p-3">Name</th>
              <th className="text-left p-3">College</th>
              <th className="text-left p-3">Academic year</th>
              <th className="p-3">Sessions</th>
              <th className="text-left p-3">Last updated</th>
              <th className="p-3 w-[420px]"></th>
            </tr>
          </thead>
          <tbody>
            {saved.items.map((t) => (
              <tr key={t.id} className="border-t">
                <td className="p-3 font-medium">{t.name || "Untitled"}</td>
                <td className="p-3">{t.collegeName || "—"}</td>
                <td className="p-3">{t.academicYear || "—"}</td>
                <td className="p-3 text-center">{t.entries?.length || 0}</td>
                <td className="p-3 text-xs text-slate-500">
                  {t.updatedAt ? new Date(t.updatedAt).toLocaleString() : "—"}
                </td>
                <td className="p-3">
                  <div className="flex flex-wrap gap-1 justify-end">
                    <Button
                      disabled={
                        !!busy ||
                        workspace.mode !== "cloud" ||
                        !facultyShares.ready ||
                        !publications.ready ||
                        !subjects.ready ||
                        !faculties.ready ||
                        !rooms.ready ||
                        !batches.ready ||
                        !proxyPlans.ready ||
                        publishedTimetableId === t.id
                      }
                      onClick={() => void publishTimetable(t)}
                    >
                      {publishedTimetableId === t.id
                        ? "Published"
                        : "Publish timetable"}
                    </Button>
                    <Button
                      variant="secondary"
                      onClick={() => navigate({ to: "/timetable" })}
                    >
                      View
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={!!busy}
                      onClick={() => {
                        setRenaming(t);
                        setRenameValue(t.name || "");
                      }}
                    >
                      Rename
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={!!busy}
                      onClick={() => duplicate(t)}
                    >
                      Duplicate
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={!!busy}
                      onClick={() => downloadPdf(t)}
                    >
                      PDF
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={!!busy}
                      onClick={() => downloadExcel(t)}
                    >
                      Excel
                    </Button>
                    <Button
                      variant="danger"
                      disabled={!!busy}
                      onClick={() => setConfirmDelete(t)}
                    >
                      Delete
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
            {!saved.items.length && (
              <tr>
                <td colSpan={6} className="p-8 text-center text-slate-400">
                  No saved timetables yet. Generate one and press “Save
                  Timetable”.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>

      {renaming && (
        <Modal
          open
          onClose={() => setRenaming(null)}
          title="Rename timetable"
          footer={
            <>
              <Button variant="secondary" onClick={() => setRenaming(null)}>
                Cancel
              </Button>
              <Button
                onClick={async () => {
                  const t = renaming;
                  setRenaming(null);
                  setStatus("Renaming…");
                  try {
                    await saved.update(t.id, {
                      name: renameValue.trim() || "Untitled",
                      updatedAt: new Date().toISOString(),
                    });
                    setStatus("Timetable renamed");
                  } catch (err) {
                    setStatus(
                      `Rename failed: ${err instanceof Error ? err.message : String(err)}`,
                    );
                  }
                }}
              >
                Save
              </Button>
            </>
          }
        >
          <TextField
            label="Timetable name"
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
          />
        </Modal>
      )}

      {confirmDelete && (
        <Modal
          open
          onClose={() => setConfirmDelete(null)}
          title="Delete timetable"
          footer={
            <>
              <Button
                variant="secondary"
                onClick={() => setConfirmDelete(null)}
              >
                Cancel
              </Button>
              <Button variant="danger" onClick={() => doDelete(confirmDelete)}>
                Delete permanently
              </Button>
            </>
          }
        >
          <p className="text-sm">
            Are you sure you want to permanently delete this timetable?
          </p>
          <p className="text-xs text-slate-500 mt-2">
            “{confirmDelete.name || "Untitled"}” and all of its{" "}
            {confirmDelete.entries?.length || 0} session records will be
            removed.
          </p>
        </Modal>
      )}
    </AppShell>
  );
}
