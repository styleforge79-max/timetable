import { createFileRoute } from "@tanstack/react-router";
import { Fragment, useCallback, useMemo, useState } from "react";
import { AppShell } from "../components/AppShell";
import {
  PageHeader,
  Card,
  Button,
  TextField,
  Select,
  Modal,
} from "../components/ui-kit";
import { useCollection } from "../lib/useCollection";
import { useSingleDoc } from "../lib/useSingleDoc";
import type {
  Batch,
  CustomSlot,
  Day,
  Faculty,
  Room,
  SavedTimetable,
  Settings,
  ShiftSlotType,
  Subject,
  TimetableEntry,
  TimingMode,
} from "../lib/types";
import { DEFAULT_SETTINGS } from "../lib/types";
import {
  DEFAULT_CUSTOM_SLOTS,
  normalizeSettings,
  slotsForShift,
  sortCustomSlots,
  toHM,
  toMin,
  validateCustomSlots,
  type SlotDef,
} from "../lib/scheduler";
import {
  buildSessionSlots,
  GENERAL_PROXY_SUBJECT_ID,
  generateSpecialDay,
  isGeneralProxySubject,
  type FacultyDayConfig,
  type FacultyDayMode,
  type SpecialDayEntryMeta,
  type SpecialDaySkip,
} from "../lib/specialDayEngine";
import { UNSUPERVISED_FACULTY_ID } from "../lib/manualEngine";
import { type ExportMeta } from "../lib/exporters";
import {
  exportSpecialDayExcel,
  exportSpecialDayPdf,
  type SpecialExportScope,
} from "../lib/specialDayExport";

