import {
  DEFAULT_LAB_RESERVATION_RULES,
  type Batch,
  type Day,
  type Division,
  type LabReservationRule,
  type Room,
  type Subject,
} from "./types";
import { toMin } from "./timeUtils";

/** Stable key for a batch + division pair, used by the structured room criteria UI. */
export const classKey = (batchId: string, divisionName?: string) =>
  `${batchId}::${divisionName || ""}`;

const listOk = (list: string[] | undefined, value?: string) => {
  if (!list || !list.length) return true;
  if (!value) return false;
  return list.includes(value);
};

/** True when the room is open at this day/time (handles "extra" rooms with windows). */
export function roomAvailableAt(
  room: Room,
  day: Day,
  slot: { start: number; end: number },
) {
  if (room.availableDays?.length && !room.availableDays.includes(day))
    return false;
  if (room.availableStart && toMin(room.availableStart) > slot.start)
    return false;
  if (room.availableEnd && toMin(room.availableEnd) < slot.end) return false;
  return true;
}

/** A room that is only open in part of the day/week is an "extra" room — used last. */
export function isExtraRoom(room: Room) {
  return !!(
    room.availableStart ||
    room.availableEnd ||
    room.availableDays?.length
  );
}

/** Structured class/batch eligibility with backward compatibility for legacy text rules. */
export function classEligible(
  room: Room,
  batch: Batch | undefined,
  divisionName?: string,
) {
  if (room.allowAllClasses) return true;
  if (room.allowedClassKeys?.length) {
    if (!batch) return false;
    return room.allowedClassKeys.includes(classKey(batch.id, divisionName));
  }
  // Legacy free-text division list (kept working, never silently dropped).
  if (room.allowedDivisions?.length)
    return room.allowedDivisions.includes(divisionName || "");
  return true;
}

const normalized = (value: string) => value.trim().toLocaleLowerCase();

/**
 * Enforces college-configured lab reservations. Rules are intentionally scoped
 * by batch prefix and optional group keywords; defaults preserve legacy BCA behavior.
 */
export function labSpecialisationOk(
  room: Room,
  batchName: string | undefined,
  group: string | undefined,
  isLab: boolean,
  reservedLabExists: boolean,
  rules: LabReservationRule[] = DEFAULT_LAB_RESERVATION_RULES,
) {
  if (!isLab || !reservedLabExists) return true;
  const batch = normalized(batchName || "");
  const groupText = normalized(group || "");

  for (const rule of rules) {
    const prefixMatches = rule.batchPrefixes.some((prefix) =>
      batch.startsWith(normalized(prefix)),
    );
    const groupMatches =
      !rule.groupKeywords.length ||
      rule.groupKeywords.some((keyword) =>
        groupText.includes(normalized(keyword)),
      );
    if (!prefixMatches || !groupMatches) continue;

    const isReserved = normalized(room.name).includes(
      normalized(rule.roomNameIncludes),
    );
    if (rule.mode === "only" && !isReserved) return false;
    if (rule.mode === "exclude" && isReserved) return false;
  }
  return true;
}

export interface EligibilityQuery {
  subject: Subject;
  batch?: Batch;
  division?: Division;
  divisionName?: string;
  group?: string;
  isLab: boolean;
  /** Lets a theory placement use a lab as a fallback room when explicitly enabled. */
  allowTheoryInLab?: boolean;
  day: Day;
  slot: { start: number; end: number };
  lab3Exists: boolean;
  labReservationRules?: LabReservationRule[];
  minimumCapacity?: number;
}

/**
 * The single source of truth for "is this room ELIGIBLE (not merely free)".
 * Availability (free/occupied) is handled by the caller — this is eligibility only.
 */
export function isRoomEligible(room: Room, q: EligibilityQuery): boolean {
  // Practical sessions require labs; theory uses lecture rooms unless the caller
  // explicitly opts into an otherwise-free lab as a fallback room.
  if (
    q.isLab
      ? room.type !== "Computer Lab"
      : q.allowTheoryInLab
        ? room.type !== "Computer Lab" && room.type !== "Lecture Room"
        : room.type !== "Lecture Room"
  )
    return false;
  // Capacity is enforced only when the division has entered its enrolment count.
  if (
    q.minimumCapacity !== undefined &&
    (room.capacity === undefined || room.capacity < q.minimumCapacity)
  )
    return false;
  // 2. Time-window availability (extra classrooms).
  if (!roomAvailableAt(room, q.day, q.slot)) return false;
  // 3. Academic filters.
  if (!listOk(room.allowedDepartments, q.subject.department)) return false;
  if (!listOk(room.allowedPrograms, q.subject.program)) return false;
  if (!listOk(room.allowedCourses, q.group || q.subject.subGroup)) return false;
  if (!listOk(room.allowedSemesters, q.subject.semester)) return false;
  // 4. Class / batch eligibility (structured, with legacy fallback).
  if (!classEligible(room, q.batch, q.divisionName ?? q.division?.name))
    return false;
  // 5. Subject eligibility.
  if (
    room.allowedSubjectIds?.length &&
    !room.allowedSubjectIds.includes(q.subject.id)
  )
    return false;
  // 6. Specialisation lab rules — hard, always enforced.
  if (
    !labSpecialisationOk(
      room,
      q.batch?.name,
      q.group || q.subject.subGroup,
      q.isLab,
      q.lab3Exists,
      q.labReservationRules,
    )
  )
    return false;
  // 7. REQUIRED room criteria on the division (PREFERRED is handled by ordering).
  if (
    !q.isLab &&
    q.division?.roomId &&
    q.division.roomRequired &&
    room.id !== q.division.roomId
  )
    return false;
  return true;
}

export const lab3Exists = (rooms: Room[]) =>
  rooms.some(
    (r) =>
      r.type === "Computer Lab" &&
      /lab/i.test(r.name) &&
      /(^|\D)3(\D|$)/.test(r.name),
  );

export function hasReservedLab(
  rooms: Room[],
  rules: LabReservationRule[] = DEFAULT_LAB_RESERVATION_RULES,
) {
  return rules.some((rule) =>
    rooms.some(
      (room) =>
        room.type === "Computer Lab" &&
        normalized(room.name).includes(normalized(rule.roomNameIncludes)),
    ),
  );
}

/** Preference ordering: assigned room → priority → normal rooms before extra rooms. */
export function orderRooms(rooms: Room[], preferredId?: string) {
  return [...rooms].sort((a, b) => {
    const pa = preferredId === a.id ? 1 : 0;
    const pb = preferredId === b.id ? 1 : 0;
    if (pa !== pb) return pb - pa;
    const ea = isExtraRoom(a) ? 1 : 0;
    const eb = isExtraRoom(b) ? 1 : 0;
    if (ea !== eb) return ea - eb;
    return (b.priority || 0) - (a.priority || 0);
  });
}
