/**
 * Isolated one-day timetable generator. It only returns a new Special Day plan;
 * callers persist it separately and never write to main/manual timetables.
 */
import type {
  Batch,
  Day,
  Division,
  Faculty,
  LabReservationRule,
  Room,
  Subject,
  TimetableEntry,
} from "./types";
import type { SlotDef } from "./scheduler";
import {
  buildNeeds,
  needDivisionName,
  needGroup,
  toHM,
  toMin,
  type LectureNeed,
} from "./scheduler";
import { groupsOverlap } from "./groupScope";
import { UNSUPERVISED_FACULTY_ID } from "./manualEngine";
import {
  hasReservedLab,
  isRoomEligible,
  lab3Exists,
  orderRooms,
} from "./roomRules";

export const GENERAL_PROXY_SUBJECT_ID = "__GENERAL_PROXY__";
export const isGeneralProxySubject = (subjectId?: string) =>
  subjectId === GENERAL_PROXY_SUBJECT_ID;

export type FacultyDayMode = "full" | "off" | "custom";
export interface FacultyDayConfig {
  mode: FacultyDayMode;
  start?: string;
  end?: string;
}
export interface SpecialDaySession {
  name: "Morning" | "Afternoon";
  slots: SlotDef[];
}
export interface SpecialDayInput {
  day: Day;
  subjects: Subject[];
  faculties: Faculty[];
  rooms: Room[];
  batches: Batch[];
  labReservationRules?: LabReservationRule[];
  sessions: SpecialDaySession[];
  /** Honor Faculty availability windows and Morning/Afternoon session boundaries. */
  respectRegularShiftWindows?: boolean;
  /** Legacy alias retained for callers compiled against the prior engine API. */
  respectAvailability?: boolean;
  /** Honor per-division offDays, dayStartSlots/startSlotIndex, and maxEndTime. */
  respectDivisionWindows?: boolean;
  maxPerFaculty?: number;
  facultyIds?: string[];
  facultySchedule?: Record<string, FacultyDayConfig>;
  classKeys?: string[];
  blockedRoomIds?: string[];
  allowClassProxy?: boolean;
  allowGeneralProxy?: boolean;
  allowClubbing?: boolean;
  bifurcateGroups?: boolean;
  allowTheoryInFreeLabs?: boolean;
  allowUnsupervisedLab?: boolean;
}
export interface SpecialDaySkip {
  subject: string;
  faculty: string;
  divisionLabel: string;
  reason: string;
}
export interface SpecialDayEntryMeta {
  tag:
    | "Regular"
    | "Class Proxy"
    | "General Proxy"
    | "Clubbed"
    | "Unsupervised Lab";
  note?: string;
}
export interface SpecialDayResult {
  entries: TimetableEntry[];
  skipped: SpecialDaySkip[];
  entryMeta: Record<string, SpecialDayEntryMeta>;
}

interface Busy {
  start: number;
  end: number;
}
const overlaps = (a: Busy, b: Busy) => a.start < b.end && b.start < a.end;
const slotKey = (slot: Busy) => `${slot.start}-${slot.end}`;
const divisionKey = (batchId: string, divisionName: string) =>
  `${batchId}::${divisionName}`;
const needKey = (need: LectureNeed) =>
  `${divisionKey(need.subject.batchId, needDivisionName(need))}::${needGroup(need)}::${need.subject.id}`;
const push = (map: Map<string, Busy[]>, key: string, slot: Busy) => {
  const list = map.get(key) || [];
  list.push(slot);
  map.set(key, list);
};
const isBusy = (map: Map<string, Busy[]>, key: string, slot: Busy) =>
  (map.get(key) || []).some((busy) => overlaps(busy, slot));

function regularAvailableAt(faculty: Faculty, day: Day, slot: Busy) {
  const windows = (faculty.availability || []).filter(
    (window) => window.day === day,
  );
  return windows.some(
    (window) =>
      toMin(window.start) <= slot.start && toMin(window.end) >= slot.end,
  );
}

