import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { AppShell } from "../components/AppShell";
import {
  PageHeader,
  Card,
  Button,
  TextField,
  IconButton,
  Select,
  Modal,
} from "../components/ui-kit";
import { useCollection } from "../lib/useCollection";
import { useSingleDoc } from "../lib/useSingleDoc";
import type {
  Batch,
  Division,
  ShiftType,
  Room,
  Settings,
  Day,
} from "../lib/types";
import { DAYS, DEFAULT_SETTINGS } from "../lib/types";
import {
  normalizeSettings,
  slotsForShift,
  slotsForDivisionDay,
  toHM,
  toMin,
} from "../lib/scheduler";

export const Route = createFileRoute("/batches")({
  head: () => ({
    meta: [
      { title: "Batches & Divisions — College Timetable" },
      {
        name: "description",
        content:
          "Create batches, manage divisions, shifts and editable classroom assignments.",
      },
      {
        property: "og:title",
        content: "Batches & Divisions — College Timetable",
      },
      {
        property: "og:description",
        content:
          "Create batches, manage divisions, shifts and editable classroom assignments.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: BatchesPage,
});

const DEFAULT_COURSES = ["Normal BCA", "BCA/AI", "BCA/CS"];

function BatchesPage() {
  const { items, add, update, remove } = useCollection<Batch>("batches");
  const rooms = useCollection<Room>("rooms");
  const settingsDoc = useSingleDoc<Settings>("settings", DEFAULT_SETTINGS);
  const cfg = useMemo(
    () => normalizeSettings(settingsDoc.doc as Partial<Settings>),
    [settingsDoc.doc],
  );
  const [batchName, setBatchName] = useState("");

  return (
    <AppShell>
      <PageHeader
        title={
          cfg.institutionType === "school"
            ? "Classes & Sections"
            : "Batches & Divisions"
        }
        subtitle={
          cfg.institutionType === "school"
            ? "Manage grades/classes, sections, teacher shifts, working days, subjects and room assignments."
            : "Manage academic years and divisions, shifts, courses, off days, rooms and class sizes."
        }
      />

      <Card className="p-5 mb-6 bg-slate-50 border-slate-200">
        <form
          className="flex gap-3 items-end"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!batchName.trim()) return;
            await add({ name: batchName.trim(), divisions: [] });
            setBatchName("");
          }}
        >
          <TextField
            label={
              cfg.institutionType === "school"
                ? "Create Grade / Class"
                : "Create Batch / Academic Year"
            }
            value={batchName}
            onChange={(e) => setBatchName(e.target.value)}
            placeholder={
              cfg.institutionType === "school"
                ? "e.g. Grade 8, Grade 9"
                : "e.g. Year 1, FYBCA"
            }
          />
          <Button type="submit">Create Batch</Button>
        </form>
      </Card>

      <div className="grid lg:grid-cols-2 gap-6">
        {items.map((b) => (
          <BatchCard
            key={b.id}
            batch={b}
            rooms={rooms.items}
            cfg={cfg}
            onUpdate={(patch) => update(b.id, patch)}
            onDelete={() => {
              if (confirm(`Delete entire batch "${b.name}"?`)) remove(b.id);
            }}
          />
        ))}
        {!items.length && (
          <div className="text-center text-slate-400 col-span-2 py-10">
            No batches created yet.
          </div>
        )}
      </div>
    </AppShell>
  );
}

function BatchCard({
  batch,
  rooms,
  cfg,
  onUpdate,
  onDelete,
}: {
  batch: Batch;
  rooms: Room[];
  cfg: Settings;
  onUpdate: (p: Partial<Batch>) => void;
  onDelete: () => void;
}) {
  const [divName, setDivName] = useState("");
  const [shift, setShift] = useState<ShiftType>("Morning");
  const [selectedCourses, setSelectedCourses] = useState<string[]>([]);
  const [newCourse, setNewCourse] = useState("");
  const [selectedOffDays, setSelectedOffDays] = useState<Day[]>([]);
  const [selectedRoomId, setSelectedRoomId] = useState("");
  const [newStudentCount, setNewStudentCount] = useState("");
  const [editIndex, setEditIndex] = useState<number | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState(batch.name);

  const toggleCourse = (course: string) => {
    setSelectedCourses((prev) =>
      prev.includes(course)
        ? prev.filter((c) => c !== course)
        : [...prev, course],
    );
  };

  const toggleOffDay = (day: Day) => {
    setSelectedOffDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day],
    );
  };

  const handleAddDivision = () => {
    if (
      !divName.trim() ||
      (cfg.institutionType !== "school" && selectedCourses.length === 0)
    ) {
      alert(
        cfg.institutionType === "school"
          ? "Please enter a class/section name."
          : "Please enter division name and select at least one course.",
      );
      return;
    }
    const newDiv: Division = {
      name: divName.trim(),
      shift,
      courses: selectedCourses,
      roomId: selectedRoomId,
      ...(Number(newStudentCount) > 0
        ? { studentCount: Math.floor(Number(newStudentCount)) }
        : {}),
      ...(selectedOffDays.length > 0 ? { offDays: selectedOffDays } : {}),
    };
    onUpdate({ divisions: [...(batch.divisions || []), newDiv] });
    setDivName("");
    setSelectedCourses([]);
    setSelectedOffDays([]);
    setSelectedRoomId("");
    setNewStudentCount("");
  };

  const removeDivision = (indexToRemove: number) => {
    onUpdate({
      divisions: (batch.divisions || []).filter((_, i) => i !== indexToRemove),
    });
  };

  const saveDivision = (index: number, patch: Division) => {
    onUpdate({
      divisions: (batch.divisions || []).map((d, i) =>
        i === index ? patch : d,
      ),
    });
    setEditIndex(null);
  };

  return (
    <Card className="p-5 border-t-4 border-t-blue-600">
      <div className="flex justify-between items-start mb-4 border-b pb-3">
        <div className="flex-1">
          {renaming ? (
            <div className="flex gap-2 items-end">
              <TextField
                label="Batch name"
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
              />
              <Button
                onClick={() => {
                  onUpdate({ name: nameDraft.trim() || batch.name });
                  setRenaming(false);
                }}
              >
                Save
              </Button>
              <Button variant="secondary" onClick={() => setRenaming(false)}>
                Cancel
              </Button>
            </div>
          ) : (
            <>
              <div className="font-bold text-2xl text-slate-800">
                {batch.name}
              </div>
              <div className="text-sm text-slate-500">
                {(batch.divisions || []).length} Divisions
              </div>
            </>
          )}
        </div>
        <div className="flex gap-1">
          {!renaming && (
            <IconButton
              title="Rename Batch"
              onClick={() => {
                setNameDraft(batch.name);
                setRenaming(true);
              }}
            >
              ✎
            </IconButton>
          )}
          <IconButton variant="danger" title="Delete Batch" onClick={onDelete}>
            🗑
          </IconButton>
        </div>
      </div>

      <div className="flex flex-col gap-3 mb-6">
        {(batch.divisions || []).map((div, i) => {
          const roomName =
            rooms.find((r) => r.id === div.roomId)?.name || "Not assigned";
          const shift2 = div.shift === "Afternoon" ? "Afternoon" : "Morning";
          const shiftSlots = slotsForShift(cfg, shift2);
          const customStartIdx =
            typeof div.startSlotIndex === "number" && div.startSlotIndex > 0
              ? div.startSlotIndex
              : 0;
          const startSlot = shiftSlots[customStartIdx];
          const dayOverrideCount = Object.keys(div.dayStartSlots || {}).length;
          const offDays = div.offDays || [];

          return (
            <div
              key={i}
              className="p-3 border rounded bg-white shadow-sm flex justify-between items-center"
            >
              <div>
                <div className="font-semibold text-lg flex flex-wrap items-center gap-2">
                  {div.name}
                  <span
                    className={`text-xs px-2 py-0.5 rounded-full ${div.shift === "Morning" ? "bg-orange-100 text-orange-700" : "bg-indigo-100 text-indigo-700"}`}
                  >
                    {div.shift}
                  </span>
                  {offDays.length > 0 && (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-rose-100 text-rose-800">
                      Off: {offDays.join(", ")}
                    </span>
                  )}
                  {div.maxEndTime && (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-900">
                      Ends ≤ {div.maxEndTime}
                    </span>
                  )}
                  {(customStartIdx > 0 || dayOverrideCount > 0) && (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                      Starts: Lec {customStartIdx + 1}
                      {startSlot ? ` (${toHM(startSlot.start)})` : ""}
                      {dayOverrideCount > 0
                        ? ` + ${dayOverrideCount} day rule${dayOverrideCount > 1 ? "s" : ""}`
                        : ""}
                    </span>
                  )}
                </div>
                <div className="text-xs text-slate-600 mt-1">
                  Classroom: <b>{roomName}</b>
                  {div.studentCount !== undefined && (
                    <span>
                      {" "}
                      · Students: <b>{div.studentCount}</b>
                    </span>
                  )}
                </div>
                <div className="text-sm text-blue-600 font-medium mt-1">
                  Courses: {div.courses.join(" + ")}
                </div>
              </div>
              <div className="flex gap-1">
                <IconButton
                  onClick={() => setEditIndex(i)}
                  title="Edit Division / Timing / Off Days / Classroom"
                >
                  ✎
                </IconButton>
                <IconButton
                  variant="danger"
                  onClick={() => removeDivision(i)}
                  title="Remove Division"
                >
                  ✕
                </IconButton>
              </div>
            </div>
          );
        })}
        {!(batch.divisions || []).length && (
          <div className="text-sm text-slate-400 italic">
            No divisions added yet.
          </div>
        )}
      </div>

      {editIndex !== null && (batch.divisions || [])[editIndex] && (
        <EditDivisionModal
          key={editIndex}
          division={(batch.divisions || [])[editIndex]}
          rooms={rooms}
          cfg={cfg}
          onClose={() => setEditIndex(null)}
          onSave={(patch) => saveDivision(editIndex, patch)}
        />
      )}

      <div className="bg-slate-50 p-4 rounded border border-slate-200">
        <h4 className="text-sm font-bold text-slate-700 mb-3">
          Add New Division
        </h4>
        <div className="grid grid-cols-2 md:grid-cols-3 gap-2 mb-3">
          <TextField
            label="Div Name"
            value={divName}
            onChange={(e) => setDivName(e.target.value)}
            placeholder="e.g. Div-A"
          />
          <TextField
            label="Enrolled students (optional)"
            type="number"
            min={1}
            value={newStudentCount}
            onChange={(e) => setNewStudentCount(e.target.value)}
            placeholder="Room capacity check"
          />
          <Select
            label="Shift"
            value={shift}
            onChange={(e) => setShift(e.target.value as ShiftType)}
          >
            <option>Morning</option>
            <option>Afternoon</option>
          </Select>
        </div>
        <div className="mb-3">
          <Select
            label="Fixed Room"
            value={selectedRoomId}
            onChange={(e) => setSelectedRoomId(e.target.value)}
          >
            <option value="">Select a room (Optional)...</option>
            {rooms.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
        </div>

        <div className="mb-3">
          <label className="block text-xs font-bold text-slate-700 mb-2">
            Division Off Days (Optional):
          </label>
          <div className="flex flex-wrap gap-1.5">
            {DAYS.map((day) => (
              <label
                key={day}
                className="flex items-center gap-1 text-xs bg-white border px-2 py-1 rounded cursor-pointer hover:bg-slate-50"
              >
                <input
                  type="checkbox"
                  checked={selectedOffDays.includes(day)}
                  onChange={() => toggleOffDay(day)}
                  className="accent-rose-600"
                />
                {day}
              </label>
            ))}
          </div>
        </div>

        <div className="mb-4">
          <label className="block text-xs font-bold text-slate-700 mb-2">
            {cfg.institutionType === "school"
              ? "Learning groups / electives (optional):"
              : "Select Courses / Streams:"}
          </label>
          <div className="flex flex-wrap gap-2">
            {Array.from(
              new Set([
                ...(cfg.institutionType === "school" ? [] : DEFAULT_COURSES),
                ...(batch.divisions || []).flatMap(
                  (division) => division.courses || [],
                ),
              ]),
            ).map((course) => (
              <label
                key={course}
                className="flex items-center gap-1.5 text-sm bg-white border px-2 py-1 rounded cursor-pointer hover:bg-slate-50"
              >
                <input
                  type="checkbox"
                  checked={selectedCourses.includes(course)}
                  onChange={() => toggleCourse(course)}
                  className="accent-blue-600"
                />
                {course}
              </label>
            ))}
          </div>
          <div className="mt-3 flex gap-2 items-end">
            <TextField
              label="Add a custom course / group"
              value={newCourse}
              onChange={(e) => setNewCourse(e.target.value)}
              placeholder="e.g. Science, Commerce, Robotics"
            />
            <Button
              variant="secondary"
              onClick={() => {
                const value = newCourse.trim();
                if (!value) return;
                setSelectedCourses((current) =>
                  current.includes(value) ? current : [...current, value],
                );
                setNewCourse("");
              }}
            >
              Add
            </Button>
          </div>
        </div>

        <Button
          variant="secondary"
          className="w-full bg-slate-200 hover:bg-slate-300 text-slate-800"
          onClick={handleAddDivision}
        >
          + Add Division
        </Button>
      </div>
    </Card>
  );
}

