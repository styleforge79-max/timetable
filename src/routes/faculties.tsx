import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { AppShell } from "../components/AppShell";
import { PageHeader, Card, Button, TextField, Select, Modal, IconButton } from "../components/ui-kit";
import { useCollection } from "../lib/useCollection";
import { defaultAvailability } from "../lib/scheduler";
import { DAYS, type Faculty, type ShiftType, type FacultyAvailabilityWindow, type Day } from "../lib/types";
import { facultyColor, FACULTY_PALETTE } from "../lib/facultyColors";

function ColorPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex flex-col gap-1 text-sm">
      <span className="text-slate-600">Timetable colour</span>
      <div className="flex items-center gap-2 flex-wrap">
        {FACULTY_PALETTE.map((c) => (
          <button key={c} type="button" title={c} onClick={() => onChange(c)}
            className={`h-6 w-6 rounded-full border-2 ${value.toLowerCase() === c ? "border-slate-900" : "border-white"} shadow-sm`}
            style={{ backgroundColor: c }} />
        ))}
        <input type="color" value={value} onChange={(e) => onChange(e.target.value)}
          className="h-8 w-10 rounded border border-slate-300 bg-white" title="Custom colour" />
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
  const [name, setName] = useState("");
  const [shift, setShift] = useState<ShiftType>("Morning");
  const [maxCredits, setMaxCredits] = useState<number>(20);
  const [extraAfternoon, setExtraAfternoon] = useState<boolean>(false);
  const [color, setColor] = useState<string>(FACULTY_PALETTE[0]);
  const [editing, setEditing] = useState<Faculty | null>(null);

  return (
    <AppShell>
      <PageHeader title="Faculties" subtitle="Set shift, max credits, and availability. Visiting faculty get priority scheduling." />
      <Card className="p-5 mb-6">
        <form className="flex flex-col gap-4" onSubmit={async (e) => {
          e.preventDefault();
          if (!name.trim()) return;
          await add({ 
            name: name.trim(), 
            color,
            shift, 
            maxCredits: Number(maxCredits),
            extraAfternoon: shift === "Morning" ? extraAfternoon : false,
            availability: defaultAvailability(shift), 
            unavailableDates: [] 
          });
          setName("");
          setShift("Morning");
          setMaxCredits(20);
          setExtraAfternoon(false);
          setColor(FACULTY_PALETTE[0]);
        }}>
          <div className="flex gap-3 items-end flex-wrap">
            <TextField label="Faculty name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Prof. Sharma" />
            <Select label="Shift" value={shift} onChange={(e) => setShift(e.target.value as ShiftType)}>
              <option>Morning</option><option>Afternoon</option><option>Visiting</option>
            </Select>
            <TextField label="Max Credits" type="number" value={maxCredits.toString()} onChange={(e) => setMaxCredits(Number(e.target.value))} />
            <ColorPicker value={color} onChange={setColor} />
            <Button type="submit">Add Faculty</Button>
          </div>
          
          {shift === "Morning" && (
            <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
              <input type="checkbox" checked={extraAfternoon} onChange={(e) => setExtraAfternoon(e.target.checked)} className="h-4 w-4" />
              Can take extra lectures in Afternoon?
            </label>
          )}
        </form>
      </Card>

      <div className="space-y-4">
        {items.map((f) => (
          <FacultyCard key={f.id} faculty={f}
            onEdit={() => setEditing(f)}
            onUpdate={(p) => update(f.id, p)}
            onDelete={() => { if (confirm(`Delete faculty "${f.name}"?`)) remove(f.id); }} />
        ))}
        {!items.length && <div className="text-center text-slate-400 py-10">No faculties yet.</div>}
      </div>

      {editing && (
        <EditFacultyModal key={editing.id} faculty={editing}
          onClose={() => setEditing(null)}
          onSave={async (patch) => { await update(editing.id, patch); setEditing(null); }} />
      )}
    </AppShell>
  );
}

