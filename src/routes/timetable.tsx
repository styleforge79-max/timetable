// src/routes/timetable.tsx
import { createFileRoute } from "@tanstack/react-router";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { AppShell } from "../components/AppShell";
import {
  PageHeader,
  Card,
  Button,
  Select,
  Modal,
  TextField,
} from "../components/ui-kit";
import { useCollection } from "../lib/useCollection";
import { useSingleDoc } from "../lib/useSingleDoc";
import { useTenant } from "../lib/tenantContext";
import type {
  Batch,
  Day,
  Division,
  Faculty,
  Room,
  Settings,
  Subject,
  TimetableEntry,
  SavedTimetable,
  FacultyScheduleShare,
  TimetablePublication,
  SchedulingOptions,
} from "../lib/types";
import {
  DAYS,
  DEFAULT_SETTINGS,
  DEFAULT_SCHEDULING_OPTIONS,
} from "../lib/types";
import {
  allSlots,
  normalizeSettings,
  runWhatIf,
  toHM,
  toMin,
  type GenerateResult,
  type UnscheduledItem,
  type WhatIfResult,
  type SlotDef,
} from "../lib/scheduler";
import { generateTimetableAsync } from "../lib/runSchedulerAsync";
import { applyRoomAllocation } from "../lib/roomAllocation";
import { type ExportMeta } from "../lib/exporters";
import {
  buildGridView,
  exportGridViewsToExcel,
  exportGridViewsToPdf,
  type GridView,
} from "../lib/gridExport";
import { facultyColor, lectureCardStyle } from "../lib/facultyColors";
import {
  validateTimetableEntryPlacement,
  validateDraft,
  blockingChecks,
  warningChecks,
  type CheckResult,
} from "../lib/manualEngine";
import {
  downloadFreeFacultiesImage,
  downloadFreeFacultiesPdf,
  type FreeFacultyExportInput,
} from "../lib/freeFacultiesExport";

