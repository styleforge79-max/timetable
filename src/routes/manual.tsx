import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { AppShell } from "../components/AppShell";
import {
  PageHeader,
  Card,
  Button,
  Select,
  TextField,
  Modal,
} from "../components/ui-kit";
import { TimetableGrid } from "../components/TimetableGrid";
import { useCollection } from "../lib/useCollection";
import { useSingleDoc } from "../lib/useSingleDoc";
import { useTenant } from "../lib/tenantContext";
import { publishTimetable as publishSavedTimetable } from "../lib/publishTimetable";
import { scopeLabel } from "@/lib/groupScope";
import type {
  Batch,
  Day,
  Faculty,
  ManualTimetable,
  Room,
  Settings,
  Subject,
  TimetableEntry,
  FacultyScheduleShare,
  TimetablePublication,
  ProxyDayPlan,
} from "../lib/types";
import { DAYS, DEFAULT_SETTINGS } from "../lib/types";
import { allSlots, normalizeSettings, toHM, toMin } from "../lib/scheduler";
import {
  dot,
  eligibleRooms,
  moveWithChain,
  swapEntries,
  validateDraft,
  validateTimetableEntryPlacement,
  blockingChecks,
  warningChecks,
  type CheckResult,
  type Draft,
  type SlotRef,
} from "../lib/manualEngine";

import {
  buildScopedViews,
  divisionOptionsOf,
  type ExportScope,
} from "../lib/exportViews";
import {
  exportGridViewsToExcel,
  exportGridViewsToPdf,
} from "../lib/gridExport";

