import { scopeLabel } from "@/lib/groupScope";
import type { ReactNode } from "react";
import type { Batch, Day, Faculty, Room, Subject, TimetableEntry } from "../lib/types";
import type { SlotDef } from "../lib/scheduler";
import { toHM, toMin } from "../lib/timeUtils";
import { facultyColor, lectureCardStyle } from "../lib/facultyColors";

export interface GridProps {
  entries: TimetableEntry[];
  slots: SlotDef[];
  days: Day[];
  subjects: Subject[];
  faculties: Faculty[];
  rooms: Room[];
  batches: Batch[];
  recess?: { start: string; end: string };
  /** Text shown in empty cells (e.g. "FREE" for a room-wise view). */
  freeLabel?: string;
  hideFaculty?: boolean;
  hideRoom?: boolean;
  selectedId?: string;
  onCellClick?: (slot: { day: Day; start: number; end: number }) => void;
  onEntryClick?: (entry: TimetableEntry) => void;
  /** Enables HTML5 drag/drop of lectures between cells. */
  onEntryDragStart?: (entry: TimetableEntry) => void;
  onCellDrop?: (slot: { day: Day; start: number; end: number }) => void;
  badge?: (entry: TimetableEntry) => ReactNode;

}

const byId = <T extends { id: string }>(list: T[]) => new Map(list.map((i) => [i.id, i]));

/**
 * The shared on-screen timetable grid. Reused by the automatic, manual and
 * proxy timetables so every view (and every export) looks identical.
 */
export function TimetableGrid(props: GridProps) {
  const s = byId(props.subjects), f = byId(props.faculties), r = byId(props.rooms), b = byId(props.batches);
  const rs = props.recess?.start ? toMin(props.recess.start) : -1;
  const re = props.recess?.end ? toMin(props.recess.end) : -1;
  const isRecess = (slot: SlotDef) => rs >= 0 && re >= 0 && !(slot.end <= rs || slot.start >= re);

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-xs">
        <thead>
          <tr>
            <th className="border border-slate-300 bg-slate-100 px-2 py-2 w-24">Time</th>
            {props.days.map((d) => (
              <th key={d} className="border border-slate-300 bg-slate-100 px-2 py-2">{d}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {props.slots.map((slot) => (
            <tr key={slot.start}>
              <td className="border border-slate-300 bg-slate-50 px-2 py-2 text-center font-semibold whitespace-nowrap">
                {toHM(slot.start)}–{toHM(slot.end)}
              </td>
              {props.days.map((day) => {
                if (isRecess(slot)) {
                  return (
                    <td key={day} className="border border-slate-300 bg-amber-50 text-amber-800 italic text-center px-2 py-2">
                      Recess
                    </td>
                  );
                }
                const cell = props.entries.filter(
                  (e) => e.day === day && toMin(e.start) <= slot.start && toMin(e.end) > slot.start,
                );
                return (
                  <td
                    key={day}
                    onClick={() => !cell.length && props.onCellClick?.({ day, start: slot.start, end: slot.end })}
                    onDragOver={(ev) => { if (props.onCellDrop) ev.preventDefault(); }}
                    onDrop={() => props.onCellDrop?.({ day, start: slot.start, end: slot.end })}
                    className={`border border-slate-300 align-top p-1 min-h-16 ${!cell.length && props.onCellClick ? "cursor-pointer hover:bg-indigo-50" : ""}`}
                  >

                    {!cell.length && (
                      <div className={`text-center py-2 ${props.freeLabel ? "text-emerald-700 bg-emerald-50 rounded" : "text-slate-300"}`}>
                        {props.freeLabel || (props.onCellClick ? "+" : "")}
                      </div>
                    )}
                    <div className="flex flex-col gap-1">
                      {cell.map((e) => {
                        const color = facultyColor(f.get(e.facultyId), e.facultyId);
                        return (
                          <button
                            key={e.id}
                            type="button"
                            onClick={(ev) => { ev.stopPropagation(); props.onEntryClick?.(e); }}
                            draggable={!!props.onEntryDragStart}
                            onDragStart={() => props.onEntryDragStart?.(e)}

                            style={lectureCardStyle(color)}
                            className={`text-left rounded border px-1.5 py-1 leading-tight w-full ${props.selectedId === e.id ? "ring-2 ring-indigo-600" : ""}`}
                          >
                            <div className="font-semibold">
                              {s.get(e.subjectId)?.name || "—"}{e.isLab ? " (Lab)" : ""}
                            </div>
                            {!props.hideFaculty && <div>{f.get(e.facultyId)?.name || "—"}</div>}
                            <div className="opacity-80">
                              {[b.get(e.batchId)?.name, e.divisionName, scopeLabel(b.get(e.batchId), e.divisionName, e.subGroup)].filter(Boolean).join(" • ")}
                            </div>
                            {!props.hideRoom && (
                              <div className="opacity-80">
                                {r.get(e.roomId)?.name || "—"}{e.temporaryRoom ? " [Temp]" : ""}
                              </div>
                            )}
                            {props.badge?.(e)}
                          </button>
                        );
                      })}
                      {/* Parallel sessions: a cell may hold any number of lectures. */}
                      {!!cell.length && props.onCellClick && (
                        <button
                          type="button"
                          onClick={(ev) => { ev.stopPropagation(); props.onCellClick?.({ day, start: slot.start, end: slot.end }); }}
                          className="w-full rounded border border-dashed border-indigo-300 text-indigo-600 hover:bg-indigo-50 text-[11px] py-0.5"
                        >
                          + Add Lecture
                        </button>
                      )}
                    </div>
                  </td>
                );

              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