function sessionSlotsFor(
  sessions: SpecialDaySession[],
  division: Division | undefined,
  respectRegularShiftWindows: boolean,
): SlotDef[] {
  const selected =
    respectRegularShiftWindows && division
      ? sessions.filter((session) => session.name === division.shift)
      : sessions;
  const unique = new Map<string, SlotDef>();
  for (const session of selected) {
    for (const slot of session.slots) unique.set(slotKey(slot), slot);
  }
  return [...unique.values()].sort(
    (a, b) => a.start - b.start || a.end - b.end,
  );
}

function slotsForDivision(
  slots: SlotDef[],
  division: Division | undefined,
  day: Day,
  respectDivisionWindows: boolean,
): SlotDef[] {
  if (!respectDivisionWindows || !division) return slots;
  if (division.offDays?.includes(day)) return [];
  const dayStart = division.dayStartSlots?.[day];
  const startIndex =
    typeof dayStart === "number" && dayStart >= 0
      ? dayStart
      : typeof division.startSlotIndex === "number" &&
          division.startSlotIndex > 0
        ? division.startSlotIndex
        : 0;
  let allowed = startIndex > 0 ? slots.slice(startIndex) : slots;
  if (division.maxEndTime?.trim()) {
    const cutoff = toMin(division.maxEndTime);
    if (cutoff > 0) allowed = allowed.filter((slot) => slot.end <= cutoff);
  }
  return allowed;
}