export const Route = createFileRoute("/timetable")({
  head: () => ({
    meta: [
      { title: "Timetable Generator — College Timetable" },
      {
        name: "description",
        content:
          "Generate, analyse and export conflict-free college and faculty timetables with PDF and Excel export.",
      },
      {
        property: "og:title",
        content: "Timetable Generator — College Timetable",
      },
      {
        property: "og:description",
        content:
          "Generate, analyse and export conflict-free college and faculty timetables.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: TimetablePage,
});

interface CellRef {
  day: Day;
  start: string;
  end: string;
}

interface MeetingFreeFacultyInfo {
  day: Day;
  start: string;
  end: string;
  freeCount: number;
  totalFaculties: number;
  freeFaculties: Faculty[];
  busyFaculties: { faculty: Faculty; entry: TimetableEntry }[];
}

function getMeetingFreeFaculties(
  faculties: Faculty[],
  entries: TimetableEntry[],
  day: Day,
  startMin: number,
  endMin: number,
  options?: {
    onlyAvailableInWindow?: boolean;
    shiftFilter?: "" | "Morning" | "Afternoon";
  },
): MeetingFreeFacultyInfo {
  const onlyAvailableInWindow = options?.onlyAvailableInWindow ?? true;
  const shiftFilter = options?.shiftFilter || "";

  const busyMap = new Map<string, TimetableEntry>();
  for (const e of entries) {
    if (e.day === day && toMin(e.start) < endMin && toMin(e.end) > startMin) {
      if (!busyMap.has(e.facultyId)) busyMap.set(e.facultyId, e);
    }
  }

  const scoped = faculties.filter((f) => {
    if (shiftFilter && f.shift !== "Visiting" && f.shift !== shiftFilter) {
      return false;
    }
    if (onlyAvailableInWindow) {
      if (!f.availability?.length) return false;
      return f.availability.some(
        (w) =>
          w.day === day && toMin(w.start) <= startMin && toMin(w.end) >= endMin,
      );
    }
    return true;
  });

  const freeFaculties = scoped
    .filter((f) => !busyMap.has(f.id))
    .sort((a, b) => a.name.localeCompare(b.name));

  const busyFaculties = scoped
    .filter((f) => busyMap.has(f.id))
    .map((f) => ({ faculty: f, entry: busyMap.get(f.id)! }))
    .sort((a, b) => a.faculty.name.localeCompare(b.faculty.name));

  return {
    day,
    start: toHM(startMin),
    end: toHM(endMin),
    freeCount: freeFaculties.length,
    totalFaculties: scoped.length,
    freeFaculties,
    busyFaculties,
  };
}

export function TempRoomBadge() {
  return (
    <span
      title="This classroom was automatically assigned because the preferred classroom was occupied."
      className="ml-1 inline-block px-1 py-0.5 rounded bg-amber-200 text-amber-900 text-[10px] font-semibold align-middle"
    >
      Temporary Room
    </span>
  );
}

function TimetablePage() {
  const subjects = useCollection<Subject>("subjects");
  const faculties = useCollection<Faculty>("faculties");
  const rooms = useCollection<Room>("rooms");
  const batches = useCollection<Batch>("batches");
  const settingsDoc = useSingleDoc<Settings>("settings", DEFAULT_SETTINGS);
  const savedCol = useCollection<SavedTimetable>("timetables");
  const facultySchedules =
    useCollection<FacultyScheduleShare>("facultySchedules");
  const timetablePublications = useCollection<TimetablePublication>(
    "timetablePublications",
  );
  const workspace = useTenant();

  const cfg = useMemo(
    () => normalizeSettings(settingsDoc.doc as Partial<Settings>),
    [settingsDoc.doc],
  );

  const [entries, setEntries] = useState<TimetableEntry[]>([]);
  const [result, setResult] = useState<GenerateResult | null>(null);
  const [generating, setGenerating] = useState(false);
  const [whatIf, setWhatIf] = useState<WhatIfResult[] | null>(null);
  const [whatIfLoading, setWhatIfLoading] = useState(false);
  const [genError, setGenError] = useState("");
  const [selectedBatch, setSelectedBatch] = useState("");

  const [collegeViewMode, setCollegeViewMode] = useState<"batch" | "division">(
    "batch",
  );
  const [selectedDivision, setSelectedDivision] = useState("");

  const [editMode, setEditMode] = useState(false);
  const [overrideCell, setOverrideCell] = useState<{
    cell: CellRef;
    entry?: TimetableEntry;
  } | null>(null);
  const [dropConflict, setDropConflict] = useState<{
    entryId: string;
    cell: CellRef;
    checks: CheckResult[];
    forceAllowed: boolean;
  } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [tab, setTab] = useState<"college" | "faculty" | "room" | "free">(
    "college",
  );
  const [facultyId, setFacultyId] = useState("");
  const [viewRoomId, setViewRoomId] = useState("");

  // Free faculty lookup state (for meetings / office work)
  const [freeShiftFilter, setFreeShiftFilter] = useState<
    "" | "Morning" | "Afternoon"
  >("");
  const [freeOnlyAvailableWindow, setFreeOnlyAvailableWindow] = useState(true);
  const [inspectFreeSlot, setInspectFreeSlot] = useState<{
    day: Day;
    startMin: number;
    endMin: number;
  } | null>(null);

  const [activeId, setActiveId] = useState<string>("");
  const [ttName, setTtName] = useState("Main Timetable");
  const [collegeName, setCollegeName] = useState(
    cfg.institutionName || "College Timetable",
  );
  const [academicYear, setAcademicYear] = useState(cfg.academicYear || "");

  const [options, setOptions] = useState<SchedulingOptions>(
    DEFAULT_SCHEDULING_OPTIONS,
  );
  const [exportScope, setExportScope] = useState<
    "all" | "division" | "batch" | "faculty" | "room"
  >("all");
  const [exportTarget, setExportTarget] = useState("");

  const [saveState, setSaveState] = useState<{
    busy: boolean;
    msg: string;
    error: string;
  }>({ busy: false, msg: "", error: "" });
  const [exportState, setExportState] = useState<{
    busy: boolean;
    pct: number;
    label: string;
    error: string;
  }>({ busy: false, pct: 0, label: "", error: "" });

  const loadedOnceRef = useRef(false);
  useEffect(() => {
    if (loadedOnceRef.current || !savedCol.ready || !savedCol.items.length)
      return;
    const latest = [...savedCol.items].sort((a, b) =>
      (b.updatedAt || "").localeCompare(a.updatedAt || ""),
    )[0];
    if (latest?.entries?.length) {
      setEntries(latest.entries);
      setActiveId(latest.id);
      setTtName(latest.name || "Main Timetable");
      if (latest.collegeName) setCollegeName(latest.collegeName);
      if (latest.academicYear) setAcademicYear(latest.academicYear);
    }
    loadedOnceRef.current = true;
  }, [savedCol.ready, savedCol.items]);

  useEffect(() => {
    if (!savedCol.ready || savedCol.items.length) return;
    setCollegeName(cfg.institutionName || "College Timetable");
    setAcademicYear(cfg.academicYear || "");
  }, [
    cfg.institutionName,
    cfg.academicYear,
    savedCol.ready,
    savedCol.items.length,
  ]);

  const subjMap = useMemo(
    () => Object.fromEntries(subjects.items.map((s) => [s.id, s])),
    [subjects.items],
  );
  const facMap = useMemo(
    () => Object.fromEntries(faculties.items.map((f) => [f.id, f])),
    [faculties.items],
  );
  const roomMap = useMemo(
    () => Object.fromEntries(rooms.items.map((r) => [r.id, r])),
    [rooms.items],
  );
  const batchMap = useMemo(
    () => Object.fromEntries(batches.items.map((b) => [b.id, b])),
    [batches.items],
  );

  const slots = useMemo(() => allSlots(cfg), [cfg]);
  const days = useMemo(
    () => DAYS.filter((d) => cfg.workingDays.includes(d)),
    [cfg],
  );

  const inRecess = (start: number, end: number) => {
    if (!cfg.recessStart || !cfg.recessEnd) return false;
    return !(end <= toMin(cfg.recessStart) || start >= toMin(cfg.recessEnd));
  };

  const divisionOptions = useMemo(() => {
    const opts: { value: string; label: string }[] = [];
    for (const b of batches.items) {
      if (b.divisions && b.divisions.length > 0) {
        for (const d of b.divisions) {
          opts.push({
            value: `${b.id}|${d.name}`,
            label: `${b.name} • ${d.name}`,
          });
        }
      } else {
        opts.push({ value: `${b.id}|`, label: b.name });
      }
    }
    return opts;
  }, [batches.items]);

  let filtered = entries;
  if (collegeViewMode === "batch" && selectedBatch) {
    filtered = entries.filter((e) => e.batchId === selectedBatch);
  } else if (collegeViewMode === "division" && selectedDivision) {
    const [bId, dName] = selectedDivision.split("|");
    filtered = entries.filter(
      (e) => e.batchId === bId && (e.divisionName || "") === dName,
    );
  }

  const facultyEntries = useMemo(
    () =>
      facultyId ? entries.filter((e) => e.facultyId === facultyId) : entries,
    [entries, facultyId],
  );

  const meta: ExportMeta = { collegeName, academicYear, timetableName: ttName };

  const gridSrc = useMemo(
    () => ({
      entries,
      slots,
      days,
      subjects: subjects.items,
      faculties: faculties.items,
      rooms: rooms.items,
      batches: batches.items,
      recess: { start: cfg.recessStart, end: cfg.recessEnd },
    }),
    [
      entries,
      slots,
      days,
      subjects.items,
      faculties.items,
      rooms.items,
      batches.items,
      cfg,
    ],
  );

  const divisionView = (value: string): GridView => {
    const [bId, dName] = value.split("|");
    const label =
      divisionOptions.find((o) => o.value === value)?.label || value;
    return buildGridView(gridSrc, {
      title: `Division Timetable — ${label}`,
      subtitle: ttName,
      filter: (e) => e.batchId === bId && (e.divisionName || "") === dName,
    });
  };
  const batchView = (id: string): GridView =>
    buildGridView(gridSrc, {
      title: `Class / Batch Timetable — ${batchMap[id]?.name || id}`,
      subtitle: ttName,
      filter: (e) => e.batchId === id,
    });
  const facultyView = (id: string): GridView =>
    buildGridView(gridSrc, {
      title: `Faculty Timetable — ${facMap[id]?.name || id}`,
      subtitle: ttName,
      filter: (e) => e.facultyId === id,
      hideFaculty: true,
    });

  const roomView = (id: string): GridView =>
    buildGridView(gridSrc, {
      title: `Room Timetable — ${roomMap[id]?.name || id}`,
      subtitle: `${ttName} • FREE marks an unoccupied period`,
      filter: (e) => e.roomId === id,
      hideRoom: true,
      freeLabel: "FREE",
    });

  const buildExportViews = (): GridView[] => {
    const collegeView = buildGridView(gridSrc, {
      title: "College Timetable",
      subtitle: getCollegeSubtitle(),
      filter: collegeFilter,
    });
    if (exportScope === "division")
      return [exportTarget ? divisionView(exportTarget) : collegeView];
    if (exportScope === "batch")
      return [exportTarget ? batchView(exportTarget) : collegeView];
    if (exportScope === "faculty")
      return [exportTarget ? facultyView(exportTarget) : collegeView];
    if (exportScope === "room")
      return exportTarget
        ? [roomView(exportTarget)]
        : rooms.items.map((r) => roomView(r.id));
    const views: GridView[] = [
      buildGridView(gridSrc, {
        title: "College Timetable",
        subtitle: "All batches and divisions",
      }),
    ];
    for (const o of divisionOptions) views.push(divisionView(o.value));
    for (const b of batches.items) views.push(batchView(b.id));
    for (const f of faculties.items)
      if (entries.some((e) => e.facultyId === f.id))
        views.push(facultyView(f.id));
    for (const r of rooms.items) views.push(roomView(r.id));
    return views;
  };

  const genInput = () => ({
    subjects: subjects.items,
    faculties: faculties.items,
    rooms: rooms.items,
    batches: batches.items,
    config: cfg,
  });

  const handleGenerate = async () => {
    if (generating) return;
    setGenError("");
    setWhatIf(null);
    setGenerating(true);
    try {
      const res = await generateTimetableAsync(genInput());
      setEntries(
        applyRoomAllocation(
          res.entries,
          rooms.items,
          batches.items,
          options,
          subjects.items,
          cfg.labReservationRules,
        ),
      );
      setResult(res);
      setDirty(true);
    } catch (err) {
      console.error("Timetable generation failed", err);
      setGenError(err instanceof Error ? err.message : String(err));
    } finally {
      setGenerating(false);
    }
  };

  const handleWhatIf = () => {
    setWhatIfLoading(true);
    setTimeout(() => {
      try {
        setWhatIf(runWhatIf(genInput()));
      } catch (err) {
        setGenError(err instanceof Error ? err.message : String(err));
      } finally {
        setWhatIfLoading(false);
      }
    }, 10);
  };

  const handleResyncSlotTimes = () => {
    if (!entries.length || !slots.length) return;
    let updatedCount = 0;
    const next = entries.map((e) => {
      const es = toMin(e.start);
      const ee = toMin(e.end);
      let bestSlot = slots[0];
      let bestScore = -Infinity;
      for (const s of slots) {
        const overlap = Math.min(ee, s.end) - Math.max(es, s.start);
        const startDiff = Math.abs(es - s.start);
        const score =
          overlap > 0 ? overlap * 100 - startDiff : -10000 - startDiff;
        if (score > bestScore) {
          bestScore = score;
          bestSlot = s;
        }
      }
      const nextStart = toHM(bestSlot.start);
      const nextEnd = toHM(bestSlot.end);
      if (nextStart !== e.start || nextEnd !== e.end) {
        updatedCount++;
        return { ...e, start: nextStart, end: nextEnd };
      }
      return e;
    });
    setEntries(next);
    if (updatedCount > 0) setDirty(true);
    setSaveState({
      busy: false,
      msg:
        updatedCount > 0
          ? `Re-synced ${updatedCount} session(s) to current slot times. Click Save Timetable.`
          : "All session times already match current slots.",
      error: "",
    });
  };

  const persist = async () => {
    if (saveState.busy || !entries.length) return;
    setSaveState({ busy: true, msg: "", error: "" });
    try {
      const payload = {
        name: ttName || "Untitled Timetable",
        collegeName,
        academicYear,
        entries,
        updatedAt: new Date().toISOString(),
      };
      let timetableId = activeId;
      if (activeId && savedCol.items.some((t) => t.id === activeId)) {
        await savedCol.update(activeId, payload);
      } else {
        timetableId = await savedCol.add({
          ...payload,
          createdAt: new Date().toISOString(),
        } as Omit<SavedTimetable, "id">);
        setActiveId(timetableId);
      }

      const keepPublished = timetablePublications.items.some(
        (publication) => publication.timetableId === timetableId,
      );
      const facultyLectures = new Map<
        string,
        FacultyScheduleShare["lectures"]
      >();
      for (const entry of entries) {
        if (!entry.facultyId || entry.facultyId === "__UNSUPERVISED__")
          continue;
        const lecture = {
          id: entry.id,
          day: entry.day,
          start: entry.start,
          end: entry.end,
          subjectName: subjMap[entry.subjectId]?.name || "Scheduled class",
          className: batchMap[entry.batchId]?.name || "Class",
          roomName: roomMap[entry.roomId]?.name || "Room not assigned",
          divisionName: entry.divisionName,
          group: entry.subGroup,
          isLab: entry.isLab,
        };
        facultyLectures.set(entry.facultyId, [
          ...(facultyLectures.get(entry.facultyId) || []),
          lecture,
        ]);
      }
      const shareFacultyIds = keepPublished
        ? faculties.items.map((faculty) => faculty.id)
        : [...facultyLectures.keys()];
      for (const facultyId of shareFacultyIds) {
        await facultySchedules.add(
          {
            timetableId,
            timetableName: payload.name,
            academicYear,
            facultyId,
            lectures: facultyLectures.get(facultyId) || [],
            published: keepPublished,
            updatedAt: payload.updatedAt,
          },
          `${timetableId}__${facultyId}`,
        );
      }
      const retainedFacultyIds = new Set(shareFacultyIds);
      for (const shared of facultySchedules.items) {
        if (
          shared.timetableId === timetableId &&
          !retainedFacultyIds.has(shared.facultyId)
        )
          await facultySchedules.remove(shared.id);
      }
      if (
        keepPublished &&
        (workspace.tenant?.role === "admin" ||
          workspace.tenant?.canManageTimetable)
      ) {
        await timetablePublications.add(
          {
            tenantId: workspace.tenant.id,
            timetableId,
            sourceType: "generated",
            timetableName: payload.name,
            academicYear,
            entries,
            publishedAt: new Date().toISOString(),
            publishedBy: workspace.user?.uid || "",
          },
          workspace.tenant.id,
        );
      }
      setDirty(false);
      setSaveState({
        busy: false,
        msg: "Timetable saved successfully",
        error: "",
      });
      setTimeout(
        () => setSaveState((s) => (s.busy ? s : { ...s, msg: "" })),
        2500,
      );
    } catch (err) {
      console.error("Failed to save timetable:", err);
      setSaveState({
        busy: false,
        msg: "",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const getCollegeSubtitle = () => {
    if (collegeViewMode === "batch")
      return selectedBatch
        ? `Batch: ${batchMap[selectedBatch]?.name}`
        : "All Batches";
    if (selectedDivision) {
      const [bId, dName] = selectedDivision.split("|");
      return `Division: ${batchMap[bId]?.name}${dName ? ` • ${dName}` : ""}`;
    }
    return "All Divisions";
  };

  const collegeFilter = (e: TimetableEntry) => {
    if (collegeViewMode === "batch")
      return selectedBatch ? e.batchId === selectedBatch : true;
    if (!selectedDivision) return true;
    const [bId, dName] = selectedDivision.split("|");
    return e.batchId === bId && (e.divisionName || "") === dName;
  };

  const exportPdf = async () => {
    if (exportState.busy) return;
    setExportState({ busy: true, pct: 0, label: "Preparing…", error: "" });
    try {
      await exportGridViewsToPdf(
        buildExportViews(),
        meta,
        `${(ttName || "timetable").replace(/\s+/g, "-").toLowerCase()}.pdf`,
        (pct, label) => setExportState((s) => ({ ...s, pct, label })),
      );
      setExportState({
        busy: false,
        pct: 100,
        label: "PDF downloaded",
        error: "",
      });
      setTimeout(
        () => setExportState((s) => (s.busy ? s : { ...s, label: "" })),
        2500,
      );
    } catch (err) {
      console.error("PDF export failed", err);
      setExportState({
        busy: false,
        pct: 0,
        label: "",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const exportExcel = async () => {
    if (exportState.busy) return;
    setExportState({
      busy: true,
      pct: 30,
      label: "Building workbook…",
      error: "",
    });
    try {
      await exportGridViewsToExcel(
        buildExportViews(),
        meta,
        `${(ttName || "timetable").replace(/\s+/g, "-").toLowerCase()}.xlsx`,
      );
      setExportState({
        busy: false,
        pct: 100,
        label: "Excel downloaded",
        error: "",
      });
      setTimeout(
        () => setExportState((s) => (s.busy ? s : { ...s, label: "" })),
        2500,
      );
    } catch (err) {
      console.error("Excel export failed", err);
      setExportState({
        busy: false,
        pct: 0,
        label: "",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const dragIdRef = useRef<string | null>(null);

  const performMove = (entryId: string, cell: CellRef) => {
    setEntries((prev) =>
      prev.map((e) =>
        e.id === entryId
          ? { ...e, day: cell.day, start: cell.start, end: cell.end }
          : e,
      ),
    );
    setDirty(true);
  };

  const onDropCell = (cell: CellRef) => {
    const id = dragIdRef.current;
    dragIdRef.current = null;
    if (!id || !editMode) return;

    const src = entries.find((e) => e.id === id);
    if (!src) return;
    if (src.day === cell.day && src.start === cell.start) return;

    const data = {
      subjects: subjects.items,
      faculties: faculties.items,
      rooms: rooms.items,
      batches: batches.items,
    };
    const slotRef = {
      day: cell.day,
      start: toMin(cell.start),
      end: toMin(cell.end),
    };
    const proposed = {
      ...src,
      day: cell.day,
      start: cell.start,
      end: cell.end,
    };
    const otherEntries = entries.filter((e) => e.id !== id);

    const checks = validateTimetableEntryPlacement(
      data,
      otherEntries,
      proposed,
      slotRef,
    );
    const blocks = blockingChecks(checks);
    const warns = warningChecks(checks);

    if (blocks.length > 0) {
      setDropConflict({
        entryId: id,
        cell,
        checks: [...blocks, ...warns],
        forceAllowed: false,
      });
    } else if (warns.length > 0) {
      setDropConflict({ entryId: id, cell, checks: warns, forceAllowed: true });
    } else {
      performMove(id, cell);
    }
  };

  const applyOverride = (
    patch: Partial<TimetableEntry> & { delete?: boolean; create?: boolean },
  ) => {
    if (!overrideCell) return;
    if (patch.delete && overrideCell.entry) {
      setEntries((prev) => prev.filter((e) => e.id !== overrideCell.entry!.id));
    } else if (patch.create) {
      const subj = subjects.items.find((s) => s.id === patch.subjectId);
      if (subj) {
        setEntries((prev) => [
          ...prev,
          {
            id: crypto.randomUUID(),
            day: overrideCell.cell.day,
            start: overrideCell.cell.start,
            end: overrideCell.cell.end,
            subjectId: patch.subjectId!,
            facultyId: patch.facultyId!,
            roomId: patch.roomId!,
            batchId: subj.batchId,
            divisionName: patch.divisionName || subj.divisionName || undefined,
            subGroup: patch.subGroup || subj.subGroup || undefined,
            isLab: !!patch.isLab,
          },
        ]);
      }
    } else if (overrideCell.entry) {
      const subj = subjects.items.find(
        (s) => s.id === (patch.subjectId || overrideCell.entry!.subjectId),
      );
      setEntries((prev) =>
        prev.map((e) =>
          e.id === overrideCell.entry!.id
            ? {
                ...e,
                ...patch,
                batchId: subj?.batchId || e.batchId,
                divisionName:
                  patch.divisionName !== undefined
                    ? patch.divisionName || undefined
                    : e.divisionName,
                subGroup:
                  patch.subGroup !== undefined
                    ? patch.subGroup || undefined
                    : e.subGroup,
              }
            : e,
        ),
      );
    }
    setOverrideCell(null);
    setDirty(true);
  };

  const inspectedFreeInfo = useMemo(() => {
    if (!inspectFreeSlot) return null;
    return getMeetingFreeFaculties(
      faculties.items,
      entries,
      inspectFreeSlot.day,
      inspectFreeSlot.startMin,
      inspectFreeSlot.endMin,
      {
        onlyAvailableInWindow: freeOnlyAvailableWindow,
        shiftFilter: freeShiftFilter,
      },
    );
  }, [
    inspectFreeSlot,
    faculties.items,
    entries,
    freeOnlyAvailableWindow,
    freeShiftFilter,
  ]);

  const health = result?.health;
  const busy = generating || saveState.busy || exportState.busy;

  return (
    <AppShell>
      {generating && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs">
          <div className="w-80 rounded-xl bg-white p-6 shadow-xl border border-slate-200 text-center space-y-3">
            <div className="mx-auto h-10 w-10 animate-spin rounded-full border-4 border-indigo-200 border-t-indigo-600" />
            <div className="font-semibold text-slate-800">
              Generating Timetable…
            </div>
            <div className="text-xs text-slate-500">
              Allocating labs, rooms & faculty slots. Please wait a few seconds.
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
              <div className="h-full w-1/2 animate-pulse rounded-full bg-indigo-600" />
            </div>
          </div>
        </div>
      )}

      <div className="no-print">
        <PageHeader
          title="Timetable"
          subtitle="Generate, diagnose conflicts, override manually, and export."
          actions={
            <>
              <Button
                variant="secondary"
                onClick={handleGenerate}
                disabled={busy}
              >
                {generating ? "Generating…" : "Generate"}
              </Button>
              <Button
                variant="secondary"
                onClick={handleResyncSlotTimes}
                disabled={!entries.length || busy}
              >
                Re-sync Slot Times
              </Button>
              <Button
                variant="secondary"
                onClick={handleWhatIf}
                disabled={whatIfLoading || busy}
              >
                {whatIfLoading ? "Analysing…" : "What-if Analysis"}
              </Button>
              <Button
                variant={editMode ? "primary" : "secondary"}
                onClick={() => setEditMode((v) => !v)}
              >
                {editMode ? "Edit Mode: ON" : "Edit Mode"}
              </Button>
              <Button
                variant="secondary"
                onClick={persist}
                disabled={!entries.length || saveState.busy}
              >
                {saveState.busy
                  ? "Saving…"
                  : dirty
                    ? "Save Timetable*"
                    : "Save Timetable"}
              </Button>
              <Button
                variant="secondary"
                onClick={() => window.print()}
                disabled={!entries.length}
              >
                Print
              </Button>
              <Button
                variant="secondary"
                onClick={exportExcel}
                disabled={!entries.length || exportState.busy}
              >
                Excel
              </Button>
              <Button
                onClick={exportPdf}
                disabled={!entries.length || exportState.busy}
              >
                {exportState.busy
                  ? `Exporting ${exportState.pct}%`
                  : "Download PDF"}
              </Button>
            </>
          }
        />
      </div>

      {(saveState.msg ||
        saveState.error ||
        exportState.label ||
        exportState.error) && (
        <Card
          className={`p-3 mb-4 text-sm ${saveState.error || exportState.error ? "border-rose-200 bg-rose-50 text-rose-800" : "border-emerald-200 bg-emerald-50 text-emerald-800"}`}
        >
          {saveState.error
            ? `Save failed: ${saveState.error}`
            : exportState.error
              ? `Export failed: ${exportState.error}`
              : saveState.msg || exportState.label}
          {exportState.busy && (
            <div className="h-1.5 mt-2 bg-white rounded overflow-hidden">
              <div
                className="h-full bg-indigo-500 transition-all"
                style={{ width: `${exportState.pct}%` }}
              />
            </div>
          )}
        </Card>
      )}

      <Card className="no-print p-4 mb-4 grid md:grid-cols-4 gap-3">
        <TextField
          label="Timetable name"
          value={ttName}
          onChange={(e) => {
            setTtName(e.target.value);
            setDirty(true);
          }}
        />
        <TextField
          label="College name"
          value={collegeName}
          onChange={(e) => {
            setCollegeName(e.target.value);
            setDirty(true);
          }}
        />
        <TextField
          label="Academic year"
          value={academicYear}
          placeholder="e.g. 2025–26"
          onChange={(e) => {
            setAcademicYear(e.target.value);
            setDirty(true);
          }}
        />
        <Select
          label="Saved timetable"
          value={activeId}
          onChange={(e) => {
            const id = e.target.value;
            setActiveId(id);
            const t = savedCol.items.find((x) => x.id === id);
            if (t) {
              setEntries(t.entries || []);
              setTtName(t.name || "Untitled Timetable");
              setCollegeName(t.collegeName || "College Timetable");
              setAcademicYear(t.academicYear || "");
              setDirty(false);
            }
          }}
        >
          <option value="">New / unsaved</option>
          {savedCol.items.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name || "Untitled"}
            </option>
          ))}
        </Select>
      </Card>

      <Card className="no-print p-4 mb-4">
        <div className="font-semibold text-sm mb-3">
          Download / Export options
        </div>
        <div className="grid md:grid-cols-2 gap-3">
          <Select
            label="What to export"
            value={exportScope}
            onChange={(e) => {
              setExportScope(e.target.value as typeof exportScope);
              setExportTarget("");
            }}
          >
            <option value="all">
              All timetables (college + division + batch + faculty + room-wise)
            </option>
            <option value="division">Division-wise</option>
            <option value="batch">Class / Batch-wise</option>
            <option value="faculty">Faculty-wise</option>
            <option value="room">Room-wise (shows FREE periods)</option>
          </Select>
          {exportScope === "division" && (
            <Select
              label="Select division"
              value={exportTarget}
              onChange={(e) => setExportTarget(e.target.value)}
            >
              <option value="">Select a division…</option>
              {divisionOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          )}
          {exportScope === "batch" && (
            <Select
              label="Select class / batch"
              value={exportTarget}
              onChange={(e) => setExportTarget(e.target.value)}
            >
              <option value="">Select a batch…</option>
              {batches.items.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          )}
          {exportScope === "faculty" && (
            <Select
              label="Select faculty"
              value={exportTarget}
              onChange={(e) => setExportTarget(e.target.value)}
            >
              <option value="">Select a faculty…</option>
              {faculties.items.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </Select>
          )}
          {exportScope === "room" && (
            <Select
              label="Select room / lab"
              value={exportTarget}
              onChange={(e) => setExportTarget(e.target.value)}
            >
              <option value="">All rooms and labs</option>
              {rooms.items.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} ({r.type})
                </option>
              ))}
            </Select>
          )}
        </div>
        <div className="text-xs text-slate-500 mt-2">
          PDF and Excel both use the on-screen timetable design, in landscape,
          with each faculty's configured colour.
        </div>
      </Card>

      <Card className="no-print p-4 mb-4">
        <div className="font-semibold text-sm">
          Advanced Scheduling Options{" "}
          <span className="font-normal text-xs text-slate-500">
            (all OFF by default — with everything OFF the scheduler output is
            unchanged)
          </span>
        </div>
        <div className="grid md:grid-cols-3 gap-2 mt-3 text-sm">
          <label className="flex gap-2 items-start">
            <input
              type="checkbox"
              checked={options.dynamicClassroom}
              onChange={(e) =>
                setOptions((o) => ({
                  ...o,
                  dynamicClassroom: e.target.checked,
                }))
              }
            />
            <span>
              <b>A. Dynamic Classroom Allocation</b>
              <br />
              <span className="text-xs text-slate-500">
                Assigned room → any free lecture room → conflict.
              </span>
            </span>
          </label>
          <label className="flex gap-2 items-start">
            <input
              type="checkbox"
              checked={options.theoryInEmptyLabs}
              onChange={(e) =>
                setOptions((o) => ({
                  ...o,
                  theoryInEmptyLabs: e.target.checked,
                }))
              }
            />
            <span>
              <b>B. Theory in Empty Labs</b>
              <br />
              <span className="text-xs text-slate-500">
                Only completely free labs; practicals are never moved.
              </span>
            </span>
          </label>
          <label className="flex gap-2 items-start">
            <input
              type="checkbox"
              checked={options.smartRoomPreference}
              onChange={(e) =>
                setOptions((o) => ({
                  ...o,
                  smartRoomPreference: e.target.checked,
                }))
              }
            />
            <span>
              <b>D. Smart Room Preference</b>
              <br />
              <span className="text-xs text-slate-500">
                Prefer assigned room, then best-priority free room.
              </span>
            </span>
          </label>
        </div>
        <div className="text-xs text-slate-500 mt-2">
          C. Practicals always stay in eligible laboratories — always enforced,
          never overridden.
        </div>
        <Button
          variant="secondary"
          className="mt-3"
          disabled={!entries.length}
          onClick={() => {
            setEntries((prev) =>
              applyRoomAllocation(
                prev,
                rooms.items,
                batches.items,
                options,
                subjects.items,
                cfg.labReservationRules,
              ),
            );
            setDirty(true);
          }}
        >
          Re-apply room allocation to current timetable
        </Button>
      </Card>

      <div className="no-print flex flex-wrap gap-2 mb-4">
        <Button
          variant={tab === "college" ? "primary" : "secondary"}
          onClick={() => setTab("college")}
        >
          College Timetable
        </Button>
        <Button
          variant={tab === "faculty" ? "primary" : "secondary"}
          onClick={() => setTab("faculty")}
        >
          Faculty Timetable
        </Button>
        <Button
          variant={tab === "room" ? "primary" : "secondary"}
          onClick={() => setTab("room")}
        >
          Room Wise
        </Button>
        <Button
          variant={tab === "free" ? "primary" : "secondary"}
          onClick={() => setTab("free")}
        >
          Free Faculties
        </Button>
      </div>

      {tab === "college" && (
        <Card className="no-print p-4 mb-4 flex gap-3 items-end flex-wrap">
          <div className="flex flex-col gap-1 mr-2">
            <label className="text-xs font-semibold text-slate-500">
              View Mode
            </label>
            <div className="flex bg-slate-100 p-1 rounded-md border border-slate-200">
              <button
                className={`px-3 py-1 text-sm rounded-md transition-colors ${collegeViewMode === "batch" ? "bg-white shadow-sm font-semibold text-indigo-700" : "text-slate-600 hover:text-slate-900"}`}
                onClick={() => setCollegeViewMode("batch")}
              >
                Batch-wise
              </button>
              <button
                className={`px-3 py-1 text-sm rounded-md transition-colors ${collegeViewMode === "division" ? "bg-white shadow-sm font-semibold text-indigo-700" : "text-slate-600 hover:text-slate-900"}`}
                onClick={() => setCollegeViewMode("division")}
              >
                Division-wise
              </button>
            </div>
          </div>

          {collegeViewMode === "batch" ? (
            <Select
              label="Filter by batch"
              value={selectedBatch}
              onChange={(e) => setSelectedBatch(e.target.value)}
            >
              <option value="">All batches</option>
              {batches.items.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          ) : (
            <Select
              label="Filter by division"
              value={selectedDivision}
              onChange={(e) => setSelectedDivision(e.target.value)}
            >
              <option value="">All divisions</option>
              {divisionOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>
          )}

          <div className="text-xs text-slate-500">
            {entries.length} sessions
            {result ? ` • ${result.unscheduled.length} unplaced` : ""}
            {cfg.recessStart && cfg.recessEnd ? (
              <>
                {" "}
                • Recess: {cfg.recessStart}–{cfg.recessEnd}
              </>
            ) : (
              <>
                {" "}
                • <span className="text-amber-700">No recess set</span>
              </>
            )}
            {" • "}
            {cfg.morning.lectures}+{cfg.afternoon.lectures} lectures/day
          </div>
          {editMode && (
            <div className="ml-auto text-xs text-indigo-700">
              Click any cell to override • Drag sessions to relocate safely
            </div>
          )}
        </Card>
      )}

      {genError && (
        <Card className="p-4 mb-4 border-rose-200 bg-rose-50">
          <div className="font-semibold text-rose-900">Generation error</div>
          <div className="text-sm text-rose-800 mt-1">{genError}</div>
        </Card>
      )}

      {tab === "college" && health && (
        <Card className="no-print p-5 mb-4">
          <div className="flex items-center justify-between mb-3">
            <div>
              <div className="font-semibold">Timetable Health Report</div>
              <div className="text-xs text-slate-500">
                {health.totalPlaced} of {health.totalNeeded} required lectures
                placed
              </div>
            </div>
            <div
              className={`text-3xl font-bold ${health.completion === 100 ? "text-emerald-600" : health.completion >= 80 ? "text-amber-600" : "text-rose-600"}`}
            >
              {health.completion}%
            </div>
          </div>
          <div className="h-2 bg-slate-100 rounded overflow-hidden mb-4">
            <div
              className={`h-full ${health.completion === 100 ? "bg-emerald-500" : health.completion >= 80 ? "bg-amber-500" : "bg-rose-500"}`}
              style={{ width: `${health.completion}%` }}
            />
          </div>

          {health.bottlenecks.length > 0 && (
            <div className="mb-4">
              <div className="text-sm font-semibold mb-2">
                Root-cause bottlenecks
              </div>
              <table className="w-full text-xs">
                <thead className="text-slate-500">
                  <tr>
                    <th className="text-left p-1">Type</th>
                    <th className="text-left p-1">Resource</th>
                    <th className="p-1">Demand</th>
                    <th className="p-1">Capacity</th>
                    <th className="text-left p-1">Why</th>
                  </tr>
                </thead>
                <tbody>
                  {health.bottlenecks.map((b, i) => (
                    <tr key={i} className="border-t">
                      <td className="p-1">{b.kind}</td>
                      <td className="p-1 font-medium">{b.label}</td>
                      <td className="p-1 text-center text-rose-700 font-semibold">
                        {b.demand}
                      </td>
                      <td className="p-1 text-center">{b.capacity}</td>
                      <td className="p-1 text-slate-600">{b.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {health.divisionReports && health.divisionReports.length > 0 && (
            <div className="mb-4">
              <div className="text-sm font-semibold mb-2">
                Afternoon Constraint Check
              </div>
              <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-2">
                {health.divisionReports
                  .filter((d) => d.shift === "Afternoon")
                  .map((d, i) => (
                    <div
                      key={i}
                      className={`p-2 rounded border text-xs ${d.status === "Complete" ? "bg-emerald-50 border-emerald-200" : "bg-rose-50 border-rose-200"}`}
                    >
                      <div className="font-semibold">{d.divisionLabel}</div>
                      <div className="mt-1 flex justify-between">
                        <span className="text-slate-600">Afternoon:</span>
                        <span
                          className={`font-medium ${d.afternoonPlaced >= 5 ? "text-emerald-700" : "text-rose-700"}`}
                        >
                          {d.afternoonPlaced} / 5
                        </span>
                      </div>
                      {d.status === "Incomplete" && (
                        <div className="mt-1 text-rose-700">
                          {d.reasons.length > 0 ? (
                            <ul className="list-disc pl-4 mt-1">
                              {d.reasons.map((r, ri) => (
                                <li key={ri}>{r.reason}</li>
                              ))}
                            </ul>
                          ) : (
                            <span>Missing {d.missing} lecture(s)</span>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
              </div>
            </div>
          )}

          {health.suggestions.length > 0 && (
            <div>
              <div className="text-sm font-semibold mb-1">
                Recommended actions
              </div>
              <ul className="text-sm text-slate-700 space-y-1 list-disc pl-5">
                {health.suggestions.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            </div>
          )}
          {health.completion === 100 && !health.bottlenecks.length && (
            <div className="text-sm text-emerald-700">
              All required lectures were scheduled with no constraint
              violations.
            </div>
          )}
        </Card>
      )}

      {tab === "college" && whatIf && (
        <Card className="no-print p-5 mb-4">
          <div className="font-semibold mb-2">What-if Analysis</div>
          <table className="w-full text-xs">
            <thead className="text-slate-500">
              <tr>
                <th className="text-left p-1">Scenario</th>
                <th className="p-1">Placed</th>
                <th className="p-1">Completion</th>
                <th className="p-1">Change</th>
              </tr>
            </thead>
            <tbody>
              {whatIf.map((w, i) => (
                <tr key={i} className="border-t">
                  <td className="p-1">{w.label}</td>
                  <td className="p-1 text-center">
                    {w.placed}/{w.needed}
                  </td>
                  <td className="p-1 text-center font-semibold">
                    {w.completion}%
                  </td>
                  <td
                    className={`p-1 text-center font-semibold ${w.delta > 0 ? "text-emerald-700" : w.delta < 0 ? "text-rose-700" : "text-slate-400"}`}
                  >
                    {w.delta > 0 ? `+${w.delta}` : w.delta}%
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {tab === "college" && result && result.unscheduled.length > 0 && (
        <Card className="no-print p-4 mb-4 border-amber-200 bg-amber-50">
          <div className="font-semibold text-amber-900 mb-2">
            Conflict Analysis — {result.unscheduled.length} lecture(s) could not
            be placed
          </div>
          <div className="space-y-2">
            {result.unscheduled.map((u: UnscheduledItem, i) => (
              <div
                key={i}
                className="bg-white rounded border border-amber-200 p-3 text-sm"
              >
                <div className="font-semibold text-slate-800">
                  {u.subjectName} {u.isLab ? "(Lab)" : "(Theory)"} —{" "}
                  {u.divisionLabel} — {u.facultyName}
                </div>
                <ul className="mt-1 text-xs text-slate-600 list-disc pl-5">
                  {u.reasons.map((r, j) => (
                    <li key={j}>
                      {r.reason}{" "}
                      <span className="text-slate-400">
                        ({r.count} slot{r.count === 1 ? "" : "s"} blocked)
                      </span>
                    </li>
                  ))}
                </ul>
                {u.details?.length > 0 && (
                  <div className="mt-2 rounded bg-slate-50 border border-slate-200 p-2">
                    <div className="text-xs font-semibold text-slate-700 mb-1">
                      Why this happened
                    </div>
                    <ul className="text-xs text-slate-600 list-disc pl-5 space-y-0.5">
                      {u.details.map((d, k) => (
                        <li key={k}>{d}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <div className="mt-2 text-xs text-indigo-700">
                  <b>What to do:</b> {u.suggestion}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {tab === "college" && result && result.workload.length > 0 && (
        <Card className="no-print p-4 mb-4">
          <div className="font-semibold mb-2">
            Workload Check{" "}
            <span className="text-xs text-slate-500 font-normal">
              (1 credit = 1 weekly slot, sequential faculty allocation)
            </span>
          </div>
          <table className="w-full text-xs">
            <thead className="text-slate-500">
              <tr>
                <th className="text-left p-1">Subject</th>
                <th className="p-1">Expected</th>
                <th className="p-1">Scheduled</th>
                <th className="text-left p-1">Per faculty</th>
                <th className="p-1">Status</th>
              </tr>
            </thead>
            <tbody>
              {result.workload.map((w) => (
                <tr key={w.subjectId} className="border-t">
                  <td className="p-1">{w.name}</td>
                  <td className="p-1 text-center">{w.expected}</td>
                  <td className="p-1 text-center">{w.scheduled}</td>
                  <td className="p-1">
                    {w.perFaculty.map((p) => (
                      <span
                        key={p.facultyId}
                        className={`inline-block mr-2 px-1.5 py-0.5 rounded ${p.scheduled === p.expected ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"}`}
                      >
                        {p.name}: {p.scheduled}/{p.expected}
                      </span>
                    ))}
                  </td>
                  <td className="p-1 text-center">
                    {w.ok ? (
                      <span className="text-emerald-700">✓ Match</span>
                    ) : (
                      <span className="text-rose-700">
                        ✗ {w.scheduled}/{w.expected}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {tab === "college" ? (
        <div className="print-area bg-white p-6 rounded-lg border border-slate-200">
          <div className="mb-4 text-center">
            <h2 className="text-xl font-bold">
              {collegeName || "College Timetable"}
            </h2>
            <p className="text-xs text-slate-500">
              {ttName}
              {academicYear ? ` • ${academicYear}` : ""}
              {" • "}
              {getCollegeSubtitle()}
            </p>
          </div>
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr>
                <th className="border border-slate-300 bg-slate-100 p-2 w-24">
                  Time
                </th>
                {days.map((d) => (
                  <th
                    key={d}
                    className="border border-slate-300 bg-slate-100 p-2"
                  >
                    {d}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {slots.map((slot) => {
                const recess = inRecess(slot.start, slot.end);
                const startHM = toHM(slot.start),
                  endHM = toHM(slot.end);
                return (
                  <tr key={`${slot.start}-${slot.end}`}>
                    <td className="border border-slate-300 bg-slate-50 p-2 text-center font-medium">
                      {startHM}
                      <br />–<br />
                      {endHM}
                    </td>
                    {days.map((day) => {
                      if (recess) {
                        return (
                          <td
                            key={day}
                            className="border border-slate-300 bg-amber-50 text-amber-700 text-center p-2 italic"
                          >
                            Recess
                          </td>
                        );
                      }
                      const cellEntries = filtered.filter(
                        (e) =>
                          e.day === day &&
                          toMin(e.start) <= slot.start &&
                          toMin(e.end) > slot.start,
                      );
                      const cellRef: CellRef = {
                        day,
                        start: startHM,
                        end: endHM,
                      };
                      const freeInfo = getMeetingFreeFaculties(
                        faculties.items,
                        entries,
                        day,
                        slot.start,
                        slot.end,
                        {
                          onlyAvailableInWindow: freeOnlyAvailableWindow,
                          shiftFilter: freeShiftFilter,
                        },
                      );

                      return (
                        <td
                          key={day}
                          className={`border border-slate-300 p-1 align-top min-h-16 ${editMode && !cellEntries.length ? "cursor-pointer hover:bg-indigo-50" : ""}`}
                          onClick={() => {
                            if (editMode && !cellEntries.length)
                              setOverrideCell({ cell: cellRef });
                          }}
                          onDragOver={(e) => {
                            if (editMode) e.preventDefault();
                          }}
                          onDrop={() => editMode && onDropCell(cellRef)}
                        >
                          <div className="flex flex-col gap-1">
                            {cellEntries.map((e) => {
                              const subj = subjMap[e.subjectId];
                              return (
                                <div
                                  key={e.id}
                                  draggable={editMode}
                                  onDragStart={() => {
                                    dragIdRef.current = e.id;
                                  }}
                                  onClick={(ev) => {
                                    if (editMode) {
                                      ev.stopPropagation();
                                      setOverrideCell({
                                        cell: cellRef,
                                        entry: e,
                                      });
                                    }
                                  }}
                                  style={lectureCardStyle(
                                    facultyColor(
                                      facMap[e.facultyId],
                                      e.facultyId,
                                    ),
                                  )}
                                  className={`p-2 rounded border ${editMode ? "cursor-move" : ""}`}
                                >
                                  <div className="font-semibold">
                                    {subj?.name}
                                    {e.isLab && " (Lab)"}
                                  </div>
                                  <div className="opacity-80">
                                    {facMap[e.facultyId]?.name}
                                  </div>
                                  <div className="opacity-70">
                                    <span className="font-medium text-indigo-700">
                                      {batchMap[e.batchId]?.name}
                                    </span>
                                    {e.divisionName
                                      ? ` • ${e.divisionName}`
                                      : ""}
                                    {e.subGroup ? ` • ${e.subGroup}` : ""}
                                    {` • ${roomMap[e.roomId]?.name || "—"}`}
                                    {e.temporaryRoom && <TempRoomBadge />}
                                  </div>
                                </div>
                              );
                            })}
                            {editMode && !!cellEntries.length && (
                              <button
                                type="button"
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  setOverrideCell({ cell: cellRef });
                                }}
                                className="w-full rounded border border-dashed border-indigo-300 text-indigo-600 hover:bg-indigo-50 text-[11px] py-0.5"
                              >
                                + Add Lecture
                              </button>
                            )}
                            {faculties.items.length > 0 && (
                              <button
                                type="button"
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  setInspectFreeSlot({
                                    day,
                                    startMin: slot.start,
                                    endMin: slot.end,
                                  });
                                }}
                                title="Click to see free faculties in this slot (for meetings / office work)"
                                className="no-print mt-0.5 self-end rounded bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800 transition-colors"
                              >
                                {freeInfo.freeCount} free
                              </button>
                            )}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : tab === "faculty" ? (
        <FacultyTimetable
          facultyId={facultyId}
          setFacultyId={setFacultyId}
          faculties={faculties.items}
          entries={facultyEntries}
          subjMap={subjMap}
          roomMap={roomMap}
          batchMap={batchMap}
          days={days}
          slots={slots}
          inRecess={inRecess}
          collegeName={collegeName}
          ttName={ttName}
          academicYear={academicYear}
        />
      ) : tab === "room" ? (
        <RoomTimetable
          roomId={viewRoomId}
          setRoomId={setViewRoomId}
          rooms={rooms.items}
          entries={entries}
          subjMap={subjMap}
          facMap={facMap}
          batchMap={batchMap}
          days={days}
          slots={slots}
          inRecess={inRecess}
          collegeName={collegeName}
          ttName={ttName}
          academicYear={academicYear}
        />
      ) : (
        <FreeFacultiesTimetable
          faculties={faculties.items}
          entries={entries}
          days={days}
          slots={slots}
          inRecess={inRecess}
          shiftFilter={freeShiftFilter}
          setShiftFilter={setFreeShiftFilter}
          onlyAvailableWindow={freeOnlyAvailableWindow}
          setOnlyAvailableWindow={setFreeOnlyAvailableWindow}
          onInspectSlot={(day: Day, startMin: number, endMin: number) =>
            setInspectFreeSlot({ day, startMin, endMin })
          }
          collegeName={collegeName}
          ttName={ttName}
          academicYear={academicYear}
        />
      )}

      {inspectedFreeInfo && (
        <Modal
          open
          onClose={() => setInspectFreeSlot(null)}
          title={`Free Faculties — ${inspectedFreeInfo.day} (${inspectedFreeInfo.start}–${inspectedFreeInfo.end})`}
          size="lg"
          footer={
            <Button onClick={() => setInspectFreeSlot(null)}>Close</Button>
          }
        >
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 border p-3">
              <div className="text-xs text-slate-600">
                Showing faculties for meetings / office work
                {freeShiftFilter
                  ? ` • Shift: ${freeShiftFilter}`
                  : " • All shifts"}
                {freeOnlyAvailableWindow
                  ? " • Within availability window"
                  : " • All faculties"}
              </div>
              <span className="rounded-full bg-emerald-100 text-emerald-800 px-2.5 py-0.5 text-xs font-semibold">
                {inspectedFreeInfo.freeCount} /{" "}
                {inspectedFreeInfo.totalFaculties} Free
              </span>
            </div>

            <div>
              <div className="font-semibold text-emerald-800 mb-2">
                Free Faculties ({inspectedFreeInfo.freeFaculties.length})
              </div>
              {inspectedFreeInfo.freeFaculties.length ? (
                <div className="grid sm:grid-cols-2 gap-2">
                  {inspectedFreeInfo.freeFaculties.map((f) => (
                    <div
                      key={f.id}
                      className="flex items-center justify-between rounded border border-emerald-200 bg-emerald-50/60 px-3 py-2"
                    >
                      <span className="font-medium text-slate-800">
                        {f.name}
                      </span>
                      <span className="text-[11px] rounded-full bg-white border px-2 py-0.5 text-slate-600">
                        {f.shift}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-xs text-slate-500 italic">
                  No faculties are free in this slot.
                </div>
              )}
            </div>

            <div>
              <div className="font-semibold text-slate-700 mb-2">
                Engaged in Lecture / Lab (
                {inspectedFreeInfo.busyFaculties.length})
              </div>
              {inspectedFreeInfo.busyFaculties.length ? (
                <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                  {inspectedFreeInfo.busyFaculties.map(({ faculty, entry }) => (
                    <div
                      key={faculty.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded border bg-slate-50 px-3 py-1.5 text-xs"
                    >
                      <span className="font-medium text-slate-800">
                        {faculty.name}
                      </span>
                      <span className="text-slate-600">
                        {subjMap[entry.subjectId]?.name || "Lecture"}
                        {entry.isLab ? " (Lab)" : ""} •{" "}
                        {batchMap[entry.batchId]?.name || ""}
                        {entry.divisionName
                          ? ` ${entry.divisionName}`
                          : ""} • {roomMap[entry.roomId]?.name || "—"}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-xs text-slate-500 italic">
                  No faculties are engaged in this slot.
                </div>
              )}
            </div>
          </div>
        </Modal>
      )}

      {overrideCell && (
        <OverrideModal
          key={
            (overrideCell.entry?.id || "new") +
            overrideCell.cell.day +
            overrideCell.cell.start
          }
          cell={overrideCell.cell}
          entry={overrideCell.entry}
          defaultDivision={
            collegeViewMode === "division" ? selectedDivision : ""
          }
          subjects={subjects.items}
          faculties={faculties.items}
          rooms={rooms.items}
          batches={batches.items}
          allEntries={entries}
          onClose={() => setOverrideCell(null)}
          onApply={applyOverride}
        />
      )}

      {dropConflict && (
        <Modal
          open
          onClose={() => setDropConflict(null)}
          title="Conflict detected"
          footer={
            <>
              <Button variant="secondary" onClick={() => setDropConflict(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                disabled={!dropConflict.forceAllowed}
                onClick={() => {
                  performMove(dropConflict.entryId, dropConflict.cell);
                  setDropConflict(null);
                }}
              >
                Force Move
              </Button>
            </>
          }
        >
          <div className="space-y-2 text-sm">
            <p className="text-slate-600">
              This move breaks the following rules:
            </p>
            <ul className="list-disc pl-5 space-y-1">
              {dropConflict.checks.map((c) => (
                <li
                  key={c.label}
                  className={
                    c.state === "warn" ? "text-amber-700" : "text-red-700"
                  }
                >
                  <b>{c.label}:</b> {c.message}
                </li>
              ))}
            </ul>
            {!dropConflict.forceAllowed && (
              <p className="text-xs text-red-600 font-semibold mt-2">
                Hard conflicts cannot be force-saved.
              </p>
            )}
          </div>
        </Modal>
      )}
    </AppShell>
  );
}

type ShiftFilter = "" | "Morning" | "Afternoon";

interface FreeFacultiesTimetableProps {
  faculties: Faculty[];
  entries: TimetableEntry[];
  days: Day[];
  slots: SlotDef[];
  inRecess: (start: number, end: number) => boolean;
  shiftFilter: ShiftFilter;
  setShiftFilter: Dispatch<SetStateAction<ShiftFilter>>;
  onlyAvailableWindow: boolean;
  setOnlyAvailableWindow: (value: boolean) => void;
  onInspectSlot: (day: Day, startMin: number, endMin: number) => void;
  collegeName: string;
  ttName: string;
  academicYear: string;
}

function FreeFacultiesTimetable({
  faculties,
  entries,
  days,
  slots,
  inRecess,
  shiftFilter,
  setShiftFilter,
  onlyAvailableWindow,
  setOnlyAvailableWindow,
  onInspectSlot,
  collegeName,
  ttName,
  academicYear,
}: FreeFacultiesTimetableProps) {
  const buildFreeExportData = (): FreeFacultyExportInput => ({
    collegeName: collegeName || "College Timetable",
    timetableName: ttName || "Main Timetable",
    academicYear: academicYear || "",
    shiftLabel: shiftFilter ? `${shiftFilter} Shift` : "All Shifts",
    windowNote: onlyAvailableWindow
      ? "Within availability window"
      : "All faculties",
    days,
    filenameBase: `free-faculties-${(ttName || "timetable").replace(/\s+/g, "-").toLowerCase()}`,
    rows: slots.map((slot) => {
      const recess = inRecess(slot.start, slot.end);
      return {
        timeLabel: `${toHM(slot.start)}–${toHM(slot.end)}`,
        cells: days.map((day: Day) => {
          if (recess) {
            return {
              day,
              isRecess: true,
              freeCount: 0,
              totalFaculties: 0,
              freeNames: [],
            };
          }
          const info = getMeetingFreeFaculties(
            faculties,
            entries,
            day,
            slot.start,
            slot.end,
            { onlyAvailableInWindow: onlyAvailableWindow, shiftFilter },
          );
          return {
            day,
            isRecess: false,
            freeCount: info.freeCount,
            totalFaculties: info.totalFaculties,
            freeNames: info.freeFaculties.map((f) => f.name),
          };
        }),
      };
    }),
  });

  return (
    <>
      <Card className="no-print p-4 mb-4 flex gap-4 items-end flex-wrap justify-between">
        <div className="flex gap-4 items-end flex-wrap">
          <Select
            label="Filter by shift"
            value={shiftFilter}
            onChange={(e) => setShiftFilter(e.target.value as ShiftFilter)}
          >
            <option value="">All shifts</option>
            <option value="Morning">Morning</option>
            <option value="Afternoon">Afternoon</option>
          </Select>
          <label className="flex items-center gap-2 text-sm pb-2 cursor-pointer">
            <input
              type="checkbox"
              className="accent-emerald-600"
              checked={onlyAvailableWindow}
              onChange={(e) => setOnlyAvailableWindow(e.target.checked)}
            />
            Only faculties within their availability window
          </label>
        </div>

        <div className="flex gap-2 pb-1">
          <Button
            variant="secondary"
            disabled={!faculties.length || !slots.length}
            onClick={() => downloadFreeFacultiesImage(buildFreeExportData())}
          >
            Download Image (PNG)
          </Button>
          <Button
            disabled={!faculties.length || !slots.length}
            onClick={() => downloadFreeFacultiesPdf(buildFreeExportData())}
          >
            Download PDF
          </Button>
        </div>
      </Card>

      <div className="print-area bg-white p-6 rounded-lg border border-slate-200">
        <div className="mb-4 text-center">
          <h2 className="text-xl font-bold">
            {collegeName || "College Timetable"}
          </h2>
          <p className="text-xs text-slate-500">
            Free Faculties Overview • {ttName}
            {academicYear ? ` • ${academicYear}` : ""}
            {shiftFilter ? ` • ${shiftFilter} Shift` : " • All Shifts"}
          </p>
        </div>

        <table className="w-full border-collapse text-xs">
          <thead>
            <tr>
              <th className="border border-slate-300 bg-slate-100 p-2 w-24">
                Time
              </th>
              {days.map((d: Day) => (
                <th
                  key={d}
                  className="border border-slate-300 bg-slate-100 p-2"
                >
                  {d}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {slots.map((slot) => {
              const recess = inRecess(slot.start, slot.end);
              return (
                <tr key={`${slot.start}-${slot.end}`}>
                  <td className="border border-slate-300 bg-slate-50 p-2 text-center font-medium">
                    {toHM(slot.start)}
                    <br />–<br />
                    {toHM(slot.end)}
                  </td>
                  {days.map((day: Day) => {
                    if (recess) {
                      return (
                        <td
                          key={day}
                          className="border border-slate-300 bg-amber-50 text-amber-700 text-center p-2 italic"
                        >
                          Recess
                        </td>
                      );
                    }
                    const info = getMeetingFreeFaculties(
                      faculties,
                      entries,
                      day,
                      slot.start,
                      slot.end,
                      {
                        onlyAvailableInWindow: onlyAvailableWindow,
                        shiftFilter,
                      },
                    );

                    return (
                      <td
                        key={day}
                        onClick={() => onInspectSlot(day, slot.start, slot.end)}
                        className="border border-slate-300 p-1.5 align-top cursor-pointer hover:bg-emerald-50/50 transition-colors"
                      >
                        <div className="flex items-center justify-between mb-1">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                              info.freeCount > 0
                                ? "bg-emerald-100 text-emerald-800"
                                : "bg-rose-100 text-rose-700"
                            }`}
                          >
                            {info.freeCount} / {info.totalFaculties} Free
                          </span>
                        </div>
                        {info.freeFaculties.length > 0 ? (
                          <div className="flex flex-wrap gap-1">
                            {info.freeFaculties.map((f) => (
                              <span
                                key={f.id}
                                className="rounded bg-slate-100 border border-slate-200 px-1.5 py-0.5 text-[10px] text-slate-700"
                              >
                                {f.name}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <div className="text-[10px] text-slate-400 italic">
                            None free
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

interface RoomTimetableProps {
  roomId: string;
  setRoomId: (value: string) => void;
  rooms: Room[];
  entries: TimetableEntry[];
  subjMap: Record<string, Subject>;
  facMap: Record<string, Faculty>;
  batchMap: Record<string, Batch>;
  days: Day[];
  slots: SlotDef[];
  inRecess: (start: number, end: number) => boolean;
  collegeName: string;
  ttName: string;
  academicYear: string;
}

function RoomTimetable({
  roomId,
  setRoomId,
  rooms,
  entries,
  subjMap,
  facMap,
  batchMap,
  days,
  slots,
  inRecess,
  collegeName,
  ttName,
  academicYear,
}: RoomTimetableProps) {
  const shown = roomId ? rooms.filter((r) => r.id === roomId) : rooms;
  return (
    <>
      <Card className="no-print p-4 mb-4 flex gap-3 items-end flex-wrap">
        <Select
          label="Room / Lab"
          value={roomId}
          onChange={(e) => setRoomId(e.target.value)}
        >
          <option value="">All rooms and labs</option>
          {rooms.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name} ({r.type})
            </option>
          ))}
        </Select>
        <div className="text-xs text-slate-500">
          Occupied periods show the class; every other period is marked{" "}
          <b className="text-emerald-700">FREE</b>.
        </div>
      </Card>

      <div className="print-area bg-white p-6 rounded-lg border border-slate-200">
        <div className="mb-4 text-center">
          <h2 className="text-xl font-bold">
            {collegeName || "College Timetable"}
          </h2>
          <p className="text-xs text-slate-500">
            Room-wise Timetable • {ttName}
            {academicYear ? ` • ${academicYear}` : ""}
          </p>
        </div>

        {!shown.length && (
          <div className="text-center text-sm text-slate-400 py-8">
            No rooms configured yet.
          </div>
        )}

        {shown.map((room) => {
          const mine = entries.filter((e) => e.roomId === room.id);
          const total = mine.length;
          return (
            <div key={room.id} className="mb-8 break-inside-avoid">
              <div className="flex items-baseline gap-2 mb-2">
                <h3 className="font-semibold">{room.name}</h3>
                <span className="text-xs text-slate-500">
                  {room.type} • {total} occupied period(s)
                </span>
              </div>
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr>
                    <th className="border border-slate-300 bg-slate-100 p-2 w-24">
                      Time
                    </th>
                    {days.map((d) => (
                      <th
                        key={d}
                        className="border border-slate-300 bg-slate-100 p-2"
                      >
                        {d}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {slots.map((slot) => {
                    const recess = inRecess(slot.start, slot.end);
                    return (
                      <tr key={slot.start}>
                        <td className="border border-slate-300 bg-slate-50 p-2 text-center font-medium">
                          {toHM(slot.start)}
                          <br />–<br />
                          {toHM(slot.end)}
                        </td>
                        {days.map((day) => {
                          if (recess)
                            return (
                              <td
                                key={day}
                                className="border border-slate-300 bg-amber-50 text-amber-700 text-center p-2 italic"
                              >
                                Recess
                              </td>
                            );
                          const cell = mine.filter(
                            (e) =>
                              e.day === day &&
                              toMin(e.start) <= slot.start &&
                              toMin(e.end) > slot.start,
                          );
                          if (!cell.length) {
                            return (
                              <td
                                key={day}
                                className="border border-slate-300 bg-emerald-50 text-emerald-700 text-center p-2 font-medium"
                              >
                                FREE
                              </td>
                            );
                          }
                          return (
                            <td
                              key={day}
                              className="border border-slate-300 p-1 align-top"
                            >
                              {cell.map((e) => (
                                <div
                                  key={e.id}
                                  className="p-2 rounded border mb-1"
                                  style={lectureCardStyle(
                                    facultyColor(
                                      facMap[e.facultyId],
                                      e.facultyId,
                                    ),
                                  )}
                                >
                                  <div className="font-semibold">
                                    {subjMap[e.subjectId]?.name}
                                    {e.isLab && " (Lab)"}
                                  </div>
                                  <div className="opacity-80">
                                    {facMap[e.facultyId]?.name}
                                  </div>
                                  <div className="opacity-70">
                                    {batchMap[e.batchId]?.name}
                                    {e.divisionName
                                      ? ` • ${e.divisionName}`
                                      : ""}
                                    {e.subGroup ? ` • ${e.subGroup}` : ""}
                                    {e.temporaryRoom && <TempRoomBadge />}
                                  </div>
                                </div>
                              ))}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          );
        })}
      </div>
    </>
  );
}

interface FacultyTimetableProps {
  facultyId: string;
  setFacultyId: (value: string) => void;
  faculties: Faculty[];
  entries: TimetableEntry[];
  subjMap: Record<string, Subject>;
  roomMap: Record<string, Room>;
  batchMap: Record<string, Batch>;
  days: Day[];
  slots: SlotDef[];
  inRecess: (start: number, end: number) => boolean;
  collegeName: string;
  ttName: string;
  academicYear: string;
}

function FacultyTimetable({
  facultyId,
  setFacultyId,
  faculties,
  entries,
  subjMap,
  roomMap,
  batchMap,
  days,
  slots,
  inRecess,
  collegeName,
  ttName,
  academicYear,
}: FacultyTimetableProps) {
  return (
    <>
      <Card className="no-print p-4 mb-4 flex gap-3 items-end flex-wrap">
        <Select
          label="Faculty"
          value={facultyId}
          onChange={(e) => setFacultyId(e.target.value)}
        >
          <option value="">All faculties</option>
          {faculties.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </Select>
        <div className="text-xs text-slate-500">{entries.length} sessions</div>
      </Card>

      <div className="print-area bg-white p-6 rounded-lg border border-slate-200">
        <div className="mb-4 text-center">
          <h2 className="text-xl font-bold">
            {collegeName || "College Timetable"}
          </h2>
          <p className="text-xs text-slate-500">
            Faculty Timetable —{" "}
            {facultyId
              ? faculties.find((f) => f.id === facultyId)?.name
              : "All faculties"}
            {" • "}
            {ttName}
            {academicYear ? ` • ${academicYear}` : ""}
          </p>
        </div>

        <table className="w-full border-collapse text-xs mb-6">
          <thead>
            <tr>
              <th className="border border-slate-300 bg-slate-100 p-2 w-24">
                Time
              </th>
              {days.map((d) => (
                <th
                  key={d}
                  className="border border-slate-300 bg-slate-100 p-2"
                >
                  {d}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {slots.map((slot) => {
              const recess = inRecess(slot.start, slot.end);
              return (
                <tr key={slot.start}>
                  <td className="border border-slate-300 bg-slate-50 p-2 text-center font-medium">
                    {toHM(slot.start)}
                    <br />–<br />
                    {toHM(slot.end)}
                  </td>
                  {days.map((day) => {
                    if (recess)
                      return (
                        <td
                          key={day}
                          className="border border-slate-300 bg-amber-50 text-amber-700 text-center p-2 italic"
                        >
                          Recess
                        </td>
                      );
                    const cellEntries = entries.filter(
                      (e) =>
                        e.day === day &&
                        toMin(e.start) <= slot.start &&
                        toMin(e.end) > slot.start,
                    );
                    return (
                      <td
                        key={day}
                        className="border border-slate-300 p-1 align-top h-16"
                      >
                        {cellEntries.map((e) => (
                          <div
                            key={e.id}
                            className="p-2 rounded border mb-1"
                            style={lectureCardStyle(
                              facultyColor(
                                faculties.find((f) => f.id === e.facultyId),
                                e.facultyId,
                              ),
                            )}
                          >
                            <div className="font-semibold">
                              {subjMap[e.subjectId]?.name}
                              {e.isLab && " (Lab)"}
                            </div>
                            <div className="opacity-70">
                              {batchMap[e.batchId]?.name}
                              {e.divisionName
                                ? ` • ${e.divisionName}`
                                : ""} • {roomMap[e.roomId]?.name || "—"}
                              {e.temporaryRoom && <TempRoomBadge />}
                            </div>
                          </div>
                        ))}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

interface OverrideModalProps {
  cell: CellRef;
  entry?: TimetableEntry;
  defaultDivision: string;
  subjects: Subject[];
  faculties: Faculty[];
  rooms: Room[];
  batches: Batch[];
  allEntries: TimetableEntry[];
  onClose: () => void;
  onApply: (
    patch: Partial<TimetableEntry> & { delete?: boolean; create?: boolean },
  ) => void;
}

function OverrideModal({
  cell,
  entry,
  defaultDivision,
  subjects,
  faculties,
  rooms,
  batches,
  allEntries,
  onClose,
  onApply,
}: OverrideModalProps) {
  const [defaultBatchId, defaultDivName] = (defaultDivision || "").split("|");

  const [subjectId, setSubjectId] = useState(entry?.subjectId || "");
  const [facultyId, setFacultyId] = useState(entry?.facultyId || "");
  const [roomId, setRoomId] = useState(entry?.roomId || "");
  const [divisionName, setDivisionName] = useState(
    entry?.divisionName ?? defaultDivName ?? "",
  );
  const [subGroup, setSubGroup] = useState(entry?.subGroup ?? "");
  const [isLab, setIsLab] = useState(entry?.isLab || false);
  const [forceWarn, setForceWarn] = useState<CheckResult[]>([]);
  const [forceAllowed, setForceAllowed] = useState(false);

  const selectedSubj = subjects.find((s) => s.id === subjectId);
  const activeBatchId =
    selectedSubj?.batchId || entry?.batchId || defaultBatchId || "";
  const activeBatch = batches.find((b) => b.id === activeBatchId);
  const availableDivisions = activeBatch?.divisions || [];

  const availableGroups: string[] = Array.from(
    new Set([
      ...(activeBatch?.divisions || []).flatMap(
        (division) => division.courses || [],
      ),
      selectedSubj?.subGroup || "",
      ...(selectedSubj?.assignments?.map((assignment) => assignment.group) ||
        []),
    ]),
  )
    .map((group) => group.trim())
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));

  const clearWarnings = () => {
    if (forceWarn.length) {
      setForceWarn([]);
      setForceAllowed(false);
    }
  };

  const handleSubjectChange = (nextSubjId: string) => {
    setSubjectId(nextSubjId);
    clearWarnings();
    const nextSubj = subjects.find((s) => s.id === nextSubjId);
    if (!nextSubj) return;
    const nextBatch = batches.find((b) => b.id === nextSubj.batchId);
    const nextDivs = nextBatch?.divisions || [];
    if (nextDivs.length > 0 && !nextDivs.some((d) => d.name === divisionName)) {
      setDivisionName(nextDivs.length === 1 ? nextDivs[0].name : "");
    } else if (nextDivs.length === 0) {
      setDivisionName("");
    }
  };

  const checkConflicts = (): CheckResult[] => {
    const draft = {
      subjectId,
      facultyId,
      roomId,
      isLab,
      batchId: selectedSubj?.batchId || entry?.batchId || "",
      divisionName: divisionName || selectedSubj?.divisionName || "",
      subGroup: subGroup || "",
    };
    const slot = {
      day: cell.day,
      start: toMin(cell.start),
      end: toMin(cell.end),
    };
    const data = { subjects, faculties, rooms, batches };
    return validateDraft(data, allEntries, draft, slot, entry?.id);
  };

  const missingRequired =
    !subjectId ||
    !facultyId ||
    !roomId ||
    (availableDivisions.length > 0 && !divisionName);

  const trySave = () => {
    if (missingRequired) return;
    const checks = checkConflicts();
    const warns = warningChecks(checks);
    const blocks = blockingChecks(checks);

    if (blocks.length > 0) {
      setForceWarn(checks);
      setForceAllowed(false);
      return;
    }
    if (warns.length > 0 && forceWarn.length === 0) {
      setForceWarn(checks);
      setForceAllowed(true);
      return;
    }

    const payload = {
      subjectId,
      facultyId,
      roomId,
      divisionName,
      subGroup,
      isLab,
    };
    if (entry) onApply(payload);
    else onApply({ create: true, ...payload });
  };

  const batchNameById = Object.fromEntries(batches.map((b) => [b.id, b.name]));

  return (
    <Modal
      open
      onClose={onClose}
      title={`Manual Override — ${cell.day} ${cell.start}–${cell.end}`}
      size="lg"
      footer={
        <>
          {entry && (
            <Button variant="danger" onClick={() => onApply({ delete: true })}>
              Delete Session
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={
              missingRequired || (forceWarn.length > 0 && !forceAllowed)
            }
            onClick={trySave}
          >
            {forceWarn.length
              ? "Force Save"
              : entry
                ? "Save Changes"
                : "Create Session"}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-3">
        <Select
          label="Subject"
          value={subjectId}
          onChange={(e) => handleSubjectChange(e.target.value)}
        >
          <option value="">Select…</option>
          {subjects.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
              {batchNameById[s.batchId] ? ` (${batchNameById[s.batchId]})` : ""}
            </option>
          ))}
        </Select>
        <Select
          label="Faculty"
          value={facultyId}
          onChange={(e) => {
            setFacultyId(e.target.value);
            clearWarnings();
          }}
        >
          <option value="">Select…</option>
          {faculties.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name} ({f.shift})
            </option>
          ))}
        </Select>
        <Select
          label="Division"
          value={divisionName}
          onChange={(e) => {
            setDivisionName(e.target.value);
            clearWarnings();
          }}
        >
          <option value="">
            {availableDivisions.length ? "Select division…" : "No divisions"}
          </option>
          {availableDivisions.map((d) => (
            <option key={d.name} value={d.name}>
              {d.name}
            </option>
          ))}
        </Select>
        <Select
          label="Group / Scope"
          value={subGroup}
          onChange={(e) => {
            setSubGroup(e.target.value);
            clearWarnings();
          }}
        >
          <option value="">Entire Division</option>
          {availableGroups.map((g) => (
            <option key={g} value={g}>
              {g}
            </option>
          ))}
        </Select>
        <Select
          label="Room"
          value={roomId}
          onChange={(e) => {
            setRoomId(e.target.value);
            clearWarnings();
          }}
        >
          <option value="">Select…</option>
          {rooms.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name} ({r.type})
            </option>
          ))}
        </Select>
        <label className="flex items-center gap-2 text-sm self-end pb-2">
          <input
            type="checkbox"
            checked={isLab}
            onChange={(e) => {
              setIsLab(e.target.checked);
              clearWarnings();
            }}
          />
          Practical / Lab session
        </label>
      </div>
      {forceWarn.length > 0 && (
        <div
          className={`mt-4 p-3 rounded border text-sm ${forceAllowed ? "bg-amber-50 border-amber-200 text-amber-800" : "bg-rose-50 border-rose-200 text-rose-800"}`}
        >
          <div className="font-semibold mb-1">Conflicts detected</div>
          <ul className="list-disc pl-5">
            {forceWarn.map((w, i) => (
              <li key={i}>
                <b>{w.label}:</b> {w.message}
              </li>
            ))}
          </ul>
          {forceAllowed ? (
            <div className="mt-2 text-xs font-semibold">
              Press Force Save to override warnings.
            </div>
          ) : (
            <div className="mt-2 text-xs font-semibold">
              Hard conflicts cannot be force-saved. Fix the conflicts to
              continue.
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