function FacultyCard({ faculty, onUpdate, onDelete, onEdit }: {
  faculty: Faculty; onUpdate: (p: Partial<Faculty>) => void; onDelete: () => void; onEdit: () => void;
}) {
  const [day, setDay] = useState<Day>("Tue");
  const [start, setStart] = useState("10:00");
  const [end, setEnd] = useState("12:00");

  const addWindow = () => {
    const w: FacultyAvailabilityWindow = { day, start, end };
    onUpdate({ availability: [...faculty.availability, w] });
  };
  const removeWindow = (i: number) => {
    onUpdate({ availability: faculty.availability.filter((_, idx) => idx !== i) });
  };

  return (
    <Card className="p-5">
      <div className="flex justify-between items-start mb-3">
        <div>
          <div className="font-semibold text-lg flex items-center gap-2">
            <span className="h-4 w-4 rounded-full border border-slate-300" style={{ backgroundColor: facultyColor(faculty) }} />
            {faculty.name}
          </div>
          <div className="text-xs text-slate-500 mt-1">
            Shift: <b className="text-slate-700">{faculty.shift}</b> 
            • Morning Credits: <b className="text-slate-700">{faculty.maxCredits ?? "—"}</b>
            • Afternoon Credits: <b className="text-slate-700">{faculty.afternoonCredits ?? "0"}</b>
          </div>
        </div>
        <div className="flex gap-1">
          <IconButton title="Edit details" onClick={onEdit}>✎</IconButton>
          <IconButton variant="danger" title="Delete" onClick={onDelete}>🗑</IconButton>
        </div>
      </div>

      <div className="mb-3">
        <div className="text-xs text-slate-500 mb-2">Availability windows</div>
        <div className="flex flex-wrap gap-2">
          {faculty.availability.map((w, i) => (
            <span key={i} className="px-2 py-1 bg-slate-100 rounded text-xs flex items-center gap-2">
              {w.day} {w.start}–{w.end}
              <button onClick={() => removeWindow(i)} className="text-red-600 hover:text-red-800">×</button>
            </span>
          ))}
          {!faculty.availability.length && <span className="text-xs text-slate-400">None — add below.</span>}
        </div>
      </div>

      <div className="flex gap-2 items-end">
        <Select label="Day" value={day} onChange={(e) => setDay(e.target.value as Day)}>
          {DAYS.map((d) => <option key={d}>{d}</option>)}
        </Select>
        <TextField label="Start" type="time" value={start} onChange={(e) => setStart(e.target.value)} />
        <TextField label="End" type="time" value={end} onChange={(e) => setEnd(e.target.value)} />
        <Button variant="secondary" onClick={addWindow}>Add window</Button>
      </div>
    </Card>
  );
}

function EditFacultyModal({ faculty, onClose, onSave }: {
  faculty: Faculty; onClose: () => void; onSave: (p: Partial<Faculty>) => Promise<void>;
}) {
  const [name, setName] = useState(faculty.name);
  const [shift, setShift] = useState<ShiftType>(faculty.shift);
  const [maxCredits, setMaxCredits] = useState<number>(faculty.maxCredits || 20);
  
  // 1. આ નવી લાઈન ઉમેરો
  const [afternoonCredits, setAfternoonCredits] = useState<number>(faculty.afternoonCredits || 0);
  
  const [extraAfternoon, setExtraAfternoon] = useState<boolean>(faculty.extraAfternoon || false);
  const [color, setColor] = useState<string>(facultyColor(faculty));
  const [resetAvail, setResetAvail] = useState(false);

  return (
    <Modal open onClose={onClose} title={`Edit: ${faculty.name}`}
      footer={<>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button onClick={() => {
          const patch: Partial<Faculty> = { 
            name: name.trim() || faculty.name, 
            color,
            shift,
            maxCredits: Number(maxCredits),
            // 2. અહીં afternoonCredits ને પ్యాచ్ માં ઉમેરો
            afternoonCredits: Number(afternoonCredits),
            extraAfternoon: shift === "Morning" ? extraAfternoon : false
          };
          if (resetAvail || shift !== faculty.shift) patch.availability = defaultAvailability(shift);
          onSave(patch);
        }}>Save</Button>
      </>}>
      <div className="flex flex-col gap-3">
        <TextField label="Faculty name" value={name} onChange={(e) => setName(e.target.value)} />
        <Select label="Shift" value={shift} onChange={(e) => setShift(e.target.value as ShiftType)}>
          <option>Morning</option><option>Afternoon</option><option>Visiting</option>
        </Select>
        <ColorPicker value={color} onChange={setColor} />
        <TextField label="Morning Max Credits" type="number" value={maxCredits.toString()} onChange={(e) => setMaxCredits(Number(e.target.value))} />
        
        {/* 3. આ ફિલ્ડ ઉમેરો */}
        <TextField label="Afternoon Max Credits" type="number" value={afternoonCredits.toString()} onChange={(e) => setAfternoonCredits(Number(e.target.value))} />
        
        {shift === "Morning" && (
          <label className="flex items-center gap-2 text-sm font-medium text-slate-700 border p-2 rounded bg-slate-50">
            <input type="checkbox" checked={extraAfternoon} onChange={(e) => setExtraAfternoon(e.target.checked)} className="h-4 w-4" />
            Can take extra lectures in Afternoon?
          </label>
        )}
        {/* ... બાકીનું Modal નો કોડ ... */}
      </div>
    </Modal>
  );
}