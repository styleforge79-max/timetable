import React from "react";
import type { CustomSlot, ShiftSlotType } from "../lib/types";
import { DEFAULT_CUSTOM_SLOTS, toHM, toMin } from "../lib/scheduler";

interface Props {
  slots: CustomSlot[];
  onChange: (slots: CustomSlot[]) => void;
}

export const SlotTimingEditor: React.FC<Props> = ({ slots, onChange }) => {
  const updateField = (id: string, field: "start" | "end", val: string) => {
    onChange(slots.map((s) => (s.id === id ? { ...s, [field]: val } : s)));
  };

  const toggleShift = (id: string, shift: ShiftSlotType) => {
    onChange(
      slots.map((s) => {
        if (s.id !== id) return s;
        const has = s.shifts.includes(shift);
        return {
          ...s,
          shifts: has ? s.shifts.filter((x) => x !== shift) : [...s.shifts, shift],
        };
      }),
    );
  };

  const addSlot = () => {
    const lastEnd = slots.length ? slots[slots.length - 1].end : "08:00";
    const nextEnd = toHM(toMin(lastEnd) + 55);
    onChange([
      ...slots,
      { id: `slot-${Date.now()}`, start: lastEnd, end: nextEnd, shifts: ["Afternoon"] },
    ]);
  };

  const removeSlot = (id: string) => {
    onChange(slots.filter((s) => s.id !== id));
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-slate-500">
          Har lecture no exact start/end time set karo. Overlap slots ma Morning ane Afternoon banne tick rakho.
        </p>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => onChange(DEFAULT_CUSTOM_SLOTS.map((s) => ({ ...s, shifts: [...s.shifts] })))}
            className="rounded-md border bg-white px-3 py-1.5 text-xs hover:bg-slate-50"
          >
            Load 60-60-55-45 Preset
          </button>
          <button
            type="button"
            onClick={addSlot}
            className="rounded-md border border-indigo-600 bg-white px-3 py-1.5 text-xs text-indigo-600 hover:bg-indigo-50"
          >
            + Add Lecture
          </button>
        </div>
      </div>

      <div className="space-y-2">
        {slots.map((slot, idx) => {
          const dur = toMin(slot.end) - toMin(slot.start);
          const prevEnd = idx > 0 ? toMin(slots[idx - 1].end) : null;
          const breakMins = prevEnd !== null ? toMin(slot.start) - prevEnd : 0;

          return (
            <React.Fragment key={slot.id}>
              {breakMins > 0 && (
                <div className="rounded bg-amber-50 px-3 py-1 text-center text-xs font-medium text-amber-700">
                  Break: {slots[idx - 1].end} – {slot.start} ({breakMins} min)
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-white p-2.5">
                <span className="w-12 text-xs font-semibold text-slate-600">Lec {idx + 1}</span>
                <input
                  type="time"
                  value={slot.start}
                  onChange={(e) => updateField(slot.id, "start", e.target.value)}
                  className="rounded border px-2 py-1 text-xs"
                />
                <span className="text-xs text-slate-400">to</span>
                <input
                  type="time"
                  value={slot.end}
                  onChange={(e) => updateField(slot.id, "end", e.target.value)}
                  className="rounded border px-2 py-1 text-xs"
                />
                <span className={`w-16 text-xs font-medium ${dur < 20 ? "text-red-600" : "text-slate-600"}`}>
                  {dur > 0 ? `${dur} min` : "Invalid"}
                </span>

                <label className="flex items-center gap-1.5 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={slot.shifts.includes("Morning")}
                    onChange={() => toggleShift(slot.id, "Morning")}
                  />
                  Morning
                </label>

                <label className="flex items-center gap-1.5 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={slot.shifts.includes("Afternoon")}
                    onChange={() => toggleShift(slot.id, "Afternoon")}
                  />
                  Afternoon
                </label>

                <button
                  type="button"
                  onClick={() => removeSlot(slot.id)}
                  className="ml-auto text-xs text-red-600 hover:underline"
                >
                  Delete
                </button>
              </div>
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
};
