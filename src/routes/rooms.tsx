import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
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
import type { Batch, Room, RoomType, Day } from "../lib/types";
import { DAYS } from "../lib/types";
import { classKey } from "../lib/roomRules";

export const Route = createFileRoute("/rooms")({
  head: () => ({
    meta: [
      { title: "Rooms & Lab Rules — College Timetable" },
      {
        name: "description",
        content:
          "Manage lecture rooms and computer labs with capacity, availability and eligibility rules.",
      },
      {
        property: "og:title",
        content: "Rooms & Lab Rules — College Timetable",
      },
      {
        property: "og:description",
        content:
          "Manage lecture rooms and computer labs with capacity, availability and eligibility rules.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: RoomsPage,
});

const parseList = (v: string) =>
  v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
const showList = (v?: string[]) => (v || []).join(", ");

function RoomsPage() {
  const { items, add, update, remove } = useCollection<Room>("rooms");
  const batches = useCollection<Batch>("batches");

  const [name, setName] = useState("");
  const [type, setType] = useState<RoomType>("Lecture Room");
  const [capacity, setCapacity] = useState<number>(60);
  const [editing, setEditing] = useState<Room | null>(null);

  const ruleCount = (r: Room) =>
    [
      r.allowedDepartments,
      r.allowedPrograms,
      r.allowedCourses,
      r.allowedSemesters,
      r.allowedDivisions,
      r.allowedSubjectIds,
    ].filter((l) => l && l.length).length +
    (r.availableDays?.length ? 1 : 0) +
    (r.availableStart || r.availableEnd ? 1 : 0);

  return (
    <AppShell>
      <PageHeader
        title="Rooms & Labs"
        subtitle="Lecture rooms and computer labs, with optional eligibility restrictions."
      />
      <Card className="p-5 mb-6">
        <form
          className="flex gap-3 items-end flex-wrap"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!name.trim()) return;
            await add({
              name: name.trim(),
              type,
              capacity: Number(capacity) || 0,
              priority: 0,
            });
            setName("");
          }}
        >
          <TextField
            label="Room name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. A-101"
          />
          <Select
            label="Type"
            value={type}
            onChange={(e) => setType(e.target.value as RoomType)}
          >
            <option>Lecture Room</option>
            <option>Computer Lab</option>
          </Select>
          <TextField
            label="Capacity"
            type="number"
            min={0}
            value={capacity}
            onChange={(e) => setCapacity(Number(e.target.value))}
          />
          <Button type="submit">Add Room</Button>
        </form>
      </Card>

      <Card>
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-slate-600">
            <tr>
              <th className="text-left p-3">Name</th>
              <th className="text-left p-3">Type</th>
              <th className="p-3">Capacity</th>
              <th className="p-3">Priority</th>
              <th className="text-left p-3">Eligibility rules</th>
              <th className="p-3 w-32"></th>
            </tr>
          </thead>
          <tbody>
            {items.map((r) => (
              <tr key={r.id} className="border-t">
                <td className="p-3 font-medium">{r.name}</td>
                <td className="p-3">
                  <span
                    className={`px-2 py-1 rounded text-xs ${r.type === "Computer Lab" ? "bg-emerald-100 text-emerald-800" : "bg-blue-100 text-blue-800"}`}
                  >
                    {r.type}
                  </span>
                </td>
                <td className="p-3 text-center">{r.capacity || "—"}</td>
                <td className="p-3 text-center">{r.priority || 0}</td>
                <td className="p-3 text-xs text-slate-600">
                  {ruleCount(r) ? (
                    `${ruleCount(r)} rule(s) — restricted`
                  ) : (
                    <span className="text-slate-400">Open to all classes</span>
                  )}
                </td>
                <td className="p-3 text-right">
                  <div className="inline-flex gap-1">
                    <IconButton title="Edit" onClick={() => setEditing(r)}>
                      ✎
                    </IconButton>
                    <IconButton
                      variant="danger"
                      title="Delete"
                      onClick={() => {
                        if (confirm(`Delete room "${r.name}"?`)) remove(r.id);
                      }}
                    >
                      🗑
                    </IconButton>
                  </div>
                </td>
              </tr>
            ))}
            {!items.length && (
              <tr>
                <td colSpan={6} className="p-6 text-center text-slate-400">
                  No rooms yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>

      {editing && (
        <EditRoomModal
          key={editing.id}
          room={editing}
          batches={batches.items}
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

function EditRoomModal({
  room,
  batches,
  onClose,
  onSave,
}: {
  room: Room;
  batches: Batch[];
  onClose: () => void;
  onSave: (p: Partial<Room>) => Promise<void>;
}) {
  const [name, setName] = useState(room.name);
  const [type, setType] = useState<RoomType>(room.type);
  const [capacity, setCapacity] = useState(room.capacity || 0);
  const [priority, setPriority] = useState(room.priority || 0);
  const [departments, setDepartments] = useState(
    showList(room.allowedDepartments),
  );
  const [programs, setPrograms] = useState(showList(room.allowedPrograms));
  const [courses, setCourses] = useState(showList(room.allowedCourses));
  const [semesters, setSemesters] = useState(showList(room.allowedSemesters));
  const [days, setDays] = useState<Day[]>(room.availableDays || []);
  const [availableStart, setAvailableStart] = useState(
    room.availableStart || "",
  );
  const [availableEnd, setAvailableEnd] = useState(room.availableEnd || "");

  // Every batch × division pair, straight from the existing configuration.
  const allClassOptions = useMemo(() => {
    const out: { key: string; label: string }[] = [];
    for (const b of batches) {
      const divs = b.divisions?.length
        ? b.divisions
        : [{ name: "" } as { name: string }];
      for (const d of divs)
        out.push({
          key: classKey(b.id, d.name),
          label: `${b.name}${d.name ? ` - ${d.name}` : ""}`,
        });
    }
    return out;
  }, [batches]);

  // Backward compatibility: map legacy free-text division names onto the structured keys.
  const initialKeys = useMemo(() => {
    if (room.allowedClassKeys?.length) return room.allowedClassKeys;
    if (room.allowedDivisions?.length) {
      return allClassOptions
        .filter((o) =>
          room.allowedDivisions!.some(
            (d) => o.label.endsWith(`- ${d}`) || o.label === d,
          ),
        )
        .map((o) => o.key);
    }
    return [];
  }, [room, allClassOptions]);

  const [allClasses, setAllClasses] = useState(
    room.allowAllClasses ??
      (!room.allowedClassKeys?.length && !room.allowedDivisions?.length),
  );
  const [classKeys, setClassKeys] = useState<string[]>(initialKeys);

  const toggleDay = (d: Day) =>
    setDays((p) => (p.includes(d) ? p.filter((x) => x !== d) : [...p, d]));
  const toggleClass = (k: string) =>
    setClassKeys((p) => (p.includes(k) ? p.filter((x) => x !== k) : [...p, k]));

  return (
    <Modal
      open
      onClose={onClose}
      title={`Edit Room — ${room.name}`}
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() =>
              onSave({
                name: name.trim() || room.name,
                type,
                capacity: Number(capacity) || 0,
                priority: Number(priority) || 0,
                allowedDepartments: parseList(departments),
                allowedPrograms: parseList(programs),
                allowedCourses: parseList(courses),
                allowedSemesters: parseList(semesters),
                allowAllClasses: allClasses,
                allowedClassKeys: allClasses ? [] : classKeys,
                allowedDivisions: [], // replaced by the structured selection
                availableDays: days,
                availableStart,
                availableEnd,
              })
            }
          >
            Save
          </Button>
        </>
      }
    >
      <div className="grid md:grid-cols-2 gap-3">
        <TextField
          label="Room name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Select
          label="Type"
          value={type}
          onChange={(e) => setType(e.target.value as RoomType)}
        >
          <option>Lecture Room</option>
          <option>Computer Lab</option>
        </Select>
        <TextField
          label="Capacity"
          type="number"
          value={capacity}
          onChange={(e) => setCapacity(Number(e.target.value))}
        />
        <TextField
          label="Priority (higher = preferred)"
          type="number"
          value={priority}
          onChange={(e) => setPriority(Number(e.target.value))}
        />
      </div>

      <div className="mt-5 border-t pt-4">
        <div className="flex items-center justify-between mb-2">
          <div className="font-semibold text-sm">Class / Batch Eligibility</div>
          <div className="flex gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                setAllClasses(false);
                setClassKeys(allClassOptions.map((o) => o.key));
              }}
            >
              Select All
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                setAllClasses(false);
                setClassKeys([]);
              }}
            >
              Clear All
            </Button>
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm mb-3">
          <input
            type="checkbox"
            checked={allClasses}
            onChange={(e) => setAllClasses(e.target.checked)}
            className="accent-indigo-600"
          />
          <b>All Classes / Batches</b>
          <span className="text-xs text-slate-500">
            (general-purpose room — still subject to the other rules)
          </span>
        </label>
        {!allClasses && (
          <div className="grid sm:grid-cols-2 md:grid-cols-3 gap-1.5 max-h-56 overflow-auto p-1">
            {allClassOptions.map((o) => (
              <label
                key={o.key}
                className="flex items-center gap-2 text-sm border rounded px-2 py-1 bg-white cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={classKeys.includes(o.key)}
                  onChange={() => toggleClass(o.key)}
                  className="accent-indigo-600"
                />
                {o.label}
              </label>
            ))}
            {!allClassOptions.length && (
              <div className="text-xs text-slate-400">
                No batches/divisions configured yet.
              </div>
            )}
          </div>
        )}
      </div>

      <div className="mt-5 border-t pt-4">
        <div className="font-semibold text-sm mb-1">
          Other eligibility rules
        </div>
        <p className="text-xs text-slate-500 mb-3">
          Comma-separated. Leave a field empty to allow everything for that
          dimension.
        </p>
        <div className="grid md:grid-cols-2 gap-3">
          <TextField
            label="Allowed departments"
            value={departments}
            onChange={(e) => setDepartments(e.target.value)}
            placeholder="e.g. Computer Science, IT"
          />
          <TextField
            label="Allowed programs"
            value={programs}
            onChange={(e) => setPrograms(e.target.value)}
            placeholder="e.g. Science, Humanities, Computing"
          />
          <TextField
            label="Allowed courses / specializations"
            value={courses}
            onChange={(e) => setCourses(e.target.value)}
            placeholder="e.g. Robotics, Biology, Advanced Maths"
          />
          <TextField
            label="Allowed semesters"
            value={semesters}
            onChange={(e) => setSemesters(e.target.value)}
            placeholder="e.g. 3, 5"
          />
        </div>
      </div>

      <div className="mt-5 border-t pt-4">
        <div className="font-semibold text-sm mb-3">
          Room availability{" "}
          <span className="font-normal text-xs text-slate-500">
            (extra classrooms available only from a certain time)
          </span>
        </div>
        <div className="flex flex-wrap gap-2 mb-3">
          {DAYS.map((d) => (
            <label
              key={d}
              className={`px-2.5 py-1.5 rounded border text-sm cursor-pointer ${days.includes(d) ? "bg-indigo-600 text-white border-indigo-600" : "bg-white text-slate-600"}`}
            >
              <input
                type="checkbox"
                className="hidden"
                checked={days.includes(d)}
                onChange={() => toggleDay(d)}
              />
              {d}
            </label>
          ))}
          <span className="text-xs text-slate-400 self-center">
            (none selected = every working day)
          </span>
        </div>
        <div className="flex gap-3">
          <TextField
            label="Available from"
            type="time"
            value={availableStart}
            onChange={(e) => setAvailableStart(e.target.value)}
          />
          <TextField
            label="Available until"
            type="time"
            value={availableEnd}
            onChange={(e) => setAvailableEnd(e.target.value)}
          />
        </div>
      </div>
    </Modal>
  );
}