export const Route = createFileRoute("/manual")({
  head: () => ({
    meta: [
      { title: "Manual Timetable — College Timetable" },
      {
        name: "description",
        content:
          "Hand-build, edit, move and swap lectures in a manual timetable with live faculty, room and lab availability checks.",
      },
      { property: "og:title", content: "Manual Timetable — College Timetable" },
      {
        property: "og:description",
        content:
          "Build a timetable by hand with live availability validation, safe chain relocation and undo/redo.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: ManualPage,
});

const emptyDraft: Draft = {
  subjectId: "",
  facultyId: "",
  batchId: "",
  divisionName: "",
  subGroup: "",
  roomId: "",
  isLab: false,
};

function ManualPage() {
  const subjects = useCollection<Subject>("subjects");
  const faculties = useCollection<Faculty>("faculties");
  const rooms = useCollection<Room>("rooms");
  const batches = useCollection<Batch>("batches");
  const manuals = useCollection<ManualTimetable>("manualTimetables");
  const facultyShares = useCollection<FacultyScheduleShare>("facultySchedules");
  const publications = useCollection<TimetablePublication>(
    "timetablePublications",
  );
  const proxyPlans = useCollection<ProxyDayPlan>("proxyDayPlans");
  const workspace = useTenant();
  const settingsDoc = useSingleDoc<Settings>("settings", DEFAULT_SETTINGS);
  const cfg = useMemo(
    () => normalizeSettings(settingsDoc.doc as Partial<Settings>),
    [settingsDoc.doc],
  );

  const data = useMemo(
    () => ({
      subjects: subjects.items,
      faculties: faculties.items,
      rooms: rooms.items,
      batches: batches.items,
      labReservationRules: cfg.labReservationRules,
    }),
    [
      subjects.items,
      faculties.items,
      rooms.items,
      batches.items,
      cfg.labReservationRules,
    ],
  );

  const slots = useMemo(() => allSlots(cfg), [cfg]);
  const days = useMemo(
    () => DAYS.filter((d) => cfg.workingDays.includes(d)),
    [cfg],
  );

  const [activeId, setActiveId] = useState("");
  const [name, setName] = useState("Manual Timetable");
  const [collegeName, setCollegeName] = useState(
    cfg.institutionName || "College Timetable",
  );
  const [academicYear, setAcademicYear] = useState(cfg.academicYear || "");
  const [entries, setEntries] = useState<TimetableEntry[]>([]);
  const [past, setPast] = useState<TimetableEntry[][]>([]);
  const [future, setFuture] = useState<TimetableEntry[][]>([]);
  const [baseline, setBaseline] = useState<TimetableEntry[]>([]);
  const [editMode, setEditMode] = useState(true);
  const [status, setStatus] = useState("");
  const [tab, setTab] = useState<"grid" | "room">("grid");
  const [viewRoomId, setViewRoomId] = useState("");
  const [viewDivision, setViewDivision] = useState("");
  const [moveId, setMoveId] = useState("");

  const [modal, setModal] = useState<{
    slot: SlotRef;
    entry?: TimetableEntry;
  } | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);

  type ConflictState =
    | { kind: "save"; checks: CheckResult[]; forceAllowed: boolean }
    | {
        kind: "move";
        checks: CheckResult[];
        entryId: string;
        slot: SlotRef;
        forceAllowed: boolean;
      }
    | {
        kind: "swap";
        checks: CheckResult[];
        src: TimetableEntry;
        dst: TimetableEntry;
        forceAllowed: boolean;
      };

  const [conflict, setConflict] = useState<ConflictState | null>(null);

  const [exportScope, setExportScope] = useState<ExportScope>("all");
  const [exportTarget, setExportTarget] = useState("");
  const [exporting, setExporting] = useState("");

  const loadedRef = useRef(false);
  useEffect(() => {
    if (loadedRef.current || !manuals.ready || !manuals.items.length) return;
    loadedRef.current = true;
    const latest = [...manuals.items].sort((a, b) =>
      (b.updatedAt || "").localeCompare(a.updatedAt || ""),
    )[0];
    if (latest) load(latest);
  }, [manuals.ready, manuals.items]);

  useEffect(() => {
    if (!manuals.ready || manuals.items.length) return;
    setCollegeName(cfg.institutionName || "College Timetable");
    setAcademicYear(cfg.academicYear || "");
  }, [
    cfg.institutionName,
    cfg.academicYear,
    manuals.ready,
    manuals.items.length,
  ]);

  const load = (t: ManualTimetable) => {
    setActiveId(t.id);
    setName(t.name || "Manual Timetable");
    setCollegeName(t.collegeName || "College Timetable");
    setAcademicYear(t.academicYear || "");
    setEntries(t.entries || []);
    setBaseline(t.entries || []);
    setPast([]);
    setFuture([]);
    setMoveId("");
    setStatus("");
  };

  const commit = (next: TimetableEntry[]) => {
    setPast((p) => [...p.slice(-40), entries]);
    setFuture([]);
    setEntries(next);
  };
  const undo = () => {
    if (!past.length) return;
    setFuture((f) => [entries, ...f]);
    setEntries(past[past.length - 1]);
    setPast((p) => p.slice(0, -1));
  };
  const redo = () => {
    if (!future.length) return;
    setPast((p) => [...p, entries]);
    setEntries(future[0]);
    setFuture((f) => f.slice(1));
  };

  const dirty = JSON.stringify(entries) !== JSON.stringify(baseline);

  const divisionOptions = useMemo(
    () => divisionOptionsOf(batches.items),
    [batches.items],
  );
  const divisionsOfBatch = (batchId: string) =>
    batches.items.find((b) => b.id === batchId)?.divisions || [];

  const performSwap = (src: TimetableEntry, dst: TimetableEntry) => {
    const res = swapEntries(data, entries, src.id, dst.id, toHM);
    setStatus(res.ok ? "Lectures swapped." : res.reason || "Swap failed.");
    if (res.ok) commit(res.entries);
    setMoveId("");
  };

  // ---- modal helpers ----
  const openAdd = (slot: SlotRef) => {
    if (!editMode) return;
    setDraft(emptyDraft);
    setModal({ slot });
  };

  const openEdit = (entry: TimetableEntry) => {
    if (!editMode) return;
    if (moveId && moveId !== entry.id) {
      const src = entries.find((e) => e.id === moveId);
      if (!src) return;
      const dst = entry;
      const srcSlot = {
        day: src.day,
        start: toMin(src.start),
        end: toMin(src.end),
      };
      const dstSlot = {
        day: dst.day,
        start: toMin(dst.start),
        end: toMin(dst.end),
      };

      const srcChecks = validateTimetableEntryPlacement(
        data,
        entries.filter((e) => e.id !== dst.id),
        src,
        dstSlot,
      );
      const dstChecks = validateTimetableEntryPlacement(
        data,
        entries.filter((e) => e.id !== src.id),
        dst,
        srcSlot,
      );

      const allBlocks = [
        ...blockingChecks(srcChecks),
        ...blockingChecks(dstChecks),
      ];
      const allWarns = [
        ...warningChecks(srcChecks),
        ...warningChecks(dstChecks),
      ];

      if (allBlocks.length > 0) {
        setConflict({
          kind: "swap",
          checks: [...allBlocks, ...allWarns],
          src,
          dst,
          forceAllowed: false,
        });
        return;
      }
      if (allWarns.length > 0) {
        setConflict({
          kind: "swap",
          checks: allWarns,
          src,
          dst,
          forceAllowed: true,
        });
        return;
      }
      performSwap(src, dst);
      return;
    }

    setDraft({
      subjectId: entry.subjectId,
      facultyId: entry.facultyId,
      batchId: entry.batchId,
      divisionName: entry.divisionName || "",
      subGroup: entry.subGroup || "",
      roomId: entry.roomId,
      isLab: entry.isLab,
    });
    setModal({
      slot: {
        day: entry.day,
        start: toMin(entry.start),
        end: toMin(entry.end),
      },
      entry,
    });
  };

  const modalChecks = modal
    ? validateDraft(data, entries, draft, modal.slot, modal.entry?.id)
    : [];
  const modalRooms = modal ? eligibleRooms(data, draft, modal.slot) : [];
  const modalBlocks = blockingChecks(modalChecks);
  const modalValid = modalBlocks.length === 0;
  const modalIncomplete =
    !draft.subjectId || !draft.facultyId || !draft.roomId || !draft.batchId;

  const performSave = () => {
    if (!modal) return;
    const slot = modal.slot;
    if (modal.entry) {
      commit(
        entries.map((e) =>
          e.id === modal.entry!.id
            ? {
                ...e,
                ...draft,
                divisionName: draft.divisionName,
                subGroup: draft.subGroup,
                day: slot.day,
                start: toHM(slot.start),
                end: toHM(slot.end),
              }
            : e,
        ),
      );
      setStatus("Lecture updated.");
    } else {
      const entry: TimetableEntry = {
        id: crypto.randomUUID(),
        day: slot.day,
        start: toHM(slot.start),
        end: toHM(slot.end),
        subjectId: draft.subjectId,
        facultyId: draft.facultyId,
        roomId: draft.roomId,
        batchId: draft.batchId,
        divisionName: draft.divisionName,
        subGroup: draft.subGroup,
        isLab: draft.isLab,
      };
      commit([...entries, entry]);
      setStatus("Lecture added.");
    }
    setModal(null);
  };

  const saveLecture = () => {
    if (!modal) return;
    const blocks = blockingChecks(modalChecks);
    const warns = warningChecks(modalChecks);
    if (blocks.length > 0) {
      setConflict({
        kind: "save",
        checks: [...blocks, ...warns],
        forceAllowed: false,
      });
      return;
    }
    if (warns.length > 0) {
      setConflict({ kind: "save", checks: warns, forceAllowed: true });
      return;
    }
    performSave();
  };

  const deleteLecture = () => {
    if (!modal?.entry) return;
    commit(entries.filter((e) => e.id !== modal.entry!.id));
    setModal(null);
    setStatus("Lecture removed.");
  };

  // ---- drag / drop ----
  const dragIdRef = useRef<string | null>(null);

  const performMove = (entryId: string, slot: SlotRef) => {
    commit(
      entries.map((e) =>
        e.id === entryId
          ? {
              ...e,
              day: slot.day,
              start: toHM(slot.start),
              end: toHM(slot.end),
            }
          : e,
      ),
    );
    setStatus("Lecture moved.");
  };

  const onCellDrop = (slot: SlotRef) => {
    const id = dragIdRef.current;
    dragIdRef.current = null;
    if (!id || !editMode) return;
    const src = entries.find((e) => e.id === id);
    if (!src) return;
    if (src.day === slot.day && toMin(src.start) === slot.start) return;

    const proposed: TimetableEntry = {
      ...src,
      day: slot.day,
      start: toHM(slot.start),
      end: toHM(slot.end),
    };
    const checks = validateTimetableEntryPlacement(
      data,
      entries,
      proposed,
      slot,
    );
    const blocks = blockingChecks(checks);
    const warns = warningChecks(checks);

    if (blocks.length > 0) {
      setConflict({
        kind: "move",
        checks: [...blocks, ...warns],
        entryId: id,
        slot,
        forceAllowed: false,
      });
      return;
    } else if (warns.length > 0) {
      setConflict({
        kind: "move",
        checks: warns,
        entryId: id,
        slot,
        forceAllowed: true,
      });
      return;
    }
    performMove(id, slot);
  };

  const handleCellClick = (slot: SlotRef) => {
    if (moveId) {
      const src = entries.find((e) => e.id === moveId);
      if (!src) return;
      const proposed: TimetableEntry = {
        ...src,
        day: slot.day,
        start: toHM(slot.start),
        end: toHM(slot.end),
      };
      const checks = validateTimetableEntryPlacement(
        data,
        entries,
        proposed,
        slot,
      );
      const blocks = blockingChecks(checks);
      const warns = warningChecks(checks);

      if (blocks.length > 0) {
        // Fallback to chain relocation on hard conflict
        const res = moveWithChain(
          data,
          entries,
          moveId,
          slot,
          slots,
          days,
          toHM,
        );
        if (res.ok) {
          setStatus(res.steps.join(" → "));
          commit(res.entries);
          setMoveId("");
        } else {
          setConflict({
            kind: "move",
            checks: [...blocks, ...warns],
            entryId: moveId,
            slot,
            forceAllowed: false,
          });
        }
        return;
      } else if (warns.length > 0) {
        setConflict({
          kind: "move",
          checks: warns,
          entryId: moveId,
          slot,
          forceAllowed: true,
        });
        return;
      }

      performMove(moveId, slot);
      setMoveId("");
      return;
    }
    openAdd(slot);
  };

  const saveTimetable = async (): Promise<string> => {
    const payload = {
      name,
      collegeName,
      academicYear,
      entries,
      updatedAt: new Date().toISOString(),
    };
    let savedId = activeId;
    const wasPublished = publications.items.some(
      (publication) =>
        publication.timetableId === activeId &&
        publication.sourceType === "manual",
    );
    if (activeId) await manuals.update(activeId, payload);
    else {
      savedId = await manuals.add({
        ...payload,
        createdAt: new Date().toISOString(),
      } as Omit<ManualTimetable, "id">);
      setActiveId(savedId);
      loadedRef.current = true;
    }
    if (
      wasPublished &&
      workspace.mode === "cloud" &&
      (workspace.tenant?.role === "admin" ||
        workspace.tenant?.canManageTimetable)
    ) {
      await publishSavedTimetable({
        tenantId: workspace.tenant.id,
        publishedBy: workspace.user?.uid || "",
        timetableId: savedId,
        sourceType: "manual",
        timetableName: name,
        academicYear,
        entries,
        existingShares: facultyShares.items,
        subjects: subjects.items,
        faculties: faculties.items,
        rooms: rooms.items,
        batches: batches.items,
      });
    }
    setBaseline(entries);
    setStatus(
      wasPublished
        ? "Manual timetable saved and republished to faculty."
        : "Manual timetable saved.",
    );
    return savedId;
  };

  const publishManualTimetable = async () => {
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
      publications.items[0] &&
      publications.items[0].timetableId !== activeId &&
      proxyPlans.items.some((plan) => plan.status === "pendingReview")
    ) {
      setStatus(
        "Finish reviewing pending proxy plans before changing the published timetable.",
      );
      return;
    }
    if (
      !facultyShares.ready ||
      !publications.ready ||
      !proxyPlans.ready ||
      !subjects.ready ||
      !faculties.ready ||
      !rooms.ready ||
      !batches.ready
    ) {
      setStatus(
        "Wait for timetable and faculty data to finish loading, then publish.",
      );
      return;
    }
    if (!activeId) {
      setStatus("Save this manual timetable first, then publish it.");
      return;
    }
    if (dirty) {
      setStatus("Save your manual timetable changes before publishing.");
      return;
    }
    const timetable = {
      id: activeId,
      name,
      academicYear,
      entries,
    };
    try {
      setStatus("Publishing manual timetable…");
      await publishSavedTimetable({
        tenantId: workspace.tenant.id,
        publishedBy: workspace.user?.uid || "",
        timetableId: timetable.id,
        sourceType: "manual",
        timetableName: timetable.name,
        academicYear: timetable.academicYear,
        entries: timetable.entries || [],
        existingShares: facultyShares.items,
        subjects: subjects.items,
        faculties: faculties.items,
        rooms: rooms.items,
        batches: batches.items,
      });
      setStatus(
        `“${timetable.name}” is now published and will be used for faculty schedules and proxy planning.`,
      );
    } catch (cause) {
      setStatus(
        `Publish failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
  };

  const newTimetable = () => {
    setActiveId("");
    setName("Manual Timetable");
    setEntries([]);
    setBaseline([]);
    setPast([]);
    setFuture([]);
    setStatus(
      "New blank manual timetable — add lectures by clicking an empty slot.",
    );
  };

  const viewEntries = useMemo(() => {
    if (tab === "room")
      return viewRoomId
        ? entries.filter((e) => e.roomId === viewRoomId)
        : entries;
    if (!viewDivision) return entries;
    const [bId, dName] = viewDivision.split("|");
    return entries.filter(
      (e) => e.batchId === bId && (e.divisionName || "") === dName,
    );
  }, [entries, tab, viewRoomId, viewDivision]);

  const runExport = async (kind: "pdf" | "excel") => {
    setExporting(kind);
    try {
      const views = buildScopedViews(
        {
          entries,
          slots,
          days,
          subjects: subjects.items,
          faculties: faculties.items,
          rooms: rooms.items,
          batches: batches.items,
          recess: { start: cfg.recessStart, end: cfg.recessEnd },
          subtitle: `${name} (Manual)`,
        },
        exportScope,
        exportTarget,
      );
      const meta = {
        collegeName,
        academicYear,
        timetableName: `${name} (Manual)`,
      };
      const file = `manual-timetable-${exportScope}`;
      if (kind === "pdf")
        await exportGridViewsToPdf(views, meta, `${file}.pdf`);
      else await exportGridViewsToExcel(views, meta, `${file}.xlsx`);
    } finally {
      setExporting("");
    }
  };

  const targetOptions = () => {
    if (exportScope === "division") return divisionOptions;
    if (exportScope === "batch")
      return batches.items.map((b) => ({ value: b.id, label: b.name }));
    if (exportScope === "faculty")
      return faculties.items.map((f) => ({ value: f.id, label: f.name }));
    if (exportScope === "room")
      return rooms.items.map((r) => ({ value: r.id, label: r.name }));
    return [];
  };

  return (
    <AppShell>
      <PageHeader
        title="Manual Timetable"
        subtitle="Build a timetable by hand. Stored completely separately from the automatic and proxy timetables."
        actions={
          <>
            <Button variant="secondary" onClick={newTimetable}>
              New
            </Button>
            <Button
              variant="secondary"
              disabled={
                workspace.mode !== "cloud" ||
                dirty ||
                !activeId ||
                !facultyShares.ready ||
                !publications.ready ||
                !proxyPlans.ready ||
                !subjects.ready ||
                !faculties.ready ||
                !rooms.ready ||
                !batches.ready
              }
              onClick={() => void publishManualTimetable()}
            >
              {publications.items[0]?.timetableId === activeId
                ? "Published timetable"
                : "Publish timetable"}
            </Button>
            <Button onClick={() => void saveTimetable()}>Save Changes</Button>
          </>
        }
      />

      <Card className="p-5 mb-6">
        <div className="grid md:grid-cols-4 gap-3">
          <Select
            label="Open saved manual timetable"
            value={activeId}
            onChange={(e) => {
              const t = manuals.items.find((x) => x.id === e.target.value);
              if (t) load(t);
              else newTimetable();
            }}
          >
            <option value="">— New / unsaved —</option>
            {manuals.items.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
          <TextField
            label="Timetable name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <TextField
            label="College name"
            value={collegeName}
            onChange={(e) => setCollegeName(e.target.value)}
          />
          <TextField
            label="Academic year"
            value={academicYear}
            onChange={(e) => setAcademicYear(e.target.value)}
          />
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button
            variant={editMode ? "primary" : "secondary"}
            onClick={() => {
              setEditMode(!editMode);
              setMoveId("");
            }}
          >
            {editMode ? "Edit mode: ON" : "Edit mode: OFF"}
          </Button>
          <Button variant="secondary" onClick={undo} disabled={!past.length}>
            Undo
          </Button>
          <Button variant="secondary" onClick={redo} disabled={!future.length}>
            Redo
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              setEntries(baseline);
              setPast([]);
              setFuture([]);
              setMoveId("");
              setStatus("Changes cancelled.");
            }}
            disabled={!dirty}
          >
            Cancel Changes
          </Button>
          <Button variant="secondary" onClick={() => window.print()}>
            Print
          </Button>
          {dirty && (
            <span className="text-xs text-amber-700">Unsaved changes</span>
          )}
          {status && <span className="text-xs text-slate-600">{status}</span>}
        </div>
        {editMode && (
          <p className="text-xs text-slate-500 mt-3">
            Click an empty slot to add a lecture. Click a lecture to edit it.
            Use <b>Move</b> inside the editor, then click a target slot to
            relocate (blocking lectures are safely re-chained, or the whole move
            is rolled back), or click another lecture to swap the two.
            {moveId && (
              <span className="ml-2 text-indigo-700 font-medium">
                Move in progress — pick a target slot or another lecture.
              </span>
            )}
          </p>
        )}
      </Card>

      <Card className="p-5 mb-6">
        <div className="flex flex-wrap gap-3 items-end mb-4">
          <div className="flex gap-1">
            <Button
              variant={tab === "grid" ? "primary" : "secondary"}
              onClick={() => setTab("grid")}
            >
              Class / Division
            </Button>
            <Button
              variant={tab === "room" ? "primary" : "secondary"}
              onClick={() => setTab("room")}
            >
              Room-wise
            </Button>
          </div>
          {tab === "grid" ? (
            <Select
              label="Division filter"
              value={viewDivision}
              onChange={(e) => setViewDivision(e.target.value)}
            >
              <option value="">All divisions</option>
              {divisionOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          ) : (
            <Select
              label="Room"
              value={viewRoomId}
              onChange={(e) => setViewRoomId(e.target.value)}
            >
              <option value="">All rooms</option>
              {rooms.items.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
          )}
        </div>
        <TimetableGrid
          entries={viewEntries}
          slots={slots}
          days={days}
          subjects={subjects.items}
          faculties={faculties.items}
          rooms={rooms.items}
          batches={batches.items}
          recess={{ start: cfg.recessStart, end: cfg.recessEnd }}
          freeLabel={tab === "room" && viewRoomId ? "FREE" : undefined}
          hideRoom={tab === "room" && !!viewRoomId}
          selectedId={moveId}
          onCellClick={editMode ? handleCellClick : undefined}
          onEntryClick={editMode ? openEdit : undefined}
          onEntryDragStart={
            editMode
              ? (e) => {
                  dragIdRef.current = e.id;
                }
              : undefined
          }
          onCellDrop={editMode ? onCellDrop : undefined}
        />
      </Card>

      <Card className="p-5">
        <h2 className="font-semibold mb-3">Download / Export</h2>
        <div className="flex flex-wrap gap-3 items-end">
          <Select
            label="Scope"
            value={exportScope}
            onChange={(e) => {
              setExportScope(e.target.value as ExportScope);
              setExportTarget("");
            }}
          >
            <option value="all">All timetables</option>
            <option value="division">Division-wise</option>
            <option value="batch">Class / Batch-wise</option>
            <option value="faculty">Faculty-wise</option>
            <option value="room">Room-wise</option>
          </Select>
          {exportScope !== "all" && (
            <Select
              label="Target"
              value={exportTarget}
              onChange={(e) => setExportTarget(e.target.value)}
            >
              <option value="">All</option>
              {targetOptions().map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          )}
          <Button
            onClick={() => runExport("pdf")}
            disabled={!!exporting || !entries.length}
          >
            {exporting === "pdf" ? "Building PDF…" : "Download PDF"}
          </Button>
          <Button
            variant="secondary"
            onClick={() => runExport("excel")}
            disabled={!!exporting || !entries.length}
          >
            {exporting === "excel" ? "Building Excel…" : "Download Excel"}
          </Button>
        </div>
      </Card>

      <Modal
        open={!!modal}
        onClose={() => setModal(null)}
        title={modal?.entry ? "Edit lecture" : "Add lecture"}
        footer={
          <div className="flex gap-2 justify-between w-full">
            <div className="flex gap-2">
              {modal?.entry && (
                <Button variant="danger" onClick={deleteLecture}>
                  Delete
                </Button>
              )}
              {modal?.entry && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setMoveId(modal.entry!.id);
                    setModal(null);
                    setStatus("Pick a target slot or another lecture.");
                  }}
                >
                  Move / Swap
                </Button>
              )}
            </div>
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => setModal(null)}>
                Cancel
              </Button>
              <Button onClick={saveLecture} disabled={modalIncomplete}>
                {modal?.entry ? "Update" : "Add lecture"}
              </Button>
            </div>
          </div>
        }
      >
        {modal && (
          <div className="space-y-3">
            <div className="text-sm text-slate-600">
              {modal.slot.day} · {toHM(modal.slot.start)}–{toHM(modal.slot.end)}
            </div>
            <div className="rounded-lg border bg-indigo-50/60 px-3 py-2 text-sm">
              <b>Teaching group:</b>{" "}
              {batches.items.find((b) => b.id === draft.batchId)?.name ||
                "— select batch —"}
              {" / "}
              {draft.divisionName || "Whole Division"}
              {` / ${scopeLabel(
                batches.items.find((b) => b.id === draft.batchId),
                draft.divisionName || undefined,
                draft.subGroup,
              )}`}
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              <Select
                label="Batch / Class"
                value={draft.batchId}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    batchId: e.target.value,
                    divisionName: "",
                    subGroup: "",
                    roomId: "",
                  })
                }
              >
                <option value="">Select</option>
                {batches.items.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </Select>
              <Select
                label="Division"
                value={draft.divisionName}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    divisionName: e.target.value,
                    roomId: "",
                  })
                }
              >
                <option value="">Whole Division</option>
                {divisionsOfBatch(draft.batchId).map((d) => (
                  <option key={d.name} value={d.name}>
                    {d.name}
                  </option>
                ))}
              </Select>
              <TextField
                label="Sub group (blank = Entire Division)"
                value={draft.subGroup}
                onChange={(e) =>
                  setDraft({ ...draft, subGroup: e.target.value })
                }
                placeholder="e.g. AI"
              />
              <Select
                label="Type"
                value={draft.isLab ? "lab" : "theory"}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    isLab: e.target.value === "lab",
                    roomId: "",
                  })
                }
              >
                <option value="theory">Theory</option>
                <option value="lab">Practical / Lab</option>
              </Select>
              <Select
                label="Subject"
                value={draft.subjectId}
                onChange={(e) => {
                  const s = subjects.items.find((x) => x.id === e.target.value);
                  setDraft((prev) => ({
                    ...prev,
                    subjectId: e.target.value,
                    roomId: "",
                    batchId: prev.batchId || s?.batchId || "",
                    divisionName: prev.divisionName || s?.divisionName || "",
                    subGroup: prev.subGroup || s?.subGroup || "",
                    facultyId: prev.facultyId || s?.facultyIds?.[0] || "",
                  }));
                }}
              >
                <option value="">Select</option>
                {subjects.items
                  .filter((s) => !draft.batchId || s.batchId === draft.batchId)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </Select>
              <Select
                label="Faculty"
                value={draft.facultyId}
                onChange={(e) =>
                  setDraft({ ...draft, facultyId: e.target.value })
                }
              >
                <option value="">Select</option>
                {faculties.items.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </Select>
              <Select
                label="Room / Lab"
                value={draft.roomId}
                onChange={(e) => setDraft({ ...draft, roomId: e.target.value })}
              >
                <option value="">Select</option>
                {modalRooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </Select>
            </div>
            <div className="border rounded-lg p-3 bg-slate-50">
              <div className="text-xs font-semibold text-slate-600 mb-2">
                Live availability
              </div>
              <ul className="space-y-1 text-sm">
                {modalChecks.map((c) => (
                  <li key={c.label}>
                    {dot(c.state)} <b>{c.label}:</b> {c.message}
                  </li>
                ))}
              </ul>
              {!modalValid && (
                <div className="text-xs text-amber-700 mt-2 font-semibold">
                  Conflicts detected — saving requires Force Save, which is only
                  allowed for soft warnings.
                </div>
              )}
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={!!conflict}
        onClose={() => setConflict(null)}
        title="Conflict detected"
        footer={
          <div className="flex gap-2 justify-end w-full">
            <Button variant="secondary" onClick={() => setConflict(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={!conflict?.forceAllowed}
              onClick={() => {
                if (!conflict) return;
                if (conflict.kind === "save") performSave();
                else if (conflict.kind === "move")
                  performMove(conflict.entryId, conflict.slot);
                else if (conflict.kind === "swap")
                  performSwap(conflict.src, conflict.dst);
                setConflict(null);
              }}
            >
              {conflict?.kind === "move"
                ? "Move Anyway"
                : conflict?.kind === "swap"
                  ? "Swap Anyway"
                  : "Force Save"}
            </Button>
          </div>
        }
      >
        <div className="space-y-2 text-sm">
          <p className="text-slate-600">
            This placement breaks the following rules:
          </p>
          <ul className="list-disc pl-5 space-y-1">
            {conflict?.checks.map((c, i) => (
              <li
                key={i}
                className={
                  c.state === "warn" ? "text-amber-700" : "text-red-700"
                }
              >
                <b>{c.label}:</b> {c.message}
              </li>
            ))}
          </ul>
          {!conflict?.forceAllowed ? (
            <p className="text-xs font-semibold text-red-600 mt-2">
              Hard conflicts cannot be force-saved. Fix the conflicts to
              proceed.
            </p>
          ) : (
            <p className="text-xs text-slate-500 mt-2">
              Only soft warnings detected. You may choose to force this
              placement.
            </p>
          )}
        </div>
      </Modal>
    </AppShell>
  );
}