function EditDivisionModal({
  division,
  rooms,
  cfg,
  onClose,
  onSave,
}: {
  division: Division;
  rooms: Room[];
  cfg: Settings;
  onClose: () => void;
  onSave: (patch: Division) => void;
}) {
  const [name, setName] = useState(division.name);
  const [shift, setShift] = useState<ShiftType>(division.shift);
  const [roomId, setRoomId] = useState(division.roomId || "");
  const [roomRequired, setRoomRequired] = useState(!!division.roomRequired);
  const [courses, setCourses] = useState<string[]>(division.courses || []);
  const [newCourse, setNewCourse] = useState("");
  const [offDays, setOffDays] = useState<Day[]>(division.offDays || []);
  const [maxEndTime, setMaxEndTime] = useState<string>(
    division.maxEndTime || "",
  );
  const [studentCount, setStudentCount] = useState<string>(
    division.studentCount === undefined ? "" : String(division.studentCount),
  );
  const [startSlotIndex, setStartSlotIndex] = useState<number>(
    division.startSlotIndex ?? 0,
  );
  const [dayStartSlots, setDayStartSlots] = useState<
    Partial<Record<Day, number>>
  >(division.dayStartSlots || {});
  const [showDayOverrides, setShowDayOverrides] = useState<boolean>(
    Object.keys(division.dayStartSlots || {}).length > 0,
  );

  const shift2 = shift === "Afternoon" ? "Afternoon" : "Morning";
  const shiftSlots = useMemo(() => slotsForShift(cfg, shift2), [cfg, shift2]);

  const toggle = (c: string) =>
    setCourses((p) => (p.includes(c) ? p.filter((x) => x !== c) : [...p, c]));

  const toggleOffDay = (d: Day) => {
    setOffDays((prev) =>
      prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d],
    );
  };

  const handleShiftChange = (nextShift: ShiftType) => {
    setShift(nextShift);
    const nextSlots = slotsForShift(
      cfg,
      nextShift === "Afternoon" ? "Afternoon" : "Morning",
    );
    if (startSlotIndex >= nextSlots.length) setStartSlotIndex(0);
    setDayStartSlots((prev) => {
      const cleaned: Partial<Record<Day, number>> = {};
      for (const d of DAYS) {
        const v = prev[d];
        if (typeof v === "number" && v >= 0 && v < nextSlots.length)
          cleaned[d] = v;
      }
      return cleaned;
    });
  };

  const setDayOverride = (d: Day, raw: string) => {
    setDayStartSlots((prev) => {
      const next = { ...prev };
      if (raw === "") {
        delete next[d];
      } else {
        next[d] = Number(raw);
      }
      return next;
    });
  };

  // Live preview of usable weekly slots for this division
  const weeklySummary = useMemo(() => {
    const previewDiv: Division = {
      name: name || division.name,
      shift,
      courses,
      offDays,
      maxEndTime: maxEndTime || undefined,
      startSlotIndex: startSlotIndex > 0 ? startSlotIndex : undefined,
      dayStartSlots,
    };
    const perDay = cfg.workingDays.map((d) => {
      if (offDays.includes(d)) return { day: d, count: 0, off: true };
      const usable = slotsForDivisionDay(cfg, shift2, previewDiv, d).filter(
        (s) => {
          if (d === "Sat" && cfg.saturdayEnd && s.end > toMin(cfg.saturdayEnd))
            return false;
          if (cfg.recessStart && cfg.recessEnd) {
            const rs = toMin(cfg.recessStart),
              re = toMin(cfg.recessEnd);
            if (!(s.end <= rs || s.start >= re)) return false;
          }
          return true;
        },
      );
      return { day: d, count: usable.length, off: false };
    });
    const total = perDay.reduce((sum, x) => sum + x.count, 0);
    return { total, perDay };
  }, [
    cfg,
    shift2,
    name,
    division.name,
    shift,
    courses,
    offDays,
    maxEndTime,
    startSlotIndex,
    dayStartSlots,
  ]);

  const handleSave = () => {
    const cleanedDayStarts: Partial<Record<Day, number>> = {};
    for (const d of DAYS) {
      const v = dayStartSlots[d];
      if (typeof v === "number" && v >= 0 && v < shiftSlots.length) {
        cleanedDayStarts[d] = v;
      }
    }

    const cleanedOffDays = DAYS.filter((d) => offDays.includes(d));

    const patch: Division = {
      name: name.trim() || division.name,
      shift,
      courses,
      roomId,
      roomRequired: roomRequired && !!roomId,
      offDays: cleanedOffDays.length > 0 ? cleanedOffDays : undefined,
      maxEndTime: maxEndTime.trim() ? maxEndTime.trim() : undefined,
      studentCount:
        studentCount.trim() && Number(studentCount) > 0
          ? Math.floor(Number(studentCount))
          : undefined,
    };

    if (startSlotIndex > 0 && startSlotIndex < shiftSlots.length) {
      patch.startSlotIndex = startSlotIndex;
    }
    if (Object.keys(cleanedDayStarts).length > 0) {
      patch.dayStartSlots = cleanedDayStarts;
    }

    onSave(patch);
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`Edit Division — ${division.name}`}
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={handleSave}>Save</Button>
        </>
      }
    >
      <div className="grid md:grid-cols-2 gap-3">
        <TextField
          label="Division name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Select
          label="Shift"
          value={shift}
          onChange={(e) => handleShiftChange(e.target.value as ShiftType)}
        >
          <option>Morning</option>
          <option>Afternoon</option>
        </Select>
        <Select
          label="Assigned classroom"
          value={roomId}
          onChange={(e) => setRoomId(e.target.value)}
        >
          <option value="">Not assigned</option>
          {rooms.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name} ({r.type})
            </option>
          ))}
        </Select>
        <label className="flex items-center gap-2 text-sm self-end pb-2">
          <input
            type="checkbox"
            className="accent-indigo-600"
            checked={roomRequired}
            disabled={!roomId}
            onChange={(e) => setRoomRequired(e.target.checked)}
          />
          Classroom is <b>Required</b> (otherwise it is only Preferred)
        </label>
      </div>

      {/* Division Off Days */}
      <div className="mt-4 rounded-lg border bg-rose-50/40 border-rose-200/80 p-3">
        <div className="text-xs font-bold text-slate-700 mb-1.5">
          Division Off Days (Optional)
        </div>
        <div className="text-xs text-slate-500 mb-2">
          Je divas aa division mate lectures na rakhva hoy e select karo (e.g.
          Saturday chalu rakhvu hoy to badha uncheck rakho).
        </div>
        <div className="flex flex-wrap gap-2">
          {DAYS.map((d) => (
            <label
              key={d}
              className="flex items-center gap-1.5 text-xs bg-white border px-2.5 py-1 rounded cursor-pointer hover:bg-slate-50"
            >
              <input
                type="checkbox"
                checked={offDays.includes(d)}
                onChange={() => toggleOffDay(d)}
                className="accent-rose-600"
              />
              {d}
            </label>
          ))}
        </div>
      </div>

      {/* Start & End Lecture Timing Section */}
      <div className="mt-4 rounded-lg border bg-slate-50 p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-bold text-slate-700">
              Class Start & End Lecture Timing (Optional)
            </div>
            <div className="text-xs text-slate-500">
              TY-A/B mate Max End Time <b>12:30</b> ane TY-C/D mate <b>13:30</b>{" "}
              set kari sako cho.
            </div>
          </div>
          <span className="rounded-full bg-indigo-50 border border-indigo-200 px-2.5 py-0.5 text-xs font-medium text-indigo-700">
            Usable: {weeklySummary.total} slots/week
          </span>
        </div>

        <div className="grid md:grid-cols-3 gap-3 items-end">
          <TextField
            label="Enrolled students (room capacity check)"
            type="number"
            min={1}
            value={studentCount}
            onChange={(e) => setStudentCount(e.target.value)}
            placeholder="Optional"
          />
          <Select
            label="Default Start Lecture (All Days)"
            value={String(startSlotIndex)}
            onChange={(e) => setStartSlotIndex(Number(e.target.value))}
          >
            {shiftSlots.map((s, idx) => (
              <option key={idx} value={String(idx)}>
                {idx === 0
                  ? `1st Lec (${toHM(s.start)}–${toHM(s.end)}) — Default`
                  : `${idx + 1}${idx === 1 ? "nd" : idx === 2 ? "rd" : "th"} Lec (${toHM(s.start)}–${toHM(s.end)})`}
              </option>
            ))}
          </Select>

          <Select
            label="Max Class End Time Cut-off (All Days)"
            value={maxEndTime}
            onChange={(e) => setMaxEndTime(e.target.value)}
          >
            <option value="">No cut-off (Full shift)</option>
            {shiftSlots.map((s, idx) => {
              const endStr = toHM(s.end);
              return (
                <option key={idx} value={endStr}>
                  End by {endStr} (After Lec {idx + 1})
                </option>
              );
            })}
            <option value="12:30">12:30 (Morning up to 12:20)</option>
            <option value="13:30">13:30 (Afternoon up to 13:15)</option>
          </Select>
        </div>

        <div>
          <button
            type="button"
            onClick={() => setShowDayOverrides((v) => !v)}
            className="text-xs font-medium text-indigo-600 hover:underline"
          >
            {showDayOverrides
              ? "Hide day-wise start overrides ▲"
              : "+ Set different start lecture for specific days ▼"}
          </button>
        </div>

        {showDayOverrides && (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-2 border-t">
            {DAYS.map((d) => {
              const val = dayStartSlots[d];
              return (
                <Select
                  key={d}
                  label={d}
                  value={typeof val === "number" ? String(val) : ""}
                  disabled={offDays.includes(d)}
                  onChange={(e) => setDayOverride(d, e.target.value)}
                >
                  <option value="">
                    {offDays.includes(d)
                      ? "Off Day"
                      : `Use default (Lec ${startSlotIndex + 1})`}
                  </option>
                  {shiftSlots.map((s, idx) => (
                    <option key={idx} value={String(idx)}>
                      Lec {idx + 1} ({toHM(s.start)})
                    </option>
                  ))}
                </Select>
              );
            })}
          </div>
        )}

        <div className="flex flex-wrap gap-1.5 text-[11px] text-slate-600">
          {weeklySummary.perDay.map((x) => (
            <span
              key={x.day}
              className={`rounded border px-2 py-0.5 ${x.off ? "bg-rose-50 text-rose-700 border-rose-200" : "bg-white"}`}
            >
              {x.day}: <b>{x.off ? "Off" : x.count}</b>
            </span>
          ))}
        </div>
      </div>

      <div className="mt-4">
        <label className="block text-xs font-bold text-slate-700 mb-2">
          {cfg.institutionType === "school"
            ? "Learning groups / electives (optional)"
            : "Courses / streams"}
        </label>
        <div className="flex flex-wrap gap-2">
          {Array.from(
            new Set([
              ...(cfg.institutionType === "school" ? [] : DEFAULT_COURSES),
              ...courses,
            ]),
          ).map((c) => (
            <label
              key={c}
              className="flex items-center gap-1.5 text-sm bg-white border px-2 py-1 rounded cursor-pointer"
            >
              <input
                type="checkbox"
                checked={courses.includes(c)}
                onChange={() => toggle(c)}
                className="accent-blue-600"
              />
              {c}
            </label>
          ))}
        </div>
        <div className="mt-3 flex gap-2 items-end">
          <TextField
            label="Add a custom course / group"
            value={newCourse}
            onChange={(e) => setNewCourse(e.target.value)}
            placeholder="e.g. Science, Commerce, Robotics"
          />
          <Button
            variant="secondary"
            onClick={() => {
              const value = newCourse.trim();
              if (!value) return;
              setCourses((current) =>
                current.includes(value) ? current : [...current, value],
              );
              setNewCourse("");
            }}
          >
            Add
          </Button>
        </div>
      </div>
    </Modal>
  );
}
