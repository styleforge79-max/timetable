import type {
  Batch,
  Day,
  Room,
  SchedulingOptions,
  LabReservationRule,
  Subject,
  TimetableEntry,
} from "./types";
import { toMin } from "./timeUtils";
import {
  hasReservedLab,
  isRoomEligible,
  isExtraRoom,
  orderRooms,
  roomAvailableAt,
} from "./roomRules";

export function applyRoomAllocation(
  entries: TimetableEntry[],
  rooms: Room[],
  batches: Batch[],
  options: SchedulingOptions,
  subjects: Subject[] = [],
  labReservationRules?: LabReservationRule[],
): TimetableEntry[] {
  const roomById = new Map(rooms.map((r) => [r.id, r]));
  const subjectById = new Map(subjects.map((s) => [s.id, s]));
  const batchById = new Map(batches.map((b) => [b.id, b]));
  const rules = labReservationRules;
  const reservedLabExists = hasReservedLab(rooms, rules);

  const norm = (s?: string) => (s || "").trim().toLowerCase();
  const divisionOf = (batchId: string, name?: string) => {
    const divs = batchById.get(batchId)?.divisions || [];
    if (!divs.length) return undefined;
    if (!name) return divs[0];
    return divs.find((d) => norm(d.name) === norm(name));
  };

  interface BusySpan {
    start: number;
    end: number;
    roomId: string;
  }
  const busyByDay = new Map<string, BusySpan[]>();

  const spanOf = (e: TimetableEntry) => ({
    start: toMin(e.start),
    end: toMin(e.end),
  });
  const isFree = (day: string, start: number, end: number, roomId: string) => {
    const list = busyByDay.get(day);
    if (!list) return true;
    return !list.some(
      (b) => b.roomId === roomId && b.start < end && start < b.end,
    );
  };
  const take = (day: string, start: number, end: number, roomId: string) => {
    const list = busyByDay.get(day) || [];
    list.push({ start, end, roomId });
    busyByDay.set(day, list);
  };

  const eligibleFor = (e: TimetableEntry, asLab: boolean) => {
    const subject: Subject =
      subjectById.get(e.subjectId) ||
      ({
        id: e.subjectId,
        name: "",
        batchId: e.batchId,
        theoryCredits: 0,
        practicalCredits: 0,
        facultyIds: [],
      } as Subject);
    const batch = batchById.get(e.batchId);
    const division = divisionOf(e.batchId, e.divisionName);
    const slot = spanOf(e);
    return rooms.filter((r) =>
      isRoomEligible(r, {
        subject: { ...subject, subGroup: e.subGroup || subject.subGroup },
        batch,
        division,
        divisionName: e.divisionName,
        group: e.subGroup || subject.subGroup,
        isLab: asLab,
        day: e.day as Day,
        slot,
        lab3Exists: reservedLabExists,
        labReservationRules: rules,
        minimumCapacity: division?.studentCount,
      }),
    );
  };

  const out: TimetableEntry[] = new Array(entries.length);
  const theoryIndices: number[] = [];

  // Step 1: Practicals stay in eligible labs (locked first)
  entries.forEach((e, idx) => {
    if (!e.isLab) {
      theoryIndices.push(idx);
      return;
    }
    const { start, end } = spanOf(e);
    const current = roomById.get(e.roomId);
    const eligibleLabs = eligibleFor(e, true);
    if (
      current &&
      eligibleLabs.some((r) => r.id === current.id) &&
      isFree(e.day, start, end, current.id)
    ) {
      take(e.day, start, end, current.id);
      out[idx] = { ...e, conflict: undefined };
      return;
    }
    const fix = orderRooms(eligibleLabs).find((r) =>
      isFree(e.day, start, end, r.id),
    );
    if (!fix) {
      out[idx] = {
        ...e,
        conflict: "No eligible laboratory is free for this practical",
      };
      return;
    }
    take(e.day, start, end, fix.id);
    out[idx] = { ...e, roomId: fix.id, conflict: undefined };
  });

  // Step 2: Owner-first priority (Required → Morning Fixed → Afternoon Fixed → No Fixed)
  const priorityOf = (e: TimetableEntry) => {
    const div = divisionOf(e.batchId, e.divisionName);
    if (!div?.roomId) return 3;
    if (div.roomRequired) return 0;
    return div.shift === "Afternoon" ? 2 : 1;
  };

  theoryIndices.sort((ia, ib) => {
    const a = entries[ia],
      b = entries[ib];
    const pDiff = priorityOf(a) - priorityOf(b);
    if (pDiff !== 0) return pDiff;
    const gDiff = (a.subGroup ? 1 : 0) - (b.subGroup ? 1 : 0);
    if (gDiff !== 0) return gDiff;
    return toMin(a.start) - toMin(b.start);
  });

  // Pass A: Give every division its OWN fixed classroom whenever it is free & open
  const unassignedTheory: number[] = [];

  for (const idx of theoryIndices) {
    const e = entries[idx];
    const div = divisionOf(e.batchId, e.divisionName);
    const prefRoom = div?.roomId ? roomById.get(div.roomId) : undefined;
    const { start, end } = spanOf(e);

    if (
      prefRoom &&
      prefRoom.type === "Lecture Room" &&
      (div?.studentCount === undefined ||
        (prefRoom.capacity !== undefined &&
          prefRoom.capacity >= div.studentCount)) &&
      roomAvailableAt(prefRoom, e.day as Day, { start, end }) &&
      isFree(e.day, start, end, prefRoom.id)
    ) {
      take(e.day, start, end, prefRoom.id);
      out[idx] = {
        ...e,
        roomId: prefRoom.id,
        preferredRoomId: prefRoom.id,
        temporaryRoom: false,
        conflict: undefined,
      };
      continue;
    }

    unassignedTheory.push(idx);
  }

  // Pass B: Fallback free classroom for remaining lectures (overlap or 2nd parallel group)
  for (const idx of unassignedTheory) {
    const e = entries[idx];
    const div = divisionOf(e.batchId, e.divisionName);
    const preferred = div?.roomId;
    const required = !!(preferred && div?.roomRequired);
    const { start, end } = spanOf(e);

    // If both parallel groups of a split division have theory in the same slot,
    // allow the 2nd group to overflow into a free room instead of double-booking.
    const isSplitOverflow =
      !!e.subGroup && !!preferred && !isFree(e.day, start, end, preferred);
    if (required && !isSplitOverflow) {
      out[idx] = {
        ...e,
        preferredRoomId: preferred,
        conflict: "Required classroom is occupied for this period",
      };
      continue;
    }

    const eligibleClassrooms = eligibleFor(e, false);
    const ordered = orderRooms(eligibleClassrooms, preferred);
    let freeRoom = ordered.find((r) => isFree(e.day, start, end, r.id));

    // Fallback: if room filters blocked all free rooms, pick any open free lecture room
    // so two classes are never double-booked in the same room.
    if (!freeRoom) {
      const openLectureRooms = rooms.filter(
        (r) =>
          r.type === "Lecture Room" &&
          roomAvailableAt(r, e.day as Day, { start, end }) &&
          (div?.studentCount === undefined ||
            (r.capacity !== undefined && r.capacity >= div.studentCount)),
      );
      freeRoom = orderRooms(openLectureRooms, preferred).find((r) =>
        isFree(e.day, start, end, r.id),
      );
    }

    if (freeRoom) {
      take(e.day, start, end, freeRoom.id);
      out[idx] = {
        ...e,
        roomId: freeRoom.id,
        preferredRoomId: preferred,
        temporaryRoom:
          (!!preferred && freeRoom.id !== preferred) || isExtraRoom(freeRoom),
        conflict: undefined,
      };
      continue;
    }

    if (options.theoryInEmptyLabs) {
      const freeLab = orderRooms(eligibleFor(e, true)).find((r) =>
        isFree(e.day, start, end, r.id),
      );
      if (freeLab) {
        take(e.day, start, end, freeLab.id);
        out[idx] = {
          ...e,
          roomId: freeLab.id,
          preferredRoomId: preferred,
          temporaryRoom: true,
          conflict: undefined,
        };
        continue;
      }
    }

    out[idx] = {
      ...e,
      preferredRoomId: preferred,
      conflict: "No eligible classroom is free for this lecture",
    };
  }

  return out;
}
