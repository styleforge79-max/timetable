import type {
  Batch,
  Day,
  Faculty,
  Room,
  Subject,
  TimetableEntry,
} from "./types";
import type { SlotDef } from "./scheduler";
import { buildGridView, type GridSource, type GridView } from "./gridExport";

export type ExportScope = "all" | "division" | "batch" | "faculty" | "room";

export interface ViewBuildInput {
  entries: TimetableEntry[];
  slots: SlotDef[];
  days: Day[];
  subjects: Subject[];
  faculties: Faculty[];
  rooms: Room[];
  batches: Batch[];
  recess?: { start: string; end: string };
  subtitle: string;
}

export function divisionOptionsOf(batches: Batch[]) {
  const opts: { value: string; label: string }[] = [];
  for (const b of batches) {
    if (b.divisions?.length)
      for (const d of b.divisions)
        opts.push({
          value: `${b.id}|${d.name}`,
          label: `${b.name} • ${d.name}`,
        });
    else opts.push({ value: `${b.id}|`, label: b.name });
  }
  return opts;
}

/**
 * Builds the export views for a scope — shared by the automatic, manual and
 * proxy timetables so every download offers the same filters.
 */
export function buildScopedViews(
  input: ViewBuildInput,
  scope: ExportScope,
  target: string,
): GridView[] {
  const src: GridSource = {
    entries: input.entries,
    slots: input.slots,
    days: input.days,
    subjects: input.subjects,
    faculties: input.faculties,
    rooms: input.rooms,
    batches: input.batches,
    recess: input.recess,
  };
  const divisions = divisionOptionsOf(input.batches);
  const nameOf = <T extends { id: string; name: string }>(l: T[], id: string) =>
    l.find((x) => x.id === id)?.name || id;

  const divisionView = (value: string): GridView => {
    const [bId, dName] = value.split("|");
    const label = divisions.find((o) => o.value === value)?.label || value;
    return buildGridView(src, {
      title: `Division Timetable — ${label}`,
      subtitle: input.subtitle,
      filter: (e) => e.batchId === bId && (e.divisionName || "") === dName,
    });
  };
  const batchView = (id: string) =>
    buildGridView(src, {
      title: `Class / Batch Timetable — ${nameOf(input.batches, id)}`,
      subtitle: input.subtitle,
      filter: (e) => e.batchId === id,
    });
  const facultyView = (id: string) =>
    buildGridView(src, {
      title: `Faculty Timetable — ${nameOf(input.faculties, id)}`,
      subtitle: input.subtitle,
      filter: (e) => e.facultyId === id,
      hideFaculty: true,
    });
  const roomView = (id: string) =>
    buildGridView(src, {
      title: `Room Timetable — ${nameOf(input.rooms, id)}`,
      subtitle: `${input.subtitle} • FREE marks an unoccupied period`,
      filter: (e) => e.roomId === id,
      hideRoom: true,
      freeLabel: "FREE",
    });

  if (scope === "division")
    return target
      ? [divisionView(target)]
      : divisions.map((o) => divisionView(o.value));
  if (scope === "batch")
    return target
      ? [batchView(target)]
      : input.batches.map((b) => batchView(b.id));
  if (scope === "faculty")
    return target
      ? [facultyView(target)]
      : input.faculties
          .filter((f) => input.entries.some((e) => e.facultyId === f.id))
          .map((f) => facultyView(f.id));
  if (scope === "room")
    return target ? [roomView(target)] : input.rooms.map((r) => roomView(r.id));

  const all: GridView[] = [
    buildGridView(src, {
      title: "College Timetable",
      subtitle: input.subtitle,
    }),
  ];
  for (const o of divisions) all.push(divisionView(o.value));
  for (const b of input.batches) all.push(batchView(b.id));
  for (const f of input.faculties)
    if (input.entries.some((e) => e.facultyId === f.id))
      all.push(facultyView(f.id));
  for (const r of input.rooms) all.push(roomView(r.id));
  return all;
}