export function generateSpecialDay(input: SpecialDayInput): SpecialDayResult {
  const {
    day,
    subjects,
    faculties,
    rooms,
    batches,
    sessions,
    maxPerFaculty = 0,
    facultySchedule,
    allowClassProxy = false,
    allowGeneralProxy = false,
    allowClubbing = false,
    bifurcateGroups = true,
    allowTheoryInFreeLabs = true,
    allowUnsupervisedLab = false,
    respectDivisionWindows = true,
  } = input;
  const respectRegularShiftWindows =
    input.respectRegularShiftWindows ?? input.respectAvailability ?? false;
  const blockedRooms = new Set(input.blockedRoomIds || []);
  const activeRooms = rooms.filter((room) => !blockedRooms.has(room.id));
  const activeLabs = activeRooms.filter((room) => room.type === "Computer Lab");
  const reservedLabExists =
    lab3Exists(activeRooms) ||
    hasReservedLab(activeRooms, input.labReservationRules);
  const legacyFacultyFilter = input.facultyIds?.length
    ? new Set(input.facultyIds)
    : null;
  const classFilter = input.classKeys?.length ? new Set(input.classKeys) : null;

  const facultyBusy = new Map<string, Busy[]>();
  const roomBusy = new Map<string, Busy[]>();
  const entries: TimetableEntry[] = [];
  const skipped: SpecialDaySkip[] = [];
  const entryMeta: Record<string, SpecialDayEntryMeta> = {};
  const facultyDayLoad = new Map<string, number>();
  const subjectUsedToday = new Set<string>();
  const clubbedCountByRoomSlot = new Map<string, number>();

  interface TargetDiv {
    key: string;
    batchId: string;
    divisionName: string;
    label: string;
    batch: Batch;
    division?: Division;
    slots: SlotDef[];
    needs: LectureNeed[];
    groupNames: string[];
    suppressedLabOnly: boolean;
  }
  const targets: TargetDiv[] = [];
  const builtNeeds = buildNeeds(subjects, faculties);
  const allNeeds = builtNeeds.filter(
    (need) => activeLabs.length > 0 || !need.isLab,
  );
  const rawNeedsByDivision = new Map<string, LectureNeed[]>();
  for (const need of builtNeeds) {
    const key = divisionKey(need.subject.batchId, needDivisionName(need));
    rawNeedsByDivision.set(key, [...(rawNeedsByDivision.get(key) || []), need]);
  }
  const needsByDivision = new Map<string, LectureNeed[]>();
  for (const need of allNeeds) {
    const key = divisionKey(need.subject.batchId, needDivisionName(need));
    const list = needsByDivision.get(key) || [];
    const group = needGroup(need);
    if (
      !list.some(
        (existing) =>
          existing.subject.id === need.subject.id &&
          existing.facultyId === need.facultyId &&
          existing.isLab === need.isLab &&
          needGroup(existing) === group,
      )
    )
      list.push(need);
    needsByDivision.set(key, list);
  }

  for (const batch of batches) {
    const divisions: Array<Division | undefined> = batch.divisions?.length
      ? batch.divisions
      : [undefined];
    for (const division of divisions) {
      const divisionName = division?.name || "";
      const key = divisionKey(batch.id, divisionName);
      if (classFilter && !classFilter.has(key)) continue;
      const slots = slotsForDivision(
        sessionSlotsFor(sessions, division, respectRegularShiftWindows),
        division,
        day,
        respectDivisionWindows,
      );
      const needs = needsByDivision.get(key) || [];
      targets.push({
        key,
        batchId: batch.id,
        divisionName,
        label: `${batch.name}${divisionName ? ` • ${divisionName}` : ""}`,
        batch,
        division,
        slots,
        needs,
        groupNames: [...new Set(needs.map(needGroup).filter(Boolean))],
        suppressedLabOnly:
          activeLabs.length === 0 &&
          (rawNeedsByDivision.get(key)?.length || 0) > 0 &&
          (rawNeedsByDivision.get(key) || []).every((need) => need.isLab),
      });
    }
  }

  const isFacultyAllowedAt = (faculty: Faculty, slot: Busy): boolean => {
    const configured = facultySchedule?.[faculty.id];
    if (configured?.mode === "off") return false;
    if (configured?.mode === "custom") {
      if (!configured.start || !configured.end) return false;
      if (
        toMin(configured.start) > slot.start ||
        toMin(configured.end) < slot.end
      )
        return false;
    }
    if (
      !configured &&
      legacyFacultyFilter &&
      !legacyFacultyFilter.has(faculty.id)
    )
      return false;
    if (!respectRegularShiftWindows) return true;
    if (!regularAvailableAt(faculty, day, slot)) return false;
    if (faculty.shift === "Visiting") return true;
    const allowedSessionNames =
      faculty.shift === "Morning" && faculty.extraAfternoon
        ? ["Morning", "Afternoon"]
        : [faculty.shift];
    const shiftSlots = sessions
      .filter((session) => allowedSessionNames.includes(session.name))
      .flatMap((session) => session.slots);
    return shiftSlots.some(
      (shiftSlot) => shiftSlot.start <= slot.start && shiftSlot.end >= slot.end,
    );
  };
  const isAtDailyCap = (faculty: Faculty) =>
    maxPerFaculty > 0 && (facultyDayLoad.get(faculty.id) || 0) >= maxPerFaculty;
  const isFacultyFree = (faculty: Faculty, slot: Busy) =>
    isFacultyAllowedAt(faculty, slot) &&
    !isAtDailyCap(faculty) &&
    !isBusy(facultyBusy, faculty.id, slot);

  const adjacentLoad = (faculty: Faculty, slot: Busy) =>
    entries.some((entry) => {
      if (entry.facultyId !== faculty.id) return false;
      const occupied = { start: toMin(entry.start), end: toMin(entry.end) };
      return occupied.end === slot.start || occupied.start === slot.end;
    });
  const sortFaculties = (
    list: Faculty[],
    slot: Busy,
    target: TargetDiv,
    subjectId?: string,
  ) =>
    [...list].sort((a, b) => {
      const loadDiff =
        (facultyDayLoad.get(a.id) || 0) - (facultyDayLoad.get(b.id) || 0);
      if (loadDiff) return loadDiff;
      const fatigueDiff =
        Number(adjacentLoad(a, slot)) - Number(adjacentLoad(b, slot));
      if (fatigueDiff) return fatigueDiff;
      const affinity = (faculty: Faculty) =>
        target.needs.some(
          (need) =>
            need.facultyId === faculty.id &&
            (!subjectId || need.subject.id === subjectId),
        )
          ? 0
          : 1;
      const affinityDiff = affinity(a) - affinity(b);
      return affinityDiff || a.name.localeCompare(b.name);
    });

  const divisionAllows = (target: TargetDiv, group: string, slot: Busy) =>
    !entries.some(
      (entry) =>
        entry.batchId === target.batchId &&
        (entry.divisionName || "") === target.divisionName &&
        overlaps({ start: toMin(entry.start), end: toMin(entry.end) }, slot) &&
        groupsOverlap(entry.subGroup || "", group),
    );
  const targetHasPlacement = (target: TargetDiv, slot: Busy) =>
    entries.some(
      (entry) =>
        entry.batchId === target.batchId &&
        (entry.divisionName || "") === target.divisionName &&
        overlaps({ start: toMin(entry.start), end: toMin(entry.end) }, slot),
    );

  const eligibleRooms = (
    target: TargetDiv,
    subject: Subject,
    group: string,
    isLab: boolean,
    slot: Busy,
    permitTheoryInLab = false,
  ) => {
    const query = {
      subject: { ...subject, subGroup: group || subject.subGroup },
      batch: target.batch,
      division: target.division,
      divisionName: target.divisionName,
      group,
      isLab,
      allowTheoryInLab: permitTheoryInLab,
      day,
      slot,
      lab3Exists: reservedLabExists,
      labReservationRules: input.labReservationRules,
      minimumCapacity: target.division?.studentCount,
    };
    return orderRooms(
      activeRooms.filter(
        (room) =>
          (permitTheoryInLab
            ? room.type === "Computer Lab"
            : isLab
              ? room.type === "Computer Lab"
              : room.type === "Lecture Room") && isRoomEligible(room, query),
      ),
      target.division?.roomId,
    );
  };
  const freeRoomsForNeed = (
    target: TargetDiv,
    need: LectureNeed,
    slot: Busy,
    permitTheoryInLab = false,
  ) =>
    eligibleRooms(
      target,
      need.subject,
      needGroup(need),
      need.isLab,
      slot,
      permitTheoryInLab,
    ).filter((room) => !isBusy(roomBusy, room.id, slot));

  const recordPlacement = (
    target: TargetDiv,
    subject: Subject | undefined,
    facultyId: string,
    room: Room,
    isLab: boolean,
    slot: Busy,
    meta: SpecialDayEntryMeta,
    group = "",
    reserveResources = true,
  ) => {
    const id = crypto.randomUUID();
    entries.push({
      id,
      day,
      start: toHM(slot.start),
      end: toHM(slot.end),
      subjectId: subject?.id || GENERAL_PROXY_SUBJECT_ID,
      facultyId,
      roomId: room.id,
      batchId: target.batchId,
      divisionName: target.divisionName || undefined,
      subGroup: group || undefined,
      isLab,
      preferredRoomId: target.division?.roomId,
      temporaryRoom:
        (!isLab && room.type === "Computer Lab") ||
        (!!target.division?.roomId && target.division.roomId !== room.id),
    });
    entryMeta[id] = meta;
    if (reserveResources) {
      if (facultyId !== UNSUPERVISED_FACULTY_ID) {
        push(facultyBusy, facultyId, slot);
        facultyDayLoad.set(facultyId, (facultyDayLoad.get(facultyId) || 0) + 1);
      }
      push(roomBusy, room.id, slot);
    }
    if (subject && meta.tag === "Regular")
      subjectUsedToday.add(`${target.key}::${group}::${subject.id}`);
  };

  const availableCandidateNeeds = (
    target: TargetDiv,
    slot: Busy,
    options: {
      groupsOnly?: boolean;
      unusedOnly?: boolean;
      labsOnly?: boolean;
    } = {},
  ) =>
    target.needs.filter((need) => {
      const group = needGroup(need);
      if (options.groupsOnly && !group) return false;
      if (options.groupsOnly === false && group) return false;
      if (options.unusedOnly && subjectUsedToday.has(needKey(need)))
        return false;
      if (options.labsOnly && !need.isLab) return false;
      const faculty = faculties.find(
        (candidate) => candidate.id === need.facultyId,
      );
      return (
        !!faculty &&
        isFacultyFree(faculty, slot) &&
        divisionAllows(target, group, slot)
      );
    });
  const compareNeeds =
    (target: TargetDiv, slot: Busy) => (a: LectureNeed, b: LectureNeed) => {
      // Scarce practical rooms are assigned first, preserving classrooms for theory-only classes.
      if (a.isLab !== b.isLab) return a.isLab ? -1 : 1;
      const facA = faculties.find((faculty) => faculty.id === a.facultyId)!;
      const facB = faculties.find((faculty) => faculty.id === b.facultyId)!;
      const loadDiff =
        (facultyDayLoad.get(facA.id) || 0) - (facultyDayLoad.get(facB.id) || 0);
      if (loadDiff) return loadDiff;
      const fatigueDiff =
        Number(adjacentLoad(facA, slot)) - Number(adjacentLoad(facB, slot));
      if (fatigueDiff) return fatigueDiff;
      const roomsA = freeRoomsForNeed(target, a, slot).length;
      const roomsB = freeRoomsForNeed(target, b, slot).length;
      return roomsA - roomsB || a.subject.name.localeCompare(b.subject.name);
    };
  const placeRegular = (
    target: TargetDiv,
    slot: Busy,
    need: LectureNeed,
    room: Room,
    note?: string,
  ) => {
    const faculty = faculties.find(
      (candidate) => candidate.id === need.facultyId,
    )!;
    recordPlacement(
      target,
      need.subject,
      faculty.id,
      room,
      need.isLab,
      slot,
      { tag: "Regular", ...(note ? { note } : {}) },
      needGroup(need),
    );
  };

  const allSlots = new Map<string, SlotDef>();
  for (const target of targets)
    for (const slot of target.slots) allSlots.set(slotKey(slot), slot);
  const orderedSlots = [...allSlots.values()].sort(
    (a, b) => a.start - b.start || a.end - b.end,
  );

  for (const slot of orderedSlots) {
    const activeTargets = targets.filter((target) =>
      target.slots.some(
        (candidate) =>
          candidate.start === slot.start && candidate.end === slot.end,
      ),
    );
    if (!activeTargets.length) continue;

    // Phase A: at most one first placement per active division. Constrained/group-only
    // divisions go first; lab-capable subjects are selected before theory.
    const phaseA = activeTargets
      .map((target) => {
        const choices = availableCandidateNeeds(target, slot, {
          unusedOnly: true,
        });
        const roomCounts = choices.map(
          (need) => freeRoomsForNeed(target, need, slot).length,
        );
        return {
          target,
          choices: choices.sort(compareNeeds(target, slot)),
          minRooms: roomCounts.length
            ? Math.min(...roomCounts)
            : Number.POSITIVE_INFINITY,
          groupOnly:
            choices.length > 0 && choices.every((need) => !!needGroup(need)),
        };
      })
      .sort(
        (a, b) =>
          a.minRooms - b.minRooms ||
          Number(b.groupOnly) - Number(a.groupOnly) ||
          a.choices.length - b.choices.length ||
          a.target.label.localeCompare(b.target.label),
      );

    for (const { target, choices } of phaseA) {
      if (targetHasPlacement(target, slot)) continue;
      for (const need of choices) {
        const room = freeRoomsForNeed(target, need, slot)[0];
        if (!room) continue;
        placeRegular(target, slot, need, room);
        break;
      }
    }

    // Phase B: if regular theory has no eligible free classroom, use only a wholly
    // unoccupied eligible lab. All regular practical placements happened in Phase A.
    if (allowTheoryInFreeLabs) {
      for (const target of activeTargets) {
        if (targetHasPlacement(target, slot)) continue;
        const theories = availableCandidateNeeds(target, slot, {
          unusedOnly: true,
        })
          .filter((need) => !need.isLab)
          .sort(compareNeeds(target, slot));
        for (const need of theories) {
          const freeClassrooms = freeRoomsForNeed(target, need, slot);
          if (freeClassrooms.length) continue;
          const freeLabs = freeRoomsForNeed(target, need, slot, true).filter(
            (room) => room.type === "Computer Lab",
          );
          if (!freeLabs.length) continue;
          placeRegular(target, slot, need, freeLabs[0], "Lab as Room");
          break;
        }
      }
    }

    // Fallback ladder: class proxy, general proxy, clubbing, then unsupervised lab.
    if (allowClassProxy) {
      for (const target of activeTargets) {
        if (targetHasPlacement(target, slot)) continue;
        const candidates = target.needs
          .flatMap((need) => {
            const faculty = faculties.find(
              (candidate) => candidate.id === need.facultyId,
            );
            if (
              !faculty ||
              !isFacultyFree(faculty, slot) ||
              !divisionAllows(target, needGroup(need), slot)
            )
              return [];
            let room: Room | undefined = freeRoomsForNeed(
              target,
              need,
              slot,
            )[0];
            let note: string | undefined;
            if (!room && !need.isLab && allowTheoryInFreeLabs) {
              room = freeRoomsForNeed(target, need, slot, true).find(
                (candidate) => candidate.type === "Computer Lab",
              );
              if (room) note = "Lab as Room";
            }
            if (!room) return [];
            return [{ need, faculty, room, note }];
          })
          .sort((a, b) => {
            const loadDiff =
              (facultyDayLoad.get(a.faculty.id) || 0) -
              (facultyDayLoad.get(b.faculty.id) || 0);
            if (loadDiff) return loadDiff;
            const fatigueDiff =
              Number(adjacentLoad(a.faculty, slot)) -
              Number(adjacentLoad(b.faculty, slot));
            if (fatigueDiff) return fatigueDiff;
            return compareNeeds(target, slot)(a.need, b.need);
          });
        const pick = candidates[0];
        if (pick) {
          recordPlacement(
            target,
            pick.need.subject,
            pick.faculty.id,
            pick.room,
            pick.need.isLab,
            slot,
            {
              tag: "Class Proxy",
              note: pick.note || "Same-class subject extra lecture",
            },
            needGroup(pick.need),
          );
        }
      }
    }

    if (allowGeneralProxy) {
      for (const target of activeTargets) {
        if (targetHasPlacement(target, slot)) continue;
        const proxySubject =
          target.needs[0]?.subject ||
          subjects.find((subject) => subject.batchId === target.batchId) ||
          ({
            id: GENERAL_PROXY_SUBJECT_ID,
            name: "General Proxy",
            batchId: target.batchId,
            theoryCredits: 0,
            practicalCredits: 0,
            facultyIds: [],
          } satisfies Subject);
        const freeFaculties = sortFaculties(
          faculties.filter(
            (faculty) =>
              isFacultyFree(faculty, slot) && divisionAllows(target, "", slot),
          ),
          slot,
          target,
        );
        for (const faculty of freeFaculties) {
          const generalNeed: LectureNeed = {
            id: `general:${target.key}`,
            key: `general:${target.key}`,
            subject: proxySubject,
            facultyId: faculty.id,
            isLab: false,
            seq: 0,
            priority: 0,
            divisionName: target.divisionName,
            group: "",
          };
          let room: Room | undefined = freeRoomsForNeed(
            target,
            generalNeed,
            slot,
          )[0];
          let note: string | undefined;
          if (!room && allowTheoryInFreeLabs) {
            room = freeRoomsForNeed(target, generalNeed, slot, true).find(
              (candidate) => candidate.type === "Computer Lab",
            );
            if (room) note = "Lab as Room";
          }
          if (!room) continue;
          recordPlacement(target, undefined, faculty.id, room, false, slot, {
            tag: "General Proxy",
            note: note || "Free faculty covering this class",
          });
          break;
        }
      }
    }

    if (allowClubbing) {
      for (const target of activeTargets) {
        if (targetHasPlacement(target, slot)) continue;
        const hosts = entries.filter(
          (entry) =>
            entry.batchId === target.batchId &&
            !entry.subGroup &&
            !entry.isLab &&
            !isGeneralProxySubject(entry.subjectId) &&
            toMin(entry.start) === slot.start &&
            toMin(entry.end) === slot.end &&
            (entry.divisionName || "") !== target.divisionName &&
            entryMeta[entry.id]?.tag !== "Clubbed",
        );
        const host = hosts.find((entry) => {
          const hostDivision = target.batch.divisions?.find(
            (division) => division.name === (entry.divisionName || ""),
          );
          return hostDivision?.shift === target.division?.shift;
        });
        if (!host) continue;
        const roomSlotKey = `${host.roomId}::${slotKey(slot)}`;
        if ((clubbedCountByRoomSlot.get(roomSlotKey) || 0) >= 1) continue;
        const hostSubject = subjects.find(
          (subject) => subject.id === host.subjectId,
        );
        const hostFaculty = faculties.find(
          (faculty) => faculty.id === host.facultyId,
        );
        const hostRoom = activeRooms.find((room) => room.id === host.roomId);
        if (!hostSubject || !hostFaculty || !hostRoom) continue;
        const otherDivision = host.divisionName || target.batch.name;
        recordPlacement(
          target,
          hostSubject,
          hostFaculty.id,
          hostRoom,
          false,
          slot,
          {
            tag: "Clubbed",
            note: `Clubbed with ${otherDivision} — verify seating capacity`,
          },
          "",
          false,
        );
        clubbedCountByRoomSlot.set(
          roomSlotKey,
          (clubbedCountByRoomSlot.get(roomSlotKey) || 0) + 1,
        );
      }
    }

    if (allowUnsupervisedLab) {
      const anyFacultyFree = faculties.some((faculty) =>
        isFacultyFree(faculty, slot),
      );
      if (!anyFacultyFree) {
        for (const target of activeTargets) {
          if (targetHasPlacement(target, slot)) continue;
          const needs = target.needs.length
            ? target.needs
            : allNeeds.filter(
                (need) => need.subject.batchId === target.batchId,
              );
          const labChoice = needs
            .filter((need) => divisionAllows(target, needGroup(need), slot))
            .map((need) => ({
              need,
              rooms: eligibleRooms(
                target,
                need.subject,
                needGroup(need),
                true,
                slot,
              ).filter((room) => !isBusy(roomBusy, room.id, slot)),
            }))
            .filter((pick) => pick.rooms.length)
            .sort(
              (a, b) =>
                a.rooms.length - b.rooms.length ||
                compareNeeds(target, slot)(a.need, b.need),
            )[0];
          if (!labChoice) continue;
          recordPlacement(
            target,
            labChoice.need.subject,
            UNSUPERVISED_FACULTY_ID,
            labChoice.rooms[0],
            true,
            slot,
            {
              tag: "Unsupervised Lab",
              note: "Self-study / supervision required",
            },
            needGroup(labChoice.need),
          );
        }
      }
    }

    // Phase C: only after every active division has one placement, schedule the
    // remaining non-overlapping group sessions into leftover rooms/labs.
    if (
      bifurcateGroups &&
      activeTargets.every((target) => targetHasPlacement(target, slot))
    ) {
      const groupTargets = activeTargets
        .filter(
          (target) =>
            !entries.some(
              (entry) =>
                entry.batchId === target.batchId &&
                (entry.divisionName || "") === target.divisionName &&
                overlaps(
                  { start: toMin(entry.start), end: toMin(entry.end) },
                  slot,
                ) &&
                !entry.subGroup,
            ),
        )
        .sort(
          (a, b) =>
            a.groupNames.length - b.groupNames.length ||
            a.label.localeCompare(b.label),
        );
      for (const target of groupTargets) {
        const choices = availableCandidateNeeds(target, slot, {
          groupsOnly: true,
          unusedOnly: true,
        }).sort(compareNeeds(target, slot));
        for (const need of choices) {
          let room: Room | undefined = freeRoomsForNeed(target, need, slot)[0];
          let note: string | undefined;
          if (!room && !need.isLab && allowTheoryInFreeLabs) {
            room = freeRoomsForNeed(target, need, slot, true).find(
              (candidate) => candidate.type === "Computer Lab",
            );
            if (room) note = "Lab as Room";
          }
          if (!room) continue;
          placeRegular(target, slot, need, room, note);
          break;
        }
      }
    }

    // Report only genuinely active, still-unfilled divisions; off-days and time
    // windows were removed from the task list above and can never become errors.
    for (const target of activeTargets) {
      if (targetHasPlacement(target, slot)) continue;
      if (target.suppressedLabOnly && !allowClassProxy && !allowGeneralProxy)
        continue;
      const activeFaculties = faculties.filter((faculty) =>
        isFacultyAllowedAt(faculty, slot),
      );
      const notBusy = activeFaculties.filter(
        (faculty) => !isBusy(facultyBusy, faculty.id, slot),
      );
      const freeFaculties = notBusy.filter((faculty) => !isAtDailyCap(faculty));
      const freeLectureRooms = activeRooms.filter(
        (room) =>
          room.type === "Lecture Room" && !isBusy(roomBusy, room.id, slot),
      );
      const freeLabs = activeLabs.filter(
        (room) => !isBusy(roomBusy, room.id, slot),
      );
      const busyLectureRooms =
        activeRooms.filter((room) => room.type === "Lecture Room").length -
        freeLectureRooms.length;
      const totalLectureRooms = activeRooms.filter(
        (room) => room.type === "Lecture Room",
      ).length;
      const remainingNeeds = target.needs.filter(
        (need) => !subjectUsedToday.has(needKey(need)),
      );
      let reason: string;
      if (
        target.needs.length > 0 &&
        !remainingNeeds.length &&
        !allowClassProxy &&
        !allowGeneralProxy
      ) {
        reason =
          "All regular subjects already used today — enable Class Proxy or General Proxy.";
      } else if (
        !freeLectureRooms.length &&
        freeLabs.length &&
        !allowTheoryInFreeLabs
      ) {
        reason = `${busyLectureRooms}/${totalLectureRooms} classrooms busy; ${freeLabs.length} labs free — enable Theory in Free Labs.`;
      } else if (
        !freeLectureRooms.length &&
        freeLabs.length &&
        allowTheoryInFreeLabs
      ) {
        reason = `${busyLectureRooms}/${totalLectureRooms} classrooms busy; ${freeLabs.length} labs free, but no lab passes this division's subject, capacity, or room-eligibility rules.`;
      } else if (
        notBusy.length > 0 &&
        freeFaculties.length === 0 &&
        maxPerFaculty > 0
      ) {
        reason = `Faculty daily cap reached: all ${notBusy.length} otherwise-free teacher(s) hit the ${maxPerFaculty}-lecture limit.`;
      } else if (!activeFaculties.length) {
        reason =
          "No active teachers in this slot (OFF, outside Custom availability, or outside regular shift windows).";
      } else if (!freeFaculties.length) {
        const busyCount = activeFaculties.filter((faculty) =>
          isBusy(facultyBusy, faculty.id, slot),
        ).length;
        reason = `${busyCount}/${activeFaculties.length} active teachers busy in this slot — enable Clubbing or Unsupervised Lab.`;
      } else if (
        !remainingNeeds.length &&
        !allowClassProxy &&
        !allowGeneralProxy
      ) {
        reason =
          "All regular subjects already used today — enable Class Proxy or General Proxy.";
      } else if (!freeLectureRooms.length && !freeLabs.length) {
        reason = `${busyLectureRooms}/${totalLectureRooms} classrooms busy; no free eligible lab or room remains.`;
      } else if (
        remainingNeeds.length &&
        remainingNeeds.every((need) => !!needGroup(need)) &&
        !bifurcateGroups
      ) {
        reason =
          "Only group-wise subjects remain; one sub-group placement was attempted, but parallel group scheduling is OFF and no usable faculty/room combination remains.";
      } else {
        const availableRooms = `${freeLectureRooms.length} classroom(s) and ${freeLabs.length} lab(s) free campus-wide`;
        reason = `No eligible subject/room match remains for this division (${availableRooms}); check room capacity, subject/class restrictions, and remaining faculty assignments.`;
      }
      skipped.push({
        subject: "—",
        faculty: "—",
        divisionLabel: target.label,
        reason: `Slot ${toHM(slot.start)}–${toHM(slot.end)}: ${reason}`,
      });
    }
  }

  return {
    entries: entries.sort(
      (a, b) => toMin(a.start) - toMin(b.start) || toMin(a.end) - toMin(b.end),
    ),
    skipped,
    entryMeta,
  };
}

/** Evenly divide a start→end window into periods with an optional break. */
export function buildSessionSlots(
  start: string,
  end: string,
  count: number,
  breakAfter = 0,
  breakMins = 0,
): SlotDef[] {
  const startMin = toMin(start);
  const endMin = toMin(end);
  const periods = Math.max(0, Math.floor(count));
  if (!periods || endMin <= startMin) return [];
  const hasBreak = breakAfter > 0 && breakAfter < periods && breakMins > 0;
  const breakDuration = hasBreak ? Math.floor(breakMins) : 0;
  const teachingMinutes = endMin - startMin - breakDuration;
  if (teachingMinutes <= 0) return [];
  const duration = Math.floor(teachingMinutes / periods);
  if (duration <= 0) return [];
  const slots: SlotDef[] = [];
  let cursor = startMin;
  for (let index = 0; index < periods; index++) {
    slots.push({ start: cursor, end: cursor + duration });
    cursor += duration;
    if (hasBreak && index + 1 === breakAfter) cursor += breakDuration;
  }
  return slots;
}