export const Route = createFileRoute("/special-day")({
  head: () => ({
    meta: [
      { title: "Special Day Timetable — College Timetable" },
      {
        name: "description",
        content:
          "Generate a one-day exam or event timetable with custom faculty time windows, blocked rooms/labs, and general proxy support.",
      },
      {
        property: "og:title",
        content: "Special Day Timetable — College Timetable",
      },
      {
        property: "og:description",
        content:
          "Flexible one-day timetable generator for exams, practicals, and college events.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: SpecialDayPage,
});

const DAY_OF: Day[] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const todayISO = () => new Date().toISOString().slice(0, 10);
const dayFromISO = (iso: string): Day => {
  const d = new Date(`${iso}T00:00:00`);
  return DAY_OF[Number.isNaN(d.getTime()) ? 1 : d.getDay()] || "Mon";
};

const TAG_STYLE: Record<SpecialDayEntryMeta["tag"], string> = {
  Regular: "bg-emerald-100 text-emerald-800",
  "Class Proxy": "bg-sky-100 text-sky-800",
  "General Proxy": "bg-amber-100 text-amber-800",
  Clubbed: "bg-purple-100 text-purple-800",
  "Unsupervised Lab": "bg-rose-100 text-rose-800",
};

function SpecialDayPage() {
  const subjects = useCollection<Subject>("subjects");
  const faculties = useCollection<Faculty>("faculties");
  const rooms = useCollection<Room>("rooms");
  const batches = useCollection<Batch>("batches");
  const specials = useCollection<SavedTimetable>("specialTimetables");
  const settingsDoc = useSingleDoc<Settings>("settings", DEFAULT_SETTINGS);
  const cfg = useMemo(
    () => normalizeSettings(settingsDoc.doc as Partial<Settings>),
    [settingsDoc.doc],
  );

  const [date, setDate] = useState(todayISO());
  const day = dayFromISO(date);
  const [ttName, setTtName] = useState("Special Day Timetable");

  // Timing Mode: Auto (equal split) vs Manual (Dashboard-style custom slots)
  const [timingMode, setTimingMode] = useState<TimingMode>("auto");
  const [customSlots, setCustomSlots] = useState<CustomSlot[]>(() =>
    DEFAULT_CUSTOM_SLOTS.map((s) => ({ ...s, shifts: [...s.shifts] })),
  );

  // Auto session timings & optional breaks
  const [mStart, setMStart] = useState("08:00");
  const [mEnd, setMEnd] = useState("11:00");
  const [mCount, setMCount] = useState(3);
  const [mBreakAfter, setMBreakAfter] = useState(0);
  const [mBreakMins, setMBreakMins] = useState(0);

  const [aStart, setAStart] = useState("13:00");
  const [aEnd, setAEnd] = useState("15:00");
  const [aCount, setACount] = useState(0);
  const [aBreakAfter, setABreakAfter] = useState(0);
  const [aBreakMins, setABreakMins] = useState(0);

  const applyFullDayPreset = () => {
    setTimingMode("auto");
    setMStart("08:00");
    setMEnd("13:05");
    setMCount(5);
    setMBreakAfter(2);
    setMBreakMins(30);
    setAStart("10:20");
    setAEnd("15:25");
    setACount(5);
    setABreakAfter(3);
    setABreakMins(30);
  };

  const loadFromDashboard = () => {
    if (
      cfg.timingMode === "manual" &&
      cfg.customSlots &&
      cfg.customSlots.length > 0
    ) {
      setCustomSlots(
        sortCustomSlots(cfg.customSlots).map((s) => ({
          ...s,
          shifts: [...s.shifts],
        })),
      );
    } else {
      const mList = slotsForShift(cfg, "Morning");
      const aList = slotsForShift(cfg, "Afternoon");
      const merged = new Map<string, CustomSlot>();
      for (const s of mList) {
        const key = `${s.start}-${s.end}`;
        merged.set(key, {
          id: `dash-${key}`,
          start: toHM(s.start),
          end: toHM(s.end),
          shifts: ["Morning"],
        });
      }
      for (const s of aList) {
        const key = `${s.start}-${s.end}`;
        const existing = merged.get(key);
        if (existing) {
          if (!existing.shifts.includes("Afternoon"))
            existing.shifts.push("Afternoon");
        } else {
          merged.set(key, {
            id: `dash-${key}`,
            start: toHM(s.start),
            end: toHM(s.end),
            shifts: ["Afternoon"],
          });
        }
      }
      const next = sortCustomSlots([...merged.values()]);
      setCustomSlots(
        next.length
          ? next
          : DEFAULT_CUSTOM_SLOTS.map((s) => ({ ...s, shifts: [...s.shifts] })),
      );
    }
    setTimingMode("manual");
    setStatus(
      "Dashboard timings loaded into Manual slots — edit or remove any lecture as needed.",
    );
  };

  const addCustomSlot = () => {
    const sorted = sortCustomSlots(customSlots);
    const last = sorted[sorted.length - 1];
    const startMin = last ? toMin(last.end) : toMin("08:00");
    const endMin = startMin + 55;
    setCustomSlots((prev) => [
      ...prev,
      {
        id: `sp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        start: toHM(startMin),
        end: toHM(endMin),
        shifts: ["Morning"],
      },
    ]);
  };

  const updateCustomSlot = (id: string, patch: Partial<CustomSlot>) => {
    setCustomSlots((prev) =>
      prev.map((s) => (s.id === id ? { ...s, ...patch } : s)),
    );
  };

  const toggleCustomSlotShift = (id: string, shift: ShiftSlotType) => {
    setCustomSlots((prev) =>
      prev.map((s) => {
        if (s.id !== id) return s;
        const has = s.shifts.includes(shift);
        return {
          ...s,
          shifts: has
            ? s.shifts.filter((x) => x !== shift)
            : [...s.shifts, shift],
        };
      }),
    );
  };

  const removeCustomSlot = (id: string) => {
    setCustomSlots((prev) => prev.filter((s) => s.id !== id));
  };

  const manualSlotError = useMemo(
    () => (timingMode === "manual" ? validateCustomSlots(customSlots) : null),
    [timingMode, customSlots],
  );

  // Proxies stay opt-in; date/day and room policies are independent controls.
  const [bifurcateGroups, setBifurcateGroups] = useState(true);
  const [allowClassProxy, setAllowClassProxy] = useState(false);
  const [allowGeneralProxy, setAllowGeneralProxy] = useState(false);
  const [allowClubbing, setAllowClubbing] = useState(false);
  const [respectRegularShiftWindows, setRespectRegularShiftWindows] =
    useState(false);
  const [respectDivisionWindows, setRespectDivisionWindows] = useState(true);
  const [allowTheoryInFreeLabs, setAllowTheoryInFreeLabs] = useState(true);
  const [allowUnsupervisedLab, setAllowUnsupervisedLab] = useState(false);
  const [maxPerFaculty, setMaxPerFaculty] = useState(0);

  // Selections
  const [selClasses, setSelClasses] = useState<string[]>([]);
  const [facultySchedule, setFacultySchedule] = useState<
    Record<string, FacultyDayConfig>
  >({});
  const [blockedRooms, setBlockedRooms] = useState<string[]>([]);

  // Output & editing
  const [entries, setEntries] = useState<TimetableEntry[] | null>(null);
  const [entryMeta, setEntryMeta] = useState<
    Record<string, SpecialDayEntryMeta>
  >({});
  const [skipped, setSkipped] = useState<SpecialDaySkip[]>([]);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [exportScope, setExportScope] = useState<SpecialExportScope>("all");

  // Click-to-edit modal
  const [editModal, setEditModal] = useState<{
    entry?: TimetableEntry;
    slot: SlotDef;
    batchId: string;
    divisionName: string;
  } | null>(null);
  const [editSubj, setEditSubj] = useState("");
  const [editFac, setEditFac] = useState("");
  const [editRoom, setEditRoom] = useState("");
  const [editSubGroup, setEditSubGroup] = useState("");
  const [editIsLab, setEditIsLab] = useState(false);

  const classOptions = useMemo(
    () =>
      batches.items.flatMap((b) => {
        const divs = b.divisions?.length ? b.divisions : [];
        if (!divs.length)
          return [
            {
              key: `${b.id}::`,
              batchId: b.id,
              divisionName: "",
              label: b.name,
            },
          ];
        return divs.map((d) => ({
          key: `${b.id}::${d.name}`,
          batchId: b.id,
          divisionName: d.name,
          label: `${b.name} • ${d.name}`,
        }));
      }),
    [batches.items],
  );

  const toggle = (arr: string[], v: string) =>
    arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v];

  const getFacCfg = useCallback(
    (id: string): FacultyDayConfig =>
      facultySchedule[id] || { mode: "full", start: "08:00", end: "09:00" },
    [facultySchedule],
  );

  const setFacMode = (id: string, mode: FacultyDayMode) => {
    setFacultySchedule((prev) => ({
      ...prev,
      [id]: { ...(prev[id] || { start: "08:00", end: "09:00" }), mode },
    }));
  };

  const setFacTime = (id: string, field: "start" | "end", value: string) => {
    setFacultySchedule((prev) => ({
      ...prev,
      [id]: {
        ...(prev[id] || { mode: "custom", start: "08:00", end: "09:00" }),
        mode: "custom",
        [field]: value,
      },
    }));
  };

  const setAllFacultyMode = (mode: FacultyDayMode) => {
    const next: Record<string, FacultyDayConfig> = {};
    for (const f of faculties.items)
      next[f.id] = { mode, start: "08:00", end: "09:00" };
    setFacultySchedule(next);
  };

  const blockAllLabs = () => {
    const labIds = rooms.items
      .filter((r) => r.type === "Computer Lab")
      .map((r) => r.id);
    setBlockedRooms((prev) => Array.from(new Set([...prev, ...labIds])));
  };

  const morningSlots = useMemo(() => {
    if (timingMode === "manual") {
      return sortCustomSlots(
        customSlots.filter((s) => s.shifts.includes("Morning")),
      ).map((s) => ({
        start: toMin(s.start),
        end: toMin(s.end),
      }));
    }
    return buildSessionSlots(mStart, mEnd, mCount, mBreakAfter, mBreakMins);
  }, [timingMode, customSlots, mStart, mEnd, mCount, mBreakAfter, mBreakMins]);

  const afternoonSlots = useMemo(() => {
    if (timingMode === "manual") {
      return sortCustomSlots(
        customSlots.filter((s) => s.shifts.includes("Afternoon")),
      ).map((s) => ({
        start: toMin(s.start),
        end: toMin(s.end),
      }));
    }
    return buildSessionSlots(aStart, aEnd, aCount, aBreakAfter, aBreakMins);
  }, [timingMode, customSlots, aStart, aEnd, aCount, aBreakAfter, aBreakMins]);

  const gridSlots: SlotDef[] = useMemo(() => {
    const seen = new Map<string, SlotDef>();
    for (const s of [...morningSlots, ...afternoonSlots])
      seen.set(`${s.start}-${s.end}`, s);
    for (const e of entries || []) {
      const s = toMin(e.start),
        en = toMin(e.end);
      seen.set(`${s}-${en}`, { start: s, end: en });
    }
    return [...seen.values()].sort(
      (a, b) => a.start - b.start || a.end - b.end,
    );
  }, [morningSlots, afternoonSlots, entries]);

  const displayedClasses = useMemo(() => {
    if (selClasses.length)
      return classOptions.filter((c) => selClasses.includes(c.key));
    if (entries?.length) {
      const usedKeys = new Set(
        entries.map((e) => `${e.batchId}::${e.divisionName || ""}`),
      );
      const matched = classOptions.filter((c) => usedKeys.has(c.key));
      if (matched.length) return matched;
    }
    return classOptions;
  }, [classOptions, selClasses, entries]);

  const subjName = (id: string) =>
    isGeneralProxySubject(id)
      ? "General Proxy"
      : subjects.items.find((s) => s.id === id)?.name || "—";
  const facName = useCallback(
    (id: string) =>
      id === UNSUPERVISED_FACULTY_ID
        ? "Unsupervised Lab / Self-study"
        : faculties.items.find((f) => f.id === id)?.name || "—",
    [faculties.items],
  );
  const roomName = (id: string) =>
    rooms.items.find((r) => r.id === id)?.name || "—";

  const subjectsForExport = useMemo<Subject[]>(
    () => [
      ...subjects.items,
      { id: GENERAL_PROXY_SUBJECT_ID, name: "General Proxy" } as Subject,
    ],
    [subjects.items],
  );

  const fullScheduleMap = useMemo(() => {
    const map: Record<string, FacultyDayConfig> = {};
    for (const f of faculties.items) map[f.id] = getFacCfg(f.id);
    return map;
  }, [faculties.items, getFacCfg]);

  const availableFacCount = useMemo(
    () => faculties.items.filter((f) => getFacCfg(f.id).mode !== "off").length,
    [faculties.items, getFacCfg],
  );

  const generate = () => {
    if (timingMode === "manual" && manualSlotError) {
      setStatus(`Fix manual slots first: ${manualSlotError}`);
      return;
    }
    if (!morningSlots.length && !afternoonSlots.length) {
      setStatus(
        "Configure at least one session — set start/end times and lecture count > 0.",
      );
      return;
    }
    setBusy(true);
    try {
      const res = generateSpecialDay({
        day,
        subjects: subjects.items,
        faculties: faculties.items,
        rooms: rooms.items,
        batches: batches.items,
        labReservationRules: cfg.labReservationRules,
        sessions: [
          { name: "Morning", slots: morningSlots },
          { name: "Afternoon", slots: afternoonSlots },
        ],
        respectRegularShiftWindows,
        respectDivisionWindows,
        maxPerFaculty: maxPerFaculty || undefined,
        facultySchedule: fullScheduleMap,
        classKeys: selClasses,
        blockedRoomIds: blockedRooms,
        allowClassProxy,
        allowGeneralProxy,
        allowClubbing,
        bifurcateGroups,
        allowTheoryInFreeLabs,
        allowUnsupervisedLab,
      });
      setEntries(res.entries);
      setEntryMeta(res.entryMeta);
      setSkipped(res.skipped);
      setStatus(
        `${res.entries.length} lecture(s) generated for ${day} ${date} • ${res.skipped.length} unfilled slot(s). Click any card to edit manually.`,
      );
    } catch (err) {
      setStatus(
        `Generation failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setBusy(false);
    }
  };

  // Manual cell edit
  const openCellEdit = (
    slot: SlotDef,
    batchId: string,
    divisionName: string,
    entry?: TimetableEntry,
  ) => {
    setEditModal({ entry, slot, batchId, divisionName });
    setEditSubj(
      entry?.subjectId ||
        subjects.items.find((s) => s.batchId === batchId)?.id ||
        "",
    );
    setEditFac(entry?.facultyId || "");
    setEditRoom(entry?.roomId || "");
    setEditSubGroup(entry?.subGroup || "");
    setEditIsLab(entry?.isLab || false);
  };

  const saveCellEdit = () => {
    if (!editModal || !editSubj || !editFac || !editRoom) return;
    const { entry, slot, batchId, divisionName } = editModal;
    if (entry) {
      setEntries((prev) =>
        (prev || []).map((e) =>
          e.id === entry.id
            ? {
                ...e,
                subjectId: editSubj,
                facultyId: editFac,
                roomId: editRoom,
                subGroup: editSubGroup || undefined,
                isLab: editIsLab,
              }
            : e,
        ),
      );
    } else {
      const id = crypto.randomUUID();
      setEntries((prev) => [
        ...(prev || []),
        {
          id,
          day,
          start: toHM(slot.start),
          end: toHM(slot.end),
          subjectId: editSubj,
          facultyId: editFac,
          roomId: editRoom,
          batchId,
          divisionName: divisionName || undefined,
          subGroup: editSubGroup || undefined,
          isLab: editIsLab,
        },
      ]);
    }
    setEditModal(null);
    setStatus("Special day slot updated.");
  };

  const deleteCellEntry = () => {
    if (!editModal?.entry) return;
    setEntries((prev) =>
      (prev || []).filter((e) => e.id !== editModal.entry!.id),
    );
    setEditModal(null);
    setStatus("Lecture removed from special day.");
  };

  // Export
  const meta: ExportMeta = {
    collegeName: "College Timetable",
    academicYear: "",
    timetableName: `${ttName} — ${date} (${day})`,
  };
  const fileBase = `${ttName.replace(/\s+/g, "-").toLowerCase()}-${date}`;

  const buildSpecialExportInput = () => ({
    entries: entries || [],
    entryMeta,
    morningSlots,
    afternoonSlots,
    gridSlots,
    day,
    date,
    subjects: subjectsForExport,
    faculties: faculties.items,
    rooms: rooms.items,
    batches: batches.items,
    blockedRoomIds: blockedRooms,
    classKeys: selClasses,
    meta,
  });

  const exportPdf = async () => {
    setBusy(true);
    setStatus("Generating PDF…");
    try {
      await exportSpecialDayPdf(
        buildSpecialExportInput(),
        exportScope,
        `${fileBase}-${exportScope}.pdf`,
        (pct, label) => setStatus(`${label} (${pct}%)`),
      );
      setStatus("PDF downloaded");
    } catch (err) {
      setStatus(
        `PDF failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setBusy(false);
    }
  };

  const exportExcel = async () => {
    setBusy(true);
    setStatus("Generating Excel…");
    try {
      await exportSpecialDayExcel(
        buildSpecialExportInput(),
        exportScope,
        `${fileBase}-${exportScope}.xlsx`,
      );
      setStatus("Excel downloaded");
    } catch (err) {
      setStatus(
        `Excel failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setBusy(false);
    }
  };

  const saveSeparately = async () => {
    if (!entries?.length) return;
    setBusy(true);
    setStatus("Saving…");
    try {
      const now = new Date().toISOString();
      await specials.add({
        name: `${ttName} — ${date}`,
        collegeName: meta.collegeName,
        academicYear: meta.academicYear,
        entries,
        createdAt: now,
        updatedAt: now,
      } as Omit<SavedTimetable, "id">);
      setStatus(
        "Saved as a separate special-day timetable — main timetable untouched.",
      );
    } catch (err) {
      setStatus(
        `Save failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setBusy(false);
    }
  };

  const loadSaved = (t: SavedTimetable) => {
    const savedName = t.name || "Special Day";
    setEntries(t.entries || []);
    setEntryMeta({});
    setSkipped([]);
    setTtName(savedName.split(" — ")[0] || savedName);
    setStatus(`Loaded "${savedName}" (${t.entries?.length || 0} lectures).`);
  };

  const facSummary = useMemo(() => {
    if (!entries?.length) return [];
    const counts = new Map<string, number>();
    for (const e of entries)
      counts.set(e.facultyId, (counts.get(e.facultyId) || 0) + 1);
    return [...counts.entries()]
      .map(([id, count]) => ({ id, name: facName(id), count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [entries, facName]);

  const availableGroups = useMemo(
    () =>
      Array.from(
        new Set([
          ...batches.items.flatMap((batch) =>
            (batch.divisions || []).flatMap(
              (division) => division.courses || [],
            ),
          ),
          ...subjects.items.flatMap((subject) => [
            subject.subGroup || "",
            ...(subject.assignments || []).map(
              (assignment) => assignment.group,
            ),
          ]),
        ]),
      )
        .map((group) => group.trim())
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b)),
    [batches.items, subjects.items],
  );

  return (
    <AppShell>
      <div className="no-print">
        <PageHeader
          title="Special Day Timetable"
          subtitle="For practical exams, theory exams, events, and short-staffed days. Main timetables are never touched."
          actions={
            <>
              <Button onClick={generate} disabled={busy || !!manualSlotError}>
                Generate Special Day
              </Button>
              <Button
                variant="secondary"
                onClick={() => window.print()}
                disabled={!entries?.length}
              >
                Print
              </Button>
              <Button
                variant="secondary"
                onClick={exportExcel}
                disabled={!entries?.length || busy}
              >
                Excel
              </Button>
              <Button
                variant="secondary"
                onClick={exportPdf}
                disabled={!entries?.length || busy}
              >
                PDF
              </Button>
              <Button
                variant="secondary"
                onClick={saveSeparately}
                disabled={!entries?.length || busy}
              >
                Save separately
              </Button>
            </>
          }
        />
      </div>

      {status && (
        <Card className="no-print p-3 mb-4 text-sm bg-slate-50">{status}</Card>
      )}

      {/* 1. Date & Name */}
      <Card className="no-print p-4 mb-4 grid md:grid-cols-4 gap-3">
        <TextField
          label="Date"
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
        <div className="text-sm self-end pb-2 text-slate-600">
          Weekday: <b>{day}</b>
        </div>
        <TextField
          label="Event / Exam name"
          value={ttName}
          onChange={(e) => setTtName(e.target.value)}
        />
        <Select
          label="Export format"
          value={exportScope}
          onChange={(e) => setExportScope(e.target.value as SpecialExportScope)}
        >
          <option value="all">All-in-One (Division + Faculty + Room)</option>
          <option value="division">Division-wise (Morning & Afternoon)</option>
          <option value="faculty">Faculty-wise (Duty Chart)</option>
          <option value="room">Room-wise (Free / Occupied)</option>
        </Select>
      </Card>

      {/* 2. Session Timings — Auto OR Manual (Dashboard-style) */}
      <div className="no-print mb-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="flex bg-slate-100 p-1 rounded-md border border-slate-200">
              <button
                type="button"
                onClick={() => setTimingMode("auto")}
                className={`px-3 py-1 text-xs rounded transition-colors ${
                  timingMode === "auto"
                    ? "bg-white shadow-sm font-semibold text-indigo-700"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Auto (Equal Split)
              </button>
              <button
                type="button"
                onClick={() => setTimingMode("manual")}
                className={`px-3 py-1 text-xs rounded transition-colors ${
                  timingMode === "manual"
                    ? "bg-white shadow-sm font-semibold text-indigo-700"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Manual (Custom Slots)
              </button>
            </div>
            <span className="text-xs text-slate-500">
              {timingMode === "auto"
                ? "Short day mate equal split vapro."
                : "Variable duration (60 / 55 / 45 min) mate har slot manually edit karo."}
            </span>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={loadFromDashboard}>
              Load from Dashboard
            </Button>
            {timingMode === "auto" && (
              <Button variant="secondary" onClick={applyFullDayPreset}>
                Full Day Preset (5+5 lec, 30m break)
              </Button>
            )}
          </div>
        </div>

        {timingMode === "auto" ? (
          <div className="grid md:grid-cols-2 gap-4">
            <Card className="p-4">
              <div className="font-semibold text-sm mb-2">Morning session</div>
              <div className="grid grid-cols-3 gap-3">
                <TextField
                  label="Start"
                  type="time"
                  value={mStart}
                  onChange={(e) => setMStart(e.target.value)}
                />
                <TextField
                  label="End"
                  type="time"
                  value={mEnd}
                  onChange={(e) => setMEnd(e.target.value)}
                />
                <TextField
                  label="Lectures"
                  type="number"
                  min={0}
                  max={12}
                  value={mCount}
                  onChange={(e) =>
                    setMCount(
                      Math.max(0, Math.min(12, Number(e.target.value) || 0)),
                    )
                  }
                />
              </div>
              <div className="grid grid-cols-2 gap-3 mt-2">
                <TextField
                  label="Break after lec # (0 = none)"
                  type="number"
                  min={0}
                  max={Math.max(0, mCount - 1)}
                  value={mBreakAfter}
                  onChange={(e) =>
                    setMBreakAfter(Math.max(0, Number(e.target.value) || 0))
                  }
                />
                <TextField
                  label="Break duration (min)"
                  type="number"
                  min={0}
                  max={90}
                  value={mBreakMins}
                  onChange={(e) =>
                    setMBreakMins(Math.max(0, Number(e.target.value) || 0))
                  }
                />
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {morningSlots.map((s, i) => (
                  <Fragment key={i}>
                    {i > 0 && s.start > morningSlots[i - 1].end && (
                      <span className="px-2 py-0.5 rounded bg-amber-100 border border-amber-300 text-xs text-amber-800 font-medium">
                        Break {toHM(morningSlots[i - 1].end)}–{toHM(s.start)}
                      </span>
                    )}
                    <span className="px-2 py-0.5 rounded bg-white border text-xs text-slate-600">
                      {toHM(s.start)}–{toHM(s.end)}
                    </span>
                  </Fragment>
                ))}
                {!morningSlots.length && (
                  <span className="text-xs text-slate-400">
                    No morning periods.
                  </span>
                )}
              </div>
            </Card>

            <Card className="p-4">
              <div className="font-semibold text-sm mb-2">
                Afternoon session
              </div>
              <div className="grid grid-cols-3 gap-3">
                <TextField
                  label="Start"
                  type="time"
                  value={aStart}
                  onChange={(e) => setAStart(e.target.value)}
                />
                <TextField
                  label="End"
                  type="time"
                  value={aEnd}
                  onChange={(e) => setAEnd(e.target.value)}
                />
                <TextField
                  label="Lectures"
                  type="number"
                  min={0}
                  max={12}
                  value={aCount}
                  onChange={(e) =>
                    setACount(
                      Math.max(0, Math.min(12, Number(e.target.value) || 0)),
                    )
                  }
                />
              </div>
              <div className="grid grid-cols-2 gap-3 mt-2">
                <TextField
                  label="Break after lec # (0 = none)"
                  type="number"
                  min={0}
                  max={Math.max(0, aCount - 1)}
                  value={aBreakAfter}
                  onChange={(e) =>
                    setABreakAfter(Math.max(0, Number(e.target.value) || 0))
                  }
                />
                <TextField
                  label="Break duration (min)"
                  type="number"
                  min={0}
                  max={90}
                  value={aBreakMins}
                  onChange={(e) =>
                    setABreakMins(Math.max(0, Number(e.target.value) || 0))
                  }
                />
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {afternoonSlots.map((s, i) => (
                  <Fragment key={i}>
                    {i > 0 && s.start > afternoonSlots[i - 1].end && (
                      <span className="px-2 py-0.5 rounded bg-amber-100 border border-amber-300 text-xs text-amber-800 font-medium">
                        Break {toHM(afternoonSlots[i - 1].end)}–{toHM(s.start)}
                      </span>
                    )}
                    <span className="px-2 py-0.5 rounded bg-white border text-xs text-slate-600">
                      {toHM(s.start)}–{toHM(s.end)}
                    </span>
                  </Fragment>
                ))}
                {!afternoonSlots.length && (
                  <span className="text-xs text-slate-400">
                    No afternoon periods.
                  </span>
                )}
              </div>
            </Card>
          </div>
        ) : (
          <Card className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div>
                <div className="font-semibold text-sm">
                  Manual Lecture Slots ({customSlots.length})
                </div>
                <div className="text-xs text-slate-500">
                  Morning: <b>{morningSlots.length}</b> lec • Afternoon:{" "}
                  <b>{afternoonSlots.length}</b> lec
                </div>
              </div>
              <Button variant="secondary" onClick={addCustomSlot}>
                + Add Slot
              </Button>
            </div>

            {manualSlotError && (
              <div className="mb-3 rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 font-medium">
                {manualSlotError}
              </div>
            )}

            <div className="space-y-2">
              {sortCustomSlots(customSlots).map((slot, idx) => {
                const dur = toMin(slot.end) - toMin(slot.start);
                return (
                  <div
                    key={slot.id}
                    className="flex flex-wrap items-center gap-3 rounded border bg-slate-50 px-3 py-2 text-xs"
                  >
                    <span className="font-semibold text-slate-600 w-12">
                      Lec {idx + 1}
                    </span>
                    <input
                      type="time"
                      value={slot.start}
                      onChange={(e) =>
                        updateCustomSlot(slot.id, { start: e.target.value })
                      }
                      className="border rounded px-2 py-1 bg-white"
                    />
                    <span className="text-slate-400">to</span>
                    <input
                      type="time"
                      value={slot.end}
                      onChange={(e) =>
                        updateCustomSlot(slot.id, { end: e.target.value })
                      }
                      className="border rounded px-2 py-1 bg-white"
                    />
                    <span className="text-slate-500 w-14">
                      ({dur > 0 ? `${dur}m` : "—"})
                    </span>

                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        className="accent-orange-600"
                        checked={slot.shifts.includes("Morning")}
                        onChange={() =>
                          toggleCustomSlotShift(slot.id, "Morning")
                        }
                      />
                      Morning
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        className="accent-indigo-600"
                        checked={slot.shifts.includes("Afternoon")}
                        onChange={() =>
                          toggleCustomSlotShift(slot.id, "Afternoon")
                        }
                      />
                      Afternoon
                    </label>

                    <button
                      type="button"
                      onClick={() => removeCustomSlot(slot.id)}
                      className="ml-auto rounded border border-rose-200 bg-white px-2 py-0.5 text-rose-600 hover:bg-rose-50"
                      title="Remove slot"
                    >
                      Remove
                    </button>
                  </div>
                );
              })}
              {!customSlots.length && (
                <div className="text-xs text-slate-400 italic py-2">
                  No slots configured. Click "+ Add Slot" or "Load from
                  Dashboard".
                </div>
              )}
            </div>
          </Card>
        )}
      </div>

      {/* 3. Active Classes & Blocked Rooms */}
      <div className="no-print grid md:grid-cols-2 gap-4 mb-4">
        <Card className="p-4">
          <div className="flex items-center justify-between mb-2">
            <div className="font-semibold text-sm">
              1. Classes Called Today{" "}
              <span className="text-xs font-normal text-slate-500">
                ({selClasses.length ? `${selClasses.length} selected` : "all"})
              </span>
            </div>
            <div className="flex flex-wrap gap-2 text-xs">
              {batches.items.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                  onClick={() =>
                    setSelClasses(
                      classOptions
                        .filter((c) => c.batchId === b.id)
                        .map((c) => c.key),
                    )
                  }
                >
                  Only {b.name}
                </button>
              ))}
              <button
                type="button"
                className="underline text-slate-500"
                onClick={() => setSelClasses([])}
              >
                All
              </button>
            </div>
          </div>
          <div className="max-h-44 overflow-auto grid grid-cols-2 gap-1">
            {classOptions.map((c) => (
              <label key={c.key} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="accent-indigo-600"
                  checked={selClasses.includes(c.key)}
                  onChange={() => setSelClasses((p) => toggle(p, c.key))}
                />
                {c.label}
              </label>
            ))}
          </div>
        </Card>

        <Card className="p-4">
          <div className="flex items-center justify-between mb-2">
            <div className="font-semibold text-sm">
              2. Block Rooms / Labs{" "}
              <span className="text-xs font-normal text-slate-500">
                ({blockedRooms.length} blocked)
              </span>
            </div>
            <div className="flex gap-2 text-xs">
              <button
                type="button"
                className="px-2 py-0.5 rounded bg-rose-50 text-rose-700 hover:bg-rose-100"
                onClick={blockAllLabs}
              >
                Block All Labs
              </button>
              <button
                type="button"
                className="underline text-slate-500"
                onClick={() => setBlockedRooms([])}
              >
                Unblock All
              </button>
            </div>
          </div>
          <div className="max-h-44 overflow-auto grid grid-cols-2 gap-1">
            {rooms.items.map((r) => {
              const blocked = blockedRooms.includes(r.id);
              return (
                <label
                  key={r.id}
                  className={`flex items-center gap-2 text-sm ${blocked ? "text-rose-700 line-through" : ""}`}
                >
                  <input
                    type="checkbox"
                    className="accent-rose-600"
                    checked={blocked}
                    onChange={() => setBlockedRooms((p) => toggle(p, r.id))}
                  />
                  {r.name}{" "}
                  <span className="text-xs text-slate-400">
                    ({r.type === "Computer Lab" ? "Lab" : "Room"})
                  </span>
                </label>
              );
            })}
          </div>
        </Card>
      </div>

      {/* 4. Per-Faculty Availability */}
      <Card className="no-print p-4 mb-4">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div>
            <div className="font-semibold text-sm">
              3. Faculty Availability Today{" "}
              <span className="text-xs font-normal text-slate-500">
                ({availableFacCount} of {faculties.items.length} available)
              </span>
            </div>
            <div className="text-xs text-slate-500">
              Use <b>Custom</b> for exam supervisors (e.g. free 11:00–15:00
              after morning duty) and <b>OFF</b> for full-day duty / leave.
            </div>
          </div>
          <div className="flex gap-2 text-xs">
            <Button
              variant="secondary"
              onClick={() => setAllFacultyMode("full")}
            >
              All Full Day
            </Button>
            <Button
              variant="secondary"
              onClick={() => setAllFacultyMode("off")}
            >
              All OFF
            </Button>
          </div>
        </div>
        <div className="grid md:grid-cols-2 gap-2 max-h-64 overflow-auto pr-1">
          {faculties.items.map((f) => {
            const fc = getFacCfg(f.id);
            return (
              <div
                key={f.id}
                className={`flex flex-wrap items-center justify-between gap-2 p-2 rounded border text-xs ${fc.mode === "off" ? "bg-rose-50 border-rose-200" : fc.mode === "custom" ? "bg-amber-50 border-amber-200" : "bg-white"}`}
              >
                <span className="font-medium text-sm">{f.name}</span>
                <div className="flex items-center gap-1">
                  {(["full", "custom", "off"] as FacultyDayMode[]).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setFacMode(f.id, m)}
                      className={`px-2 py-0.5 rounded border capitalize ${fc.mode === m ? (m === "off" ? "bg-rose-600 text-white border-rose-600" : m === "custom" ? "bg-amber-600 text-white border-amber-600" : "bg-emerald-600 text-white border-emerald-600") : "bg-white text-slate-600"}`}
                    >
                      {m === "full" ? "Full" : m === "off" ? "OFF" : "Custom"}
                    </button>
                  ))}
                </div>
                {fc.mode === "custom" && (
                  <div className="flex items-center gap-1 w-full mt-1">
                    <span className="text-slate-500">Free:</span>
                    <input
                      type="time"
                      value={fc.start || "08:00"}
                      onChange={(e) =>
                        setFacTime(f.id, "start", e.target.value)
                      }
                      className="border rounded px-1.5 py-0.5 bg-white text-xs"
                    />
                    <span>to</span>
                    <input
                      type="time"
                      value={fc.end || "09:00"}
                      onChange={(e) => setFacTime(f.id, "end", e.target.value)}
                      className="border rounded px-1.5 py-0.5 bg-white text-xs"
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </Card>

      {/* 5. Rules Toggles */}
      <Card className="no-print p-4 mb-4 flex flex-wrap items-center gap-5 text-sm">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={bifurcateGroups}
            onChange={(e) => setBifurcateGroups(e.target.checked)}
            className="accent-indigo-600"
          />
          <b>Schedule groups in parallel</b> (when the subject has multiple
          group assignments)
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={allowClassProxy}
            onChange={(e) => setAllowClassProxy(e.target.checked)}
            className="accent-indigo-600"
          />
          <b>Allow Class Proxy</b> (same-class own subject extra lec)
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={allowGeneralProxy}
            onChange={(e) => setAllowGeneralProxy(e.target.checked)}
            className="accent-indigo-600"
          />
          <b>Allow General Proxy</b> (any free faculty)
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={allowTheoryInFreeLabs}
            onChange={(e) => setAllowTheoryInFreeLabs(e.target.checked)}
            className="accent-indigo-600"
          />
          <b>Allow Theory in Free Labs</b>
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={allowClubbing}
            onChange={(e) => setAllowClubbing(e.target.checked)}
            className="accent-indigo-600"
          />
          <b>Allow Clubbing</b> (combine 2 same-year/shift divisions if faculty
          or rooms run short)
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={allowUnsupervisedLab}
            onChange={(e) => setAllowUnsupervisedLab(e.target.checked)}
            className="accent-indigo-600"
          />
          <b>Allow Unsupervised Lab</b> (only when no faculty is free)
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={respectDivisionWindows}
            onChange={(e) => setRespectDivisionWindows(e.target.checked)}
            className="accent-indigo-600"
          />
          Respect division time limits &amp; off-days
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={respectRegularShiftWindows}
            onChange={(e) => setRespectRegularShiftWindows(e.target.checked)}
            className="accent-indigo-600"
          />
          Respect regular shift windows
        </label>
        <div className="w-48">
          <TextField
            label="Max lectures / faculty (0 = ∞)"
            type="number"
            min={0}
            max={12}
            value={maxPerFaculty}
            onChange={(e) =>
              setMaxPerFaculty(Math.max(0, Number(e.target.value) || 0))
            }
          />
        </div>
      </Card>

      {/* 6. Notice-Ready Matrix Output (Time × Division) */}
      {entries && (
        <div className="print-area bg-white p-6 rounded-lg border border-slate-200 mb-4 overflow-x-auto">
          <div className="text-center mb-4">
            <h2 className="text-xl font-bold">{meta.collegeName}</h2>
            <p className="text-xs text-slate-500">{meta.timetableName}</p>
          </div>
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr>
                <th className="border border-slate-300 bg-slate-100 p-2 w-28">
                  Time
                </th>
                {displayedClasses.map((c) => (
                  <th
                    key={c.key}
                    className="border border-slate-300 bg-slate-100 p-2"
                  >
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {gridSlots.map((slot, idx) => {
                const prev = idx > 0 ? gridSlots[idx - 1] : null;
                const gapMins = prev ? slot.start - prev.end : 0;
                const hasBreakGap = gapMins > 0;
                const isShiftGap = gapMins > 60;
                return (
                  <Fragment key={`${slot.start}-${slot.end}`}>
                    {hasBreakGap && prev && (
                      <tr
                        className={isShiftGap ? "bg-slate-100" : "bg-amber-50"}
                      >
                        <td
                          className={`border border-slate-300 p-1.5 text-center font-semibold ${isShiftGap ? "text-slate-600" : "text-amber-800"}`}
                        >
                          {toHM(prev.end)}–{toHM(slot.start)}
                        </td>
                        <td
                          colSpan={displayedClasses.length}
                          className={`border border-slate-300 p-1.5 text-center font-semibold tracking-wide ${isShiftGap ? "text-slate-600" : "text-amber-800"}`}
                        >
                          {isShiftGap
                            ? `MORNING / AFTERNOON SHIFT GAP (${gapMins} min)`
                            : `RECESS / BREAK (${gapMins} min)`}
                        </td>
                      </tr>
                    )}
                    <tr>
                      <td className="border border-slate-300 bg-slate-50 p-2 text-center font-medium">
                        {toHM(slot.start)}–{toHM(slot.end)}
                      </td>
                      {displayedClasses.map((c) => {
                        const cell = entries.filter(
                          (e) =>
                            e.batchId === c.batchId &&
                            (e.divisionName || "") === c.divisionName &&
                            toMin(e.start) < slot.end &&
                            toMin(e.end) > slot.start,
                        );
                        return (
                          <td
                            key={c.key}
                            className="border border-slate-300 p-1.5 align-top min-w-36"
                            onClick={() => {
                              if (!cell.length)
                                openCellEdit(slot, c.batchId, c.divisionName);
                            }}
                          >
                            {cell.length ? (
                              <div className="space-y-1">
                                {cell.map((e) => {
                                  const m = entryMeta[e.id];
                                  return (
                                    <div
                                      key={e.id}
                                      onClick={(ev) => {
                                        ev.stopPropagation();
                                        openCellEdit(
                                          slot,
                                          c.batchId,
                                          c.divisionName,
                                          e,
                                        );
                                      }}
                                      className="p-2 rounded border bg-indigo-50/60 border-indigo-200 cursor-pointer hover:bg-indigo-100/60"
                                    >
                                      {e.subGroup && (
                                        <span className="mb-1 inline-block px-1.5 py-0.5 rounded bg-indigo-600 text-white text-[10px] font-semibold">
                                          {e.subGroup}
                                        </span>
                                      )}
                                      <div className="font-semibold">
                                        {subjName(e.subjectId)}
                                        {e.isLab && " (Lab)"}
                                      </div>
                                      <div className="text-slate-700">
                                        {facName(e.facultyId)}
                                      </div>
                                      <div className="text-slate-500">
                                        Room: <b>{roomName(e.roomId)}</b>
                                      </div>
                                      {m && (
                                        <span
                                          className={`mt-1 inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold ${TAG_STYLE[m.tag]}`}
                                        >
                                          {m.tag}
                                          {m.note ? ` · ${m.note}` : ""}
                                        </span>
                                      )}
                                    </div>
                                  );
                                })}
                                <button
                                  type="button"
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    openCellEdit(
                                      slot,
                                      c.batchId,
                                      c.divisionName,
                                    );
                                  }}
                                  className="no-print w-full rounded border border-dashed border-slate-300 text-slate-400 hover:text-indigo-600 hover:border-indigo-300 text-[10px] py-0.5"
                                >
                                  + Add group
                                </button>
                              </div>
                            ) : (
                              <div className="text-slate-300 text-center py-3 cursor-pointer hover:text-indigo-600 no-print">
                                + Add
                              </div>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  </Fragment>
                );
              })}
            </tbody>
          </table>

          {facSummary.length > 0 && (
            <div className="mt-4 pt-3 border-t text-xs">
              <span className="font-semibold text-slate-600 mr-2">
                Faculty Load Today:
              </span>
              {facSummary.map((f) => (
                <span
                  key={f.id}
                  className="inline-block mr-2 mb-1 px-2 py-0.5 rounded bg-slate-100 border"
                >
                  {f.name}: <b>{f.count}</b>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {skipped.length > 0 && (
        <Card className="no-print p-4 mb-4 border-amber-200 bg-amber-50">
          <div className="font-semibold text-amber-900 mb-2">
            Unfilled Slots ({skipped.length})
          </div>
          <table className="w-full text-xs bg-white rounded border">
            <thead className="text-slate-500 bg-slate-50">
              <tr>
                <th className="text-left p-1.5">Class</th>
                <th className="text-left p-1.5">Reason</th>
              </tr>
            </thead>
            <tbody>
              {skipped.map((r, i) => (
                <tr key={i} className="border-t">
                  <td className="p-1.5 font-medium">{r.divisionLabel}</td>
                  <td className="p-1.5 text-slate-600">{r.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {specials.items.length > 0 && (
        <Card className="no-print p-4">
          <div className="font-semibold mb-2">Saved Special-Day Timetables</div>
          <ul className="text-sm divide-y">
            {specials.items.map((t) => (
              <li
                key={t.id}
                className="flex items-center justify-between py-1.5 gap-2"
              >
                <span>
                  {t.name}{" "}
                  <span className="text-xs text-slate-400">
                    ({t.entries?.length || 0} lectures)
                  </span>
                </span>
                <div className="flex gap-2">
                  <Button variant="secondary" onClick={() => loadSaved(t)}>
                    Load
                  </Button>
                  <Button
                    variant="danger"
                    onClick={() => specials.remove(t.id)}
                  >
                    Delete
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {/* Manual Edit Modal */}
      <Modal
        open={!!editModal}
        onClose={() => setEditModal(null)}
        title={
          editModal
            ? `Edit Slot — ${toHM(editModal.slot.start)}–${toHM(editModal.slot.end)}`
            : "Edit Slot"
        }
        footer={
          <div className="flex justify-between w-full">
            <div>
              {editModal?.entry && (
                <Button variant="danger" onClick={deleteCellEntry}>
                  Remove
                </Button>
              )}
            </div>
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => setEditModal(null)}>
                Cancel
              </Button>
              <Button
                onClick={saveCellEdit}
                disabled={!editSubj || !editFac || !editRoom}
              >
                Save
              </Button>
            </div>
          </div>
        }
      >
        {editModal && (
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Subject"
              value={editSubj}
              onChange={(e) => setEditSubj(e.target.value)}
            >
              <option value="">Select…</option>
              <option value={GENERAL_PROXY_SUBJECT_ID}>General Proxy</option>
              {subjects.items.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
            <Select
              label="Faculty"
              value={editFac}
              onChange={(e) => setEditFac(e.target.value)}
            >
              <option value="">Select…</option>
              {faculties.items.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </Select>
            <Select
              label="Room"
              value={editRoom}
              onChange={(e) => setEditRoom(e.target.value)}
            >
              <option value="">Select…</option>
              {rooms.items.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} ({r.type})
                </option>
              ))}
            </Select>
            <Select
              label="Group / Scope"
              value={editSubGroup}
              onChange={(e) => setEditSubGroup(e.target.value)}
            >
              <option value="">Entire Division</option>
              {availableGroups.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </Select>
            <label className="flex items-center gap-2 text-sm col-span-2">
              <input
                type="checkbox"
                checked={editIsLab}
                onChange={(e) => setEditIsLab(e.target.checked)}
              />
              Practical / Lab
            </label>
          </div>
        )}
      </Modal>
    </AppShell>
  );
}
