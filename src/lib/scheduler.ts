import type {
  Batch,
  Division,
  Faculty,
  Room,
  Subject,
  TimetableEntry,
  Day,
  Settings,
  ShiftTiming,
  CustomSlot,
  TimingMode,
} from "./types";
import { DAYS, DEFAULT_SETTINGS } from "./types";
import { hasReservedLab, isRoomEligible, orderRooms } from "./roomRules";
import { groupsOverlap, scopeLabel } from "./groupScope";

// ---------- Time helpers ----------
export const toMin = (t: string) => {
  const [h, m] = (t || "0:0").split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};
export const toHM = (mins: number) =>
  `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;

export const DEFAULT_CUSTOM_SLOTS: CustomSlot[] = [
  { id: "slot-1", start: "08:00", end: "09:00", shifts: ["Morning"] },
  { id: "slot-2", start: "09:00", end: "10:00", shifts: ["Morning"] },
  {
    id: "slot-3",
    start: "10:30",
    end: "11:25",
    shifts: ["Morning", "Afternoon"],
  },
  {
    id: "slot-4",
    start: "11:25",
    end: "12:20",
    shifts: ["Morning", "Afternoon"],
  },
  {
    id: "slot-5",
    start: "12:20",
    end: "13:15",
    shifts: ["Morning", "Afternoon"],
  },
  { id: "slot-6", start: "13:45", end: "14:40", shifts: ["Afternoon"] },
  { id: "slot-7", start: "14:40", end: "15:25", shifts: ["Afternoon"] },
];

export function sortCustomSlots(slots: CustomSlot[]): CustomSlot[] {
  return [...slots].sort(
    (a, b) => toMin(a.start) - toMin(b.start) || toMin(a.end) - toMin(b.end),
  );
}

export function validateCustomSlots(slots: CustomSlot[]): string | null {
  if (!slots.length) return "Kam se kam 1 lecture slot add karo.";
  const sorted = sortCustomSlots(slots);
  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i];
    const dur = toMin(s.end) - toMin(s.start);
    if (dur < 20)
      return `Lecture ${i + 1} (${s.start}–${s.end}) kam se kam 20 min no hovo joiye.`;
    if (!s.shifts?.length)
      return `Lecture ${i + 1} (${s.start}–${s.end}) ma Morning ya Afternoon select karo.`;
    if (i > 0 && toMin(s.start) < toMin(sorted[i - 1].end)) {
      return `Slot overlap thay che: ${sorted[i - 1].start}–${sorted[i - 1].end} ane ${s.start}–${s.end}.`;
    }
  }
  return null;
}

export const DEFAULT_CONFIG: Settings = { id: "default", ...DEFAULT_SETTINGS };

export function normalizeSettings(s?: Partial<Settings> | null): Settings {
  const customSlots = Array.isArray(s?.customSlots)
    ? sortCustomSlots(s.customSlots)
    : [];
  const timingMode: TimingMode =
    s?.timingMode === "manual" || s?.timingMode === "auto"
      ? s.timingMode
      : customSlots.length > 0
        ? "manual"
        : "auto";

  return {
    id: s?.id || "default",
    institutionType: s?.institutionType === "school" ? "school" : "college",
    institutionName: s?.institutionName ?? DEFAULT_SETTINGS.institutionName,
    academicYear: s?.academicYear ?? DEFAULT_SETTINGS.academicYear,
    timingMode,
    recessStart: s?.recessStart ?? "",
    recessEnd: s?.recessEnd ?? "",
    morning: { ...DEFAULT_SETTINGS.morning, ...(s?.morning || {}) },
    afternoon: { ...DEFAULT_SETTINGS.afternoon, ...(s?.afternoon || {}) },
    customSlots,
    workingDays: s?.workingDays?.length
      ? s.workingDays
      : DEFAULT_SETTINGS.workingDays,
    saturdayEnd: s?.saturdayEnd ?? DEFAULT_SETTINGS.saturdayEnd,
    dayLimits: s?.dayLimits ?? {},
    maxFacultyLecturesPerDay: s?.maxFacultyLecturesPerDay ?? 7,
    labReservationRules:
      s?.labReservationRules ?? DEFAULT_SETTINGS.labReservationRules,
  };
}

// ---------- Slot grid ----------
export interface SlotDef {
  start: number;
  end: number;
}
type ShiftType2 = "Morning" | "Afternoon";

export function buildShiftSlots(t: ShiftTiming): SlotDef[] {
  const slots: SlotDef[] = [];
  const dur = Math.max(5, t.lectureDuration || 60);
  const count = Math.max(0, Math.floor(t.lectures || 0));
  const bs = t.breakStart ? toMin(t.breakStart) : -1;
  const bd = Math.max(0, t.breakDuration || 0);
  let cur = toMin(t.startTime || "08:00");
  for (let i = 0; i < count; i++) {
    if (bs >= 0 && bd > 0 && cur < bs + bd && cur + dur > bs) cur = bs + bd;
    slots.push({ start: cur, end: cur + dur });
    cur += dur;
  }
  return slots;
}

export function slotsForShift(cfg: Settings, shift: ShiftType2): SlotDef[] {
  if (
    cfg.timingMode === "manual" &&
    cfg.customSlots &&
    cfg.customSlots.length > 0
  ) {
    return sortCustomSlots(
      cfg.customSlots.filter((s) => s.shifts?.includes(shift)),
    ).map((s) => ({
      start: toMin(s.start),
      end: toMin(s.end),
    }));
  }
  return buildShiftSlots(shift === "Afternoon" ? cfg.afternoon : cfg.morning);
}

/** Division & day-specific usable slots based on optional startSlotIndex / dayStartSlots and maxEndTime. */
export function slotsForDivisionDay(
  cfg: Settings,
  shift: ShiftType2,
  div: Division | undefined,
  day: Day,
): SlotDef[] {
  let slots = slotsForShift(cfg, shift);
  if (!div || !slots.length) return slots;
  const dayOverride = div.dayStartSlots?.[day];
  const startIdx =
    typeof dayOverride === "number" && dayOverride >= 0
      ? dayOverride
      : typeof div.startSlotIndex === "number" && div.startSlotIndex > 0
        ? div.startSlotIndex
        : 0;
  if (startIdx > 0) {
    slots = slots.slice(Math.min(startIdx, slots.length));
  }
  if (div.maxEndTime && div.maxEndTime.trim()) {
    const cutoff = toMin(div.maxEndTime);
    if (cutoff > 0) {
      slots = slots.filter((s) => s.end <= cutoff);
    }
  }
  return slots;
}

export function allSlots(cfg: Settings): SlotDef[] {
  const merged = [
    ...slotsForShift(cfg, "Morning"),
    ...slotsForShift(cfg, "Afternoon"),
  ];
  const seen = new Map<string, SlotDef>();
  for (const s of merged) seen.set(`${s.start}-${s.end}`, s);
  return [...seen.values()].sort((a, b) => a.start - b.start || a.end - b.end);
}

// ---------- Faculty defaults ----------
export function defaultAvailability(
  shift: Faculty["shift"],
  extraAfternoon = false,
) {
  if (shift === "Morning") {
    const end = extraAfternoon ? "18:00" : "16:00";
    return DAYS.map((day) => ({
      day,
      start: "08:00",
      end: day === "Sat" ? "12:00" : end,
    }));
  }
  if (shift === "Afternoon") {
    return DAYS.map((day) => ({
      day,
      start: "12:00",
      end: day === "Sat" ? "12:00" : "18:00",
    }));
  }
  return [];
}

export function getMornCap(faculty: Faculty): number {
  if (typeof faculty.morningCredits === "number") {
    return faculty.morningCredits;
  }
  return typeof faculty.maxCredits === "number" && faculty.maxCredits > 0
    ? faculty.maxCredits
    : faculty.shift === "Morning"
      ? 20
      : 0;
}

export function getAftCap(faculty: Faculty): number {
  if (typeof faculty.afternoonCredits === "number") {
    return faculty.afternoonCredits;
  }
  return faculty.shift === "Afternoon"
    ? typeof faculty.maxCredits === "number" && faculty.maxCredits > 0
      ? faculty.maxCredits
      : 20
    : faculty.extraAfternoon
      ? 8
      : 0;
}

export function creditCap(faculty: Faculty): number {
  return getMornCap(faculty) + getAftCap(faculty);
}

// ---------- Subject priority (Off / Auto by credits / Manual override) ----------
export function effectiveSubjectPriority(s: Subject): 0 | 1 | 2 | 3 {
  if (s.priority === -1) return 0; // Off: no early/late preference
  if (s.priority === 1 || s.priority === 2 || s.priority === 3)
    return s.priority;
  const total =
    (Math.floor(s.theoryCredits || 0) || 0) +
    (Math.floor(s.practicalCredits || 0) || 0);
  if (total >= 5) return 1; // 6-credit -> High (early slots)
  if (total >= 3) return 2; // 4-credit -> Medium
  return 3; // 2-credit -> Low (last slots)
}

// ---------- Needs ----------
export interface LectureNeed {
  id: string;
  key: string;
  subject: Subject;
  facultyId: string;
  isLab: boolean;
  seq: number;
  priority: number;
  parallelGroupId?: string;
  divisionName?: string;
  group?: string;
}

const normParallel = (id?: string) => (id && id.trim() ? id : undefined);
export const divisionKey = (s: {
  batchId: string;
  divisionName?: string;
  subGroup?: string;
}) => `${s.batchId}:${s.divisionName || "_"}:${s.subGroup || "_"}`;

export const needDivKey = (n: LectureNeed) =>
  divisionKey({
    batchId: n.subject.batchId,
    divisionName: n.divisionName ?? n.subject.divisionName,
    subGroup: n.group ?? n.subject.subGroup,
  });

export const needDivisionName = (n: LectureNeed) =>
  n.divisionName ?? n.subject.divisionName ?? "";
export const needGroup = (n: LectureNeed) =>
  n.group ?? n.subject.subGroup ?? "";

export function buildNeeds(
  subjects: Subject[],
  faculties: Faculty[],
): LectureNeed[] {
  const needs: LectureNeed[] = [];
  const priorityFor = (fid: string) => {
    const f = faculties.find((x) => x.id === fid);
    return f?.shift === "Visiting" ? 0 : f?.shift === "Afternoon" ? 1 : 2;
  };

  for (const subj of subjects) {
    const pid = normParallel(subj.parallelWithId);
    const pgid = pid ? [subj.id, pid].sort().join("|") : undefined;
    let cursor = 0;
    const push = (
      facultyId: string,
      isLab: boolean,
      divisionName: string,
      group: string,
    ) => {
      needs.push({
        id: `${subj.id}:${divisionName || "_"}:${group || "_"}:${facultyId}:${isLab ? "L" : "T"}:${cursor}`,
        key: `${subj.id}#${cursor}`,
        subject: subj,
        facultyId,
        isLab,
        seq: cursor,
        priority: priorityFor(facultyId),
        parallelGroupId: pgid,
        divisionName,
        group,
      });
      cursor++;
    };

    const rows = (subj.assignments || []).filter(
      (a) =>
        a.facultyId &&
        (Math.floor(a.theory || 0) > 0 || Math.floor(a.practical || 0) > 0),
    );

    if (rows.length) {
      for (const a of rows) {
        const dn = a.divisionName || subj.divisionName || "";
        const gp = a.group || subj.subGroup || "";
        for (let i = 0; i < Math.floor(a.theory || 0); i++)
          push(a.facultyId, false, dn, gp);
        for (let i = 0; i < Math.floor(a.practical || 0); i++)
          push(a.facultyId, true, dn, gp);
      }
      continue;
    }

    const facs = (subj.facultyIds || []).filter(Boolean);
    if (!facs.length) continue;
    const theory = Math.max(0, Math.floor(subj.theoryCredits || 0));
    const practical = Math.max(0, Math.floor(subj.practicalCredits || 0));
    const total = theory + practical;
    if (!total) continue;

    const loads: number[] = facs.map((f) =>
      Math.max(0, Math.floor(subj.facultyLoads?.[f] ?? 0)),
    );
    if (loads.reduce((a, b) => a + b, 0) !== total) {
      const base = Math.floor(total / facs.length);
      let rem = total - base * facs.length;
      for (let i = 0; i < facs.length; i++) {
        loads[i] = base + (rem > 0 ? 1 : 0);
        if (rem > 0) rem--;
      }
    }
    const kinds: boolean[] = [
      ...Array(theory).fill(false),
      ...Array(practical).fill(true),
    ];
    facs.forEach((fid, fi) => {
      for (let i = 0; i < loads[fi]; i++) {
        push(
          fid,
          kinds[cursor] ?? false,
          subj.divisionName || "",
          subj.subGroup || "",
        );
      }
    });
  }

  return needs.sort((a, b) => {
    if (a.isLab && !b.isLab) return -1;
    if (!a.isLab && b.isLab) return 1;
    if (a.priority !== b.priority) return a.priority - b.priority;
    const pA = effectiveSubjectPriority(a.subject) || 2;
    const pB = effectiveSubjectPriority(b.subject) || 2;
    if (pA !== pB) return pA - pB;
    return a.id.localeCompare(b.id);
  });
}

export const REASONS = {
  OUTSIDE_SHIFT: "Outside the division's shift hours",
  RECESS: "Falls inside recess / break",
  SATURDAY: "After the Saturday half-day cut-off",
  NON_WORKING: "Not a working day",
  DIV_OFF_DAY: "Division has an off day configured on this day",
  DIV_END_TIME: "After the division's maximum end time cut-off",
  FAC_UNAVAILABLE: "Faculty not available in this window",
  FAC_BUSY: "Faculty already teaching another class",
  FAC_CAP: "Faculty weekly shift limit reached",
  FAC_DAY_CAP:
    "Faculty daily lecture limit reached (7th lecture requires at least 2 labs on that day)",
  SAME_SUBJECT_TWICE: "Subject is already scheduled for this class today",
  DIV_BUSY: "Division already has a lecture in this slot",
  DIV_GAP:
    "Placement creates a gap in the division's schedule (student continuity)",
  DIVISION_CONTINUITY:
    "Division has an arbitrary empty slot between lectures (Student Continuity Violation)",
  GROUP_GAP:
    "Placement creates a gap in the group/batch's schedule (student continuity)",
  GROUP_CONTINUITY:
    "Group/Batch has an arbitrary empty slot between lectures (Student Continuity Violation)",
  LATE_START: "First lecture cannot start more than 1 lecture late",
  NO_ROOM_TYPE: "No room of the required type exists",
  ROOM_BUSY: "All eligible rooms are occupied",
  ROOM_INELIGIBLE: "No room passes the eligibility rules for this class",
  LAB_INELIGIBLE: "No laboratory is eligible for this program/course/division",
  LAB_BUSY: "Every eligible laboratory is already occupied",
  PARTNER: "Parallel partner could not be placed in the same slot",
  CONSECUTIVE_FACULTY:
    "Same faculty cannot teach different subjects consecutively to the same class",
  DAY_MAX: "Day already has the maximum lectures configured for this class",
} as const;
type ReasonKey = keyof typeof REASONS;

export interface UnscheduledItem {
  rowKey: string;
  subjectId: string;
  subjectName: string;
  subjectCode?: string;
  facultyId: string;
  facultyName: string;
  isLab: boolean;
  divisionLabel: string;
  group?: string;
  required: number;
  scheduled: number;
  blockingResource: string;
  reasons: { reason: string; count: number }[];
  suggestion: string;
  details: string[];
}

interface Ctx {
  cfg: Settings;
  subjects: Subject[];
  faculties: Faculty[];
  rooms: Room[];
  batches: Batch[];
  preferLateLowPriority: boolean;

  needs: Map<string, LectureNeed>;
  remaining: Set<string>;
  entries: Map<string, TimetableEntry>;

  fBusy: Map<string, string>;
  rBusy: Map<string, string>;
  dBusy: Map<string, { needId: string; subGroup: string }[]>;

  usedMorning: Map<string, number>;
  usedAfternoon: Map<string, number>;
  perDay: Map<string, number>;
}
const sk = (id: string, day: Day, start: number) => `${id}@${day}@${start}`;
const dk = (id: string, day: Day) => `${id}@${day}`;

function divisionOf(
  ctx: Ctx | { batches: Batch[] },
  s: Subject,
  divisionName?: string,
): Division | undefined {
  const b = ctx.batches.find((x) => x.id === s.batchId);
  if (!b) return undefined;
  const name = divisionName || s.divisionName;
  if (name) return b.divisions?.find((d) => d.name === name);
  return b.divisions?.[0];
}

function isDivisionOffDay(div: Division | undefined, day: Day): boolean {
  return Boolean(div?.offDays?.includes(day));
}

function isAfterDivisionEndTime(
  div: Division | undefined,
  slot: SlotDef,
): boolean {
  if (!div?.maxEndTime || !div.maxEndTime.trim()) return false;
  const cutoff = toMin(div.maxEndTime);
  return cutoff > 0 && slot.end > cutoff;
}

/**
 * Checks whether `fac` can take 1 more lecture on `day` when adding `addingIsLab`.
 * Default daily limit is 7, but going above 6 on a single day requires at least 2 Lab lectures on that day.
 */
function canFacultyTakeOnDay(
  ctx: Ctx,
  fac: Faculty,
  day: Day,
  addingIsLab: boolean,
  ignoreSet?: Set<string>,
): boolean {
  const configuredMax =
    typeof fac.maxPerDay === "number" && fac.maxPerDay > 0
      ? fac.maxPerDay
      : (ctx.cfg.maxFacultyLecturesPerDay ?? 7);

  let dayTotal = 0;
  let dayLabs = 0;
  for (const e of ctx.entries.values()) {
    if (ignoreSet?.has(e.id)) continue;
    if (e.facultyId === fac.id && e.day === day) {
      dayTotal++;
      if (e.isLab) dayLabs++;
    }
  }

  const nextTotal = dayTotal + 1;
  const nextLabs = dayLabs + (addingIsLab ? 1 : 0);

  if (nextTotal > configuredMax) return false;
  if (nextTotal > 6 && nextLabs < 2) return false;
  return true;
}

function needShift(ctx: { batches: Batch[] }, need: LectureNeed): ShiftType2 {
  const div = divisionOf(ctx, need.subject, needDivisionName(need));
  return div?.shift === "Afternoon" ? "Afternoon" : "Morning";
}

function entryShift(
  ctx: { batches: Batch[] },
  entry: TimetableEntry,
): ShiftType2 {
  const b = ctx.batches.find((x) => x.id === entry.batchId);
  const name = entry.divisionName;
  const div = name
    ? b?.divisions?.find((d) => d.name === name)
    : b?.divisions?.[0];
  return div?.shift === "Afternoon" ? "Afternoon" : "Morning";
}

function facAvailable(fac: Faculty, day: Day, start: number, end: number) {
  if (!fac.availability?.length) return false;
  return fac.availability.some(
    (w) => w.day === day && toMin(w.start) <= start && toMin(w.end) >= end,
  );
}

function inRecess(cfg: Settings, start: number, end: number) {
  if (!cfg.recessStart || !cfg.recessEnd) return false;
  const rs = toMin(cfg.recessStart),
    re = toMin(cfg.recessEnd);
  return !(end <= rs || start >= re);
}

/** Dynamically checks if a slot overlaps with any slot of the opposite shift. */
function slotOverlapsOtherShift(
  cfg: Settings,
  targetShift: ShiftType2,
  slot: SlotDef,
): boolean {
  const otherShift: ShiftType2 =
    targetShift === "Afternoon" ? "Morning" : "Afternoon";
  const otherSlots = slotsForShift(cfg, otherShift);
  return otherSlots.some((o) => o.start < slot.end && slot.start < o.end);
}

export function roomEligible(
  room: Room,
  subject: Subject,
  div: Division | undefined,
  day: Day,
  slot: SlotDef,
  isLab: boolean,
  batch?: Batch,
  lab3?: boolean,
) {
  return isRoomEligible(room, {
    subject,
    batch,
    division: div,
    divisionName: div?.name,
    group: subject.subGroup,
    isLab,
    day,
    slot,
    lab3Exists: lab3 ?? false,
    labReservationRules: DEFAULT_SETTINGS.labReservationRules,
    minimumCapacity: div?.studentCount,
  });
}

function candidateRooms(
  ctx: Ctx,
  need: LectureNeed,
  div: Division | undefined,
  day: Day,
  slot: SlotDef,
) {
  const subjectForRules: Subject = {
    ...need.subject,
    subGroup: needGroup(need) || need.subject.subGroup,
  };
  const batch = ctx.batches.find((b) => b.id === need.subject.batchId);
  const lab3 = hasReservedLab(ctx.rooms, ctx.cfg.labReservationRules);
  const list = ctx.rooms.filter((r) =>
    isRoomEligible(r, {
      subject: subjectForRules,
      batch,
      division: div,
      divisionName: div?.name,
      group: needGroup(need) || need.subject.subGroup,
      isLab: need.isLab,
      day,
      slot,
      lab3Exists: lab3,
      labReservationRules: ctx.cfg.labReservationRules,
      minimumCapacity: div?.studentCount,
    }),
  );
  return orderRooms(list, need.isLab ? undefined : div?.roomId);
}

function dayUsable(
  ctx: Ctx,
  day: Day,
  slot: SlotDef,
  div?: Division,
): ReasonKey | null {
  if (!ctx.cfg.workingDays.includes(day)) return "NON_WORKING";
  if (isDivisionOffDay(div, day)) return "DIV_OFF_DAY";
  if (isAfterDivisionEndTime(div, slot)) return "DIV_END_TIME";
  if (
    day === "Sat" &&
    ctx.cfg.saturdayEnd &&
    slot.end > toMin(ctx.cfg.saturdayEnd)
  )
    return "SATURDAY";
  if (inRecess(ctx.cfg, slot.start, slot.end)) return "RECESS";
  return null;
}

interface Placement {
  day: Day;
  slot: SlotDef;
  roomId: string;
}
interface FindResult {
  placement?: Placement;
  reasons: Record<string, number>;
  blockers: { day: Day; slot: SlotDef; needIds: string[] }[];
}

function findPlacement(
  ctx: Ctx,
  need: LectureNeed,
  opts: {
    ignore?: Set<string>;
    exclude?: (p: Placement) => boolean;
    ignoreDayMax?: boolean;
    skipContinuity?: boolean;
    skipStartLimit?: boolean;
    preferredDay?: Day;
    preferredSlotStart?: number;
    strictTarget?: boolean;
  } = {},
): FindResult {
  const reasons: Record<string, number> = {};
  const blockers: FindResult["blockers"] = [];
  const bump = (k: ReasonKey) => {
    reasons[REASONS[k]] = (reasons[REASONS[k]] || 0) + 1;
  };

  const fac = ctx.faculties.find((f) => f.id === need.facultyId);
  if (!fac)
    return { reasons: { "Assigned faculty no longer exists": 1 }, blockers };

  const targetShift = needShift(ctx, need);
  const isMorn = targetShift === "Morning";
  const usedNow = isMorn
    ? ctx.usedMorning.get(fac.id) || 0
    : ctx.usedAfternoon.get(fac.id) || 0;
  const cap = isMorn ? getMornCap(fac) : getAftCap(fac);

  if (usedNow + 1 > cap) {
    bump("FAC_CAP");
    return { reasons, blockers };
  }

  const div = divisionOf(ctx, need.subject, needDivisionName(need));
  const ignore = opts.ignore || new Set<string>();

  const streamDayCounts = new Map<Day, number>();
  const groupDayCounts = new Map<Day, number>();
  const myGroup = needGroup(need) || "_";
  DAYS.forEach((d) => {
    let wDiv = 0;
    let grpCnt = 0;
    const sCounts = new Map<string, number>();
    for (const e of ctx.entries.values()) {
      if (
        e.day === d &&
        e.batchId === need.subject.batchId &&
        (e.divisionName || "") === needDivisionName(need)
      ) {
        const eg = e.subGroup || "_";
        if (eg === "_") wDiv++;
        else sCounts.set(eg, (sCounts.get(eg) || 0) + 1);
        if (myGroup !== "_" && (e.subGroup || "_") === myGroup) grpCnt++;
      }
    }
    let load = wDiv;
    if (myGroup !== "_") load += sCounts.get(myGroup) || 0;
    else {
      let m = 0;
      for (const c of sCounts.values()) if (c > m) m = c;
      load += m;
    }
    streamDayCounts.set(d, load);
    groupDayCounts.set(d, grpCnt);
  });

  const limits = ctx.cfg.dayLimits || {};
  const dayMin = (d: Day) => Math.max(0, Math.floor(limits[d]?.min || 0));
  const dayMax = (d: Day) => Math.max(0, Math.floor(limits[d]?.max || 0));
  const belowMin = (d: Day) =>
    dayMin(d) > 0 && (streamDayCounts.get(d) || 0) < dayMin(d) ? 0 : 1;
  let maxSkipped = false;

  const candidateDays =
    opts.strictTarget && opts.preferredDay
      ? [opts.preferredDay]
      : [...DAYS].sort((a, b) => {
          if (opts.preferredDay) {
            const pa = a === opts.preferredDay ? 0 : 1;
            const pb = b === opts.preferredDay ? 0 : 1;
            if (pa !== pb) return pa - pb;
          }

          const minA = belowMin(a),
            minB = belowMin(b);
          if (minA !== minB) return minA - minB;

          if (myGroup !== "_") {
            const grpA = (groupDayCounts.get(a) || 0) > 0 ? 0 : 1;
            const grpB = (groupDayCounts.get(b) || 0) > 0 ? 0 : 1;
            if (grpA !== grpB) return grpA - grpB;
          }

          const facLoadA = ctx.perDay.get(dk(fac.id, a)) || 0;
          const facLoadB = ctx.perDay.get(dk(fac.id, b)) || 0;
          if (facLoadA !== facLoadB) return facLoadA - facLoadB;

          const streamLoadA = streamDayCounts.get(a) || 0;
          const streamLoadB = streamDayCounts.get(b) || 0;
          return streamLoadA - streamLoadB;
        });

  for (const day of candidateDays) {
    if (!ctx.cfg.workingDays.includes(day)) {
      bump("NON_WORKING");
      continue;
    }
    if (isDivisionOffDay(div, day)) {
      bump("DIV_OFF_DAY");
      continue;
    }

    const max = dayMax(day);
    if (
      !opts.ignoreDayMax &&
      max > 0 &&
      (streamDayCounts.get(day) || 0) >= max
    ) {
      bump("DAY_MAX");
      maxSkipped = true;
      continue;
    }

    if (!canFacultyTakeOnDay(ctx, fac, day, need.isLab, ignore)) {
      bump("FAC_DAY_CAP");
      continue;
    }

    const sameDayEntries = Array.from(ctx.entries.values()).filter(
      (e) =>
        e.day === day &&
        e.batchId === need.subject.batchId &&
        (e.divisionName || "") === needDivisionName(need),
    );

    const sameSubjectDayEntries = sameDayEntries.filter(
      (e) =>
        e.subjectId === need.subject.id && groupsOverlap(e.subGroup, myGroup),
    );
    const hasTheoryToday = sameSubjectDayEntries.some((e) => !e.isLab);
    const hasLabToday = sameSubjectDayEntries.some((e) => e.isLab);

    if (!need.isLab && hasTheoryToday) {
      bump("SAME_SUBJECT_TWICE");
      continue;
    }
    if (need.isLab && hasLabToday) {
      bump("SAME_SUBJECT_TWICE");
      continue;
    }

    const baseSlots = slotsForDivisionDay(ctx.cfg, targetShift, div, day);
    if (!baseSlots.length) {
      bump(div?.maxEndTime ? "DIV_END_TIME" : "OUTSIDE_SHIFT");
      continue;
    }

    const subjPrio = effectiveSubjectPriority(need.subject);

    const validSlots = baseSlots.filter((s) => !dayUsable(ctx, day, s, div));
    const validSlotStarts = validSlots.map((s) => s.start);

    const trackTodayIndices = sameDayEntries
      .filter(
        (e) => !ignore.has(e.id) && groupsOverlap(e.subGroup || "_", myGroup),
      )
      .map((e) => validSlotStarts.indexOf(toMin(e.start)))
      .filter((idx) => idx !== -1);

    const isAdjacentToExisting = (sStart: number): boolean => {
      if (!trackTodayIndices.length) return true;
      const idx = validSlotStarts.indexOf(sStart);
      if (idx === -1) return false;
      return trackTodayIndices.some((oi) => Math.abs(oi - idx) === 1);
    };

    const filteredBaseSlots =
      opts.strictTarget && opts.preferredSlotStart !== undefined
        ? baseSlots.filter((s) => s.start === opts.preferredSlotStart)
        : baseSlots;

    const orderedSlots = need.isLab
      ? [...filteredBaseSlots].sort((a, b) => {
          if (opts.preferredSlotStart !== undefined) {
            const pa = a.start === opts.preferredSlotStart ? 0 : 1;
            const pb = b.start === opts.preferredSlotStart ? 0 : 1;
            if (pa !== pb) return pa - pb;
          }
          const adjA = isAdjacentToExisting(a.start) ? 0 : 1;
          const adjB = isAdjacentToExisting(b.start) ? 0 : 1;
          if (adjA !== adjB) return adjA - adjB;
          const aOverlap = slotOverlapsOtherShift(ctx.cfg, targetShift, a)
            ? 1
            : 0;
          const bOverlap = slotOverlapsOtherShift(ctx.cfg, targetShift, b)
            ? 1
            : 0;
          if (aOverlap !== bOverlap) return aOverlap - bOverlap;
          const aShort = a.end - a.start < 50 ? 1 : 0;
          const bShort = b.end - b.start < 50 ? 1 : 0;
          return aShort - bShort || a.start - b.start;
        })
      : [...filteredBaseSlots].sort((a, b) => {
          if (opts.preferredSlotStart !== undefined) {
            const pa = a.start === opts.preferredSlotStart ? 0 : 1;
            const pb = b.start === opts.preferredSlotStart ? 0 : 1;
            if (pa !== pb) return pa - pb;
          }
          const adjA = isAdjacentToExisting(a.start) ? 0 : 1;
          const adjB = isAdjacentToExisting(b.start) ? 0 : 1;
          if (adjA !== adjB) return adjA - adjB;
          if (ctx.preferLateLowPriority && subjPrio === 3)
            return b.start - a.start;
          return a.start - b.start;
        });

    for (const slot of orderedSlots) {
      const dayIssue = dayUsable(ctx, day, slot, div);
      if (dayIssue) {
        bump(dayIssue);
        continue;
      }
      if (!facAvailable(fac, day, slot.start, slot.end)) {
        bump("FAC_UNAVAILABLE");
        continue;
      }

      const mySlotIdx = validSlotStarts.indexOf(slot.start);
      if (!opts.skipStartLimit && mySlotIdx > 1) {
        const hasEarlyAnchor = sameDayEntries.some((e) => {
          if (ignore.has(e.id)) return false;
          if (!groupsOverlap(e.subGroup || "_", myGroup)) return false;
          const idx = validSlotStarts.indexOf(toMin(e.start));
          return idx === 0 || idx === 1;
        });
        if (!hasEarlyAnchor) {
          bump("LATE_START");
          continue;
        }
      }

      const softBlockers: string[] = [];
      const fHit = ctx.fBusy.get(sk(fac.id, day, slot.start));
      if (fHit && !ignore.has(fHit)) {
        bump("FAC_BUSY");
        softBlockers.push(fHit);
      }

      const baseDivKey = `${need.subject.batchId}:${needDivisionName(need)}@${day}@${slot.start}`;
      const divSlotOccupants = ctx.dBusy.get(baseDivKey) || [];
      let isDivBusy = false;

      if (divSlotOccupants.length > 0) {
        for (const occ of divSlotOccupants) {
          const occGroup = occ.subGroup || "_";
          if (groupsOverlap(myGroup, occGroup)) {
            if (!ignore.has(occ.needId)) {
              isDivBusy = true;
              softBlockers.push(occ.needId);
            }
          }
        }
      }

      if (isDivBusy) {
        bump("DIV_BUSY");
      }

      if (!opts.skipContinuity) {
        const divAllDayOccupants = sameDayEntries.filter((e) => {
          const occGroup = e.subGroup || "_";
          return groupsOverlap(occGroup, myGroup);
        });

        if (divAllDayOccupants.length > 0 && mySlotIdx !== -1) {
          const occupiedIndices = divAllDayOccupants
            .map((e) => validSlotStarts.indexOf(toMin(e.start)))
            .filter((idx) => idx !== -1);

          if (occupiedIndices.length > 0) {
            const minI = Math.min(...occupiedIndices);
            const maxI = Math.max(...occupiedIndices);

            if (mySlotIdx < minI - 1 || mySlotIdx > maxI + 1) {
              const boundaryEntries = divAllDayOccupants.filter((e) => {
                const idx = validSlotStarts.indexOf(toMin(e.start));
                return idx === minI || idx === maxI;
              });

              const activeGapBlockers = boundaryEntries
                .map((e) => e.id)
                .filter((id) => !ignore.has(id));

              if (activeGapBlockers.length > 0) {
                bump("DIV_GAP");
                softBlockers.push(...activeGapBlockers);
              }
            }
          }
        }

        const allDayEntriesBatch = Array.from(ctx.entries.values()).filter(
          (e) => e.day === day && e.batchId === need.subject.batchId,
        );

        const myDiv = needDivisionName(need) || "_";
        const affectedTracks: { div: string; grp: string }[] = [
          { div: myDiv, grp: myGroup },
        ];

        for (const e of allDayEntriesBatch) {
          const eDiv = e.divisionName || "_";
          const eGrp = e.subGroup || "_";
          if (myDiv === "_" || myDiv === eDiv) {
            if (myGroup === "_" || myGroup === eGrp) {
              if (
                !affectedTracks.some((t) => t.div === eDiv && t.grp === eGrp)
              ) {
                affectedTracks.push({ div: eDiv, grp: eGrp });
              }
            }
          }
        }

        let groupGapCreated = false;
        const activeGroupGapBlockers = new Set<string>();

        for (const track of affectedTracks) {
          const trackEntries = allDayEntriesBatch.filter((e) => {
            const eDiv = e.divisionName || "_";
            const eGrp = e.subGroup || "_";
            return (
              (eDiv === "_" || eDiv === track.div) &&
              (eGrp === "_" || eGrp === track.grp)
            );
          });

          if (trackEntries.length > 0 && mySlotIdx !== -1) {
            const occupiedIndices = trackEntries
              .map((e) => validSlotStarts.indexOf(toMin(e.start)))
              .filter((idx) => idx !== -1);

            if (occupiedIndices.length > 0) {
              const minI = Math.min(...occupiedIndices);
              const maxI = Math.max(...occupiedIndices);

              if (mySlotIdx < minI - 1 || mySlotIdx > maxI + 1) {
                groupGapCreated = true;
                const boundaryEntries = trackEntries.filter((e) => {
                  const idx = validSlotStarts.indexOf(toMin(e.start));
                  return idx === minI || idx === maxI;
                });
                boundaryEntries.forEach((e) => {
                  if (!ignore.has(e.id)) activeGroupGapBlockers.add(e.id);
                });
              }
            }
          }
        }

        if (groupGapCreated && activeGroupGapBlockers.size > 0) {
          bump("GROUP_GAP");
          softBlockers.push(...activeGroupGapBlockers);
        }
      }

      const rooms = candidateRooms(ctx, need, div, day, slot);
      if (!rooms.length) {
        const typeExists = ctx.rooms.some((r) =>
          need.isLab ? r.type === "Computer Lab" : r.type === "Lecture Room",
        );
        bump(
          typeExists
            ? need.isLab
              ? "LAB_INELIGIBLE"
              : "ROOM_INELIGIBLE"
            : "NO_ROOM_TYPE",
        );
        continue;
      }

      const free = rooms.find((r) => {
        const h = ctx.rBusy.get(sk(r.id, day, slot.start));
        return !h || ignore.has(h);
      });
      if (!free) {
        bump(need.isLab ? "LAB_BUSY" : "ROOM_BUSY");
        const occ = rooms
          .map((r) => ctx.rBusy.get(sk(r.id, day, slot.start)))
          .filter(Boolean) as string[];
        if (!softBlockers.length && occ.length)
          blockers.push({ day, slot, needIds: [occ[0]] });
        continue;
      }

      if (softBlockers.length === 0) {
        const prevSlot = baseSlots.find((s) => s.end === slot.start);
        const nextSlot = baseSlots.find((s) => s.start === slot.end);
        let hasConsecutive = false;

        const checkConsecutive = (sStart: number) => {
          const occs =
            ctx.dBusy.get(
              `${need.subject.batchId}:${needDivisionName(need)}@${day}@${sStart}`,
            ) || [];
          for (const occ of occs) {
            const occGroup = occ.subGroup || "_";
            if (occGroup === "_" || myGroup === "_" || occGroup === myGroup) {
              const e = ctx.entries.get(occ.needId);
              if (e) {
                if (
                  e.facultyId === need.facultyId &&
                  e.subjectId !== need.subject.id
                ) {
                  if (!ignore.has(e.id)) {
                    bump("CONSECUTIVE_FACULTY");
                    softBlockers.push(e.id);
                  }
                }
                if (e.subjectId === need.subject.id) {
                  hasConsecutive = true;
                }
              }
            }
          }
        };

        if (prevSlot) checkConsecutive(prevSlot.start);
        if (nextSlot) checkConsecutive(nextSlot.start);

        if (
          softBlockers.length === 0 &&
          hasConsecutive &&
          opts.exclude === undefined &&
          !opts.strictTarget
        ) {
          const altOpts = {
            ...opts,
            exclude: (p: Placement) => p.slot.start === slot.start,
          };
          const altRes = findPlacement(ctx, need, altOpts);
          if (altRes.placement) return altRes;
        }
      }

      if (softBlockers.length) {
        blockers.push({
          day,
          slot,
          needIds: Array.from(new Set(softBlockers)),
        });
        continue;
      }

      if (opts.exclude?.({ day, slot, roomId: free.id })) continue;
      return { placement: { day, slot, roomId: free.id }, reasons, blockers };
    }
  }
  if (maxSkipped && !opts.ignoreDayMax) {
    return findPlacement(ctx, need, { ...opts, ignoreDayMax: true });
  }
  return { reasons, blockers };
}

function commit(ctx: Ctx, need: LectureNeed, p: Placement): TimetableEntry {
  const existing = ctx.entries.get(need.id);
  if (existing && !ctx.remaining.has(need.id)) {
    return existing;
  }
  if (!ctx.remaining.has(need.id)) {
    ctx.remaining.add(need.id);
  }

  const entry: TimetableEntry = {
    id: need.id,
    day: p.day,
    start: toHM(p.slot.start),
    end: toHM(p.slot.end),
    subjectId: need.subject.id,
    facultyId: need.facultyId,
    roomId: p.roomId,
    batchId: need.subject.batchId,
    divisionName: needDivisionName(need) || undefined,
    subGroup: needGroup(need) || undefined,
    isLab: need.isLab,
  };

  ctx.entries.set(need.id, entry);
  ctx.remaining.delete(need.id);

  ctx.fBusy.set(sk(need.facultyId, p.day, p.slot.start), need.id);
  ctx.rBusy.set(sk(p.roomId, p.day, p.slot.start), need.id);

  const baseDivKey = `${need.subject.batchId}:${needDivisionName(need)}@${p.day}@${p.slot.start}`;
  const occs = ctx.dBusy.get(baseDivKey) || [];
  if (!occs.some((o) => o.needId === need.id)) {
    occs.push({ needId: need.id, subGroup: needGroup(need) || "_" });
  }
  ctx.dBusy.set(baseDivKey, occs);

  const shift = needShift(ctx, need);
  if (shift === "Morning") {
    ctx.usedMorning.set(
      need.facultyId,
      (ctx.usedMorning.get(need.facultyId) || 0) + 1,
    );
  } else {
    ctx.usedAfternoon.set(
      need.facultyId,
      (ctx.usedAfternoon.get(need.facultyId) || 0) + 1,
    );
  }

  ctx.perDay.set(
    dk(need.facultyId, p.day),
    (ctx.perDay.get(dk(need.facultyId, p.day)) || 0) + 1,
  );
  return entry;
}

function release(ctx: Ctx, needId: string) {
  const entry = ctx.entries.get(needId);
  if (!entry) {
    ctx.remaining.add(needId);
    return;
  }

  const start = toMin(entry.start);
  ctx.entries.delete(needId);
  ctx.remaining.add(needId);

  ctx.fBusy.delete(sk(entry.facultyId, entry.day, start));
  ctx.rBusy.delete(sk(entry.roomId, entry.day, start));

  const baseDivKey = `${entry.batchId}:${entry.divisionName || ""}@${entry.day}@${start}`;
  let occs = ctx.dBusy.get(baseDivKey) || [];
  occs = occs.filter((o) => o.needId !== needId);
  if (occs.length === 0) {
    ctx.dBusy.delete(baseDivKey);
  } else {
    ctx.dBusy.set(baseDivKey, occs);
  }

  const shift = entryShift(ctx, entry);
  if (shift === "Morning") {
    ctx.usedMorning.set(
      entry.facultyId,
      Math.max(0, (ctx.usedMorning.get(entry.facultyId) || 0) - 1),
    );
  } else {
    ctx.usedAfternoon.set(
      entry.facultyId,
      Math.max(0, (ctx.usedAfternoon.get(entry.facultyId) || 0) - 1),
    );
  }

  ctx.perDay.set(
    dk(entry.facultyId, entry.day),
    Math.max(0, (ctx.perDay.get(dk(entry.facultyId, entry.day)) || 0) - 1),
  );
}

function extractPlacement(entry: TimetableEntry): Placement {
  return {
    day: entry.day,
    slot: { start: toMin(entry.start), end: toMin(entry.end) },
    roomId: entry.roomId,
  };
}

function snapshotCtx(ctx: Ctx) {
  return {
    remaining: new Set(ctx.remaining),
    entries: new Map(ctx.entries),
    fBusy: new Map(ctx.fBusy),
    rBusy: new Map(ctx.rBusy),
    dBusy: new Map(
      Array.from(ctx.dBusy.entries()).map(([k, v]) => [
        k,
        v.map((item) => ({ ...item })),
      ]),
    ),
    usedMorning: new Map(ctx.usedMorning),
    usedAfternoon: new Map(ctx.usedAfternoon),
    perDay: new Map(ctx.perDay),
  };
}

function restoreCtx(ctx: Ctx, snap: ReturnType<typeof snapshotCtx>) {
  ctx.remaining = snap.remaining;
  ctx.entries = snap.entries;
  ctx.fBusy = snap.fBusy;
  ctx.rBusy = snap.rBusy;
  ctx.dBusy = snap.dBusy;
  ctx.usedMorning = snap.usedMorning;
  ctx.usedAfternoon = snap.usedAfternoon;
  ctx.perDay = snap.perDay;
}

function placeWithBacktracking(
  ctx: Ctx,
  needId: string,
  depth: number = 2,
  visited: Set<string> = new Set(),
  skipContinuity = false,
  skipStartLimit = false,
  preferredDay?: Day,
  preferredSlotStart?: number,
  strictTarget = false,
): boolean {
  const need = ctx.needs.get(needId);
  if (!need) return false;
  if (ctx.entries.has(needId) && !ctx.remaining.has(needId)) return true;

  const res = findPlacement(ctx, need, {
    skipContinuity,
    skipStartLimit,
    preferredDay,
    preferredSlotStart,
    strictTarget,
  });

  if (res.placement) {
    commit(ctx, need, res.placement);
    return true;
  }

  if (depth <= 0) return false;

  res.blockers.sort((a, b) => {
    const aHasVisiting = a.needIds.some(
      (id) => ctx.needs.get(id)?.priority === 0,
    )
      ? 1
      : 0;
    const bHasVisiting = b.needIds.some(
      (id) => ctx.needs.get(id)?.priority === 0,
    )
      ? 1
      : 0;
    if (aHasVisiting !== bHasVisiting) return aHasVisiting - bHasVisiting;

    const aHasLab = a.needIds.some((id) => ctx.needs.get(id)?.isLab) ? 1 : 0;
    const bHasLab = b.needIds.some((id) => ctx.needs.get(id)?.isLab) ? 1 : 0;
    return aHasLab - bHasLab;
  });

  for (const b of res.blockers.slice(0, 30)) {
    const swapKey = `${b.day}-${b.slot.start}-${b.needIds.join(",")}`;
    if (visited.has(swapKey)) continue;

    const victimIds = b.needIds.filter((id) => ctx.entries.has(id));
    if (victimIds.length === 0) continue;

    const stateSnapshot = snapshotCtx(ctx);

    victimIds.forEach((id) => release(ctx, id));
    const nextVisited = new Set(visited).add(swapKey);

    const retry = findPlacement(ctx, need, {
      exclude: (p) => p.day !== b.day || p.slot.start !== b.slot.start,
      skipContinuity,
      skipStartLimit,
      preferredDay: b.day,
      preferredSlotStart: b.slot.start,
      strictTarget: true,
    });
    const direct = retry.placement;

    if (direct) {
      commit(ctx, need, direct);
      let allVictimsReplaced = true;

      for (const vid of victimIds) {
        if (
          !placeWithBacktracking(
            ctx,
            vid,
            depth - 1,
            nextVisited,
            skipContinuity,
            skipStartLimit,
          )
        ) {
          allVictimsReplaced = false;
          break;
        }
      }

      if (allVictimsReplaced) return true;
    }

    restoreCtx(ctx, stateSnapshot);
  }
  return false;
}

function repairUnplacedViaSwap(ctx: Ctx): boolean {
  let anyRepaired = false;
  for (const needId of Array.from(ctx.remaining)) {
    const need = ctx.needs.get(needId);
    if (!need) continue;
    const shift = needShift(ctx, need);
    const div = divisionOf(ctx, need.subject, needDivisionName(need));
    const myGroup = needGroup(need) || "_";

    for (const day of DAYS) {
      if (!ctx.cfg.workingDays.includes(day) || isDivisionOffDay(div, day))
        continue;
      const slots = slotsForDivisionDay(ctx.cfg, shift, div, day);
      for (const slot of slots) {
        if (dayUsable(ctx, day, slot, div)) continue;
        const rooms = candidateRooms(ctx, need, div, day, slot);
        if (!rooms.length) continue;

        const baseDivKey = `${need.subject.batchId}:${needDivisionName(need)}@${day}@${slot.start}`;
        const occs = (ctx.dBusy.get(baseDivKey) || []).filter((o) =>
          groupsOverlap(myGroup, o.subGroup || "_"),
        );
        if (!occs.length) continue;

        const occupantEntries = occs
          .map((o) => ctx.entries.get(o.needId))
          .filter((e): e is TimetableEntry => !!e && ctx.needs.has(e.id));

        if (occupantEntries.some((e) => ctx.needs.get(e.id)?.priority === 0))
          continue;

        const snap = snapshotCtx(ctx);
        for (const oe of occupantEntries) release(ctx, oe.id);

        const targetRes = findPlacement(ctx, need, {
          exclude: (p) => p.day !== day || p.slot.start !== slot.start,
        });

        let movedAll = !!targetRes.placement;
        if (targetRes.placement) {
          commit(ctx, need, targetRes.placement);
          for (const oe of occupantEntries) {
            const ok = placeWithBacktracking(ctx, oe.id, 2);
            if (!ok) {
              movedAll = false;
              break;
            }
          }
        }

        if (movedAll) {
          anyRepaired = true;
          break;
        }
        restoreCtx(ctx, snap);
      }
      if (anyRepaired && !ctx.remaining.has(needId)) break;
    }
  }
  return anyRepaired;
}

function buildDetails(ctx: Ctx, need: LectureNeed, fac?: Faculty): string[] {
  const out: string[] = [];
  const shift = needShift(ctx, need);
  const divName = needDivisionName(need);
  const div = divisionOf(ctx, need.subject, divName);
  const workDays = DAYS.filter(
    (d) => ctx.cfg.workingDays.includes(d) && !isDivisionOffDay(div, d),
  );

  if (fac) {
    const availDays = workDays.filter((d) =>
      (fac.availability || []).some((w) => w.day === d),
    );
    out.push(
      `${fac.name} is available on ${availDays.length ? availDays.join(", ") : "no working day"} — ${(fac.availability || []).length} availability window(s) configured.`,
    );
    const used =
      shift === "Morning"
        ? ctx.usedMorning.get(fac.id) || 0
        : ctx.usedAfternoon.get(fac.id) || 0;
    const cap = shift === "Morning" ? getMornCap(fac) : getAftCap(fac);
    out.push(
      `${shift} workload: ${used} of ${cap} weekly lectures already used.`,
    );
    out.push(
      `Lectures already assigned per day — ${workDays.map((d) => `${d}: ${ctx.perDay.get(dk(fac.id, d)) || 0}`).join(", ")}.`,
    );
  }

  const usable = workDays.reduce(
    (sum, d) =>
      sum +
      slotsForDivisionDay(ctx.cfg, shift, div, d).filter(
        (s) => !dayUsable(ctx, d, s, div),
      ).length,
    0,
  );
  const myGroup = needGroup(need) || "_";
  const groupEntries = Array.from(ctx.entries.values()).filter(
    (e) =>
      e.batchId === need.subject.batchId &&
      (e.divisionName || "") === divName &&
      (e.subGroup || "_") === myGroup,
  );

  out.push(
    `This track (${myGroup === "_" ? "Whole Division" : myGroup}) already occupies ${groupEntries.length} of ${usable} usable ${shift.toLowerCase()} periods this week.`,
  );

  const probeDay = workDays[0] || "Mon";
  const probeSlot = slotsForDivisionDay(ctx.cfg, shift, div, probeDay)[0] || {
    start: 0,
    end: 60,
  };
  const eligible = candidateRooms(ctx, need, div, probeDay, probeSlot).length;
  const totalOfType = ctx.rooms.filter(
    (r) => r.type === (need.isLab ? "Computer Lab" : "Lecture Room"),
  ).length;
  out.push(
    `${eligible} of ${totalOfType} ${need.isLab ? "laboratories" : "lecture rooms"} pass the eligibility rules for this class.`,
  );

  const limits = ctx.cfg.dayLimits || {};
  const capped = workDays.filter((d) => (limits[d]?.max || 0) > 0);
  if (capped.length) {
    out.push(
      `Day maximums in force: ${capped.map((d) => `${d} ≤ ${limits[d]?.max}`).join(", ")}.`,
    );
  }
  return out;
}

function topReasons(reasons: Record<string, number>) {
  return Object.entries(reasons)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([reason, count]) => ({ reason, count }));
}

function suggestionFor(reasons: { reason: string }[], fac?: Faculty): string {
  const top = reasons[0]?.reason || "";
  if (top === REASONS.FAC_UNAVAILABLE)
    return `Widen ${fac?.name || "the faculty"}'s availability windows, or assign another faculty.`;
  if (top === REASONS.FAC_CAP)
    return `Raise ${fac?.name || "the faculty"}'s shift max credits or split the load with a second faculty.`;
  if (top === REASONS.FAC_DAY_CAP)
    return `Faculty daily cap reached (7th lecture requires ≥2 labs on that day) — spread load across days or add labs.`;
  if (top === REASONS.FAC_BUSY)
    return "This faculty is over-subscribed — reduce their subjects or add a co-faculty.";
  if (top === REASONS.SAME_SUBJECT_TWICE)
    return "Allow the same subject to be scheduled multiple times per day, or spread over more days.";
  if (top === REASONS.DIV_BUSY)
    return "The division's day is full — add lectures per day or enable another working day.";
  if (top === REASONS.DIV_OFF_DAY)
    return "Remove this day from the division's off days on the Batches page, or reduce weekly lectures.";
  if (top === REASONS.DIV_END_TIME)
    return "Extend the division's Max End Time cut-off on the Batches page, or spread lectures across more days.";
  if (
    top === REASONS.DIV_GAP ||
    top === REASONS.DIVISION_CONTINUITY ||
    top === REASONS.GROUP_GAP ||
    top === REASONS.GROUP_CONTINUITY
  )
    return "Division/Group continuity could not be met. Try adjusting faculty availability or swapping subjects to close gaps.";
  if (top === REASONS.LATE_START)
    return "Could not anchor an early slot (1st or 2nd lecture) for this division. Check room shifting or faculty availability in early slots.";
  if (top === REASONS.ROOM_BUSY)
    return "Add another lecture room, or stagger the shift timings.";
  if (top === REASONS.LAB_BUSY)
    return "Every eligible laboratory is booked at those hours — add a lab or widen lab availability.";
  if (top === REASONS.ROOM_INELIGIBLE)
    return "Relax the room eligibility rules (department, course, semester, division).";
  if (top === REASONS.LAB_INELIGIBLE)
    return "No lab allows this program/course/division — update the lab eligibility rules on the Rooms page.";
  if (top === REASONS.NO_ROOM_TYPE)
    return "Create at least one room of the required type on the Rooms page.";
  if (top === REASONS.RECESS)
    return "Shorten the recess/lunch window or shift it earlier/later.";
  if (top === REASONS.SATURDAY)
    return "Extend the Saturday cut-off or move the load to weekdays.";
  if (top === REASONS.PARTNER)
    return "Free a common slot for both parallel electives, or unlink them.";
  if (top === REASONS.CONSECUTIVE_FACULTY)
    return "Insert a gap period or assign a different faculty for consecutive slots.";
  if (top === REASONS.DAY_MAX)
    return "Raise the day-wise maximum lectures on the Dashboard, or spread this class's load over more days.";
  return "Algorithm limitation — increase lectures per day, add rooms, or split the workload across more faculties.";
}

function blockingResourceFor(
  reason: string,
  facName: string,
  isLab: boolean,
  divLabel: string,
): string {
  if (
    reason === REASONS.FAC_UNAVAILABLE ||
    reason === REASONS.FAC_BUSY ||
    reason === REASONS.FAC_CAP ||
    reason === REASONS.FAC_DAY_CAP
  )
    return `Faculty: ${facName}`;
  if (
    reason === REASONS.DIV_BUSY ||
    reason === REASONS.DIV_OFF_DAY ||
    reason === REASONS.DIV_END_TIME ||
    reason === REASONS.DIV_GAP ||
    reason === REASONS.DIVISION_CONTINUITY ||
    reason === REASONS.GROUP_GAP ||
    reason === REASONS.GROUP_CONTINUITY ||
    reason === REASONS.LATE_START
  )
    return `Division/Group: ${divLabel}`;
  if (reason === REASONS.SAME_SUBJECT_TWICE) return `Subject: ${divLabel}`;
  if (reason === REASONS.RECESS) return "Break / Lunch window";
  if (reason === REASONS.SATURDAY) return "Saturday cut-off";
  if (reason === REASONS.NON_WORKING) return "Working-day settings";
  if (reason.includes("lab") || reason.includes("labor")) return "Laboratories";
  if (reason.includes("room")) return isLab ? "Laboratories" : "Lecture Rooms";
  return isLab ? "Laboratories" : "Lecture Rooms";
}

export interface GenerateInput {
  subjects: Subject[];
  faculties: Faculty[];
  rooms: Room[];
  batches: Batch[];
  config?: Partial<Settings> | null;
  /** Optional: push low-priority (2-credit) theory lectures toward the last slots of the day (default false). */
  preferLateLowPriority?: boolean;
}

export interface GenerateResult {
  entries: TimetableEntry[];
  unscheduled: UnscheduledItem[];
  workload: {
    subjectId: string;
    name: string;
    expected: number;
    scheduled: number;
    ok: boolean;
    perFaculty: {
      facultyId: string;
      name: string;
      expected: number;
      scheduled: number;
    }[];
  }[];
  facultyLoad: {
    facultyId: string;
    name: string;
    usedMorning: number;
    capMorning: number;
    usedAfternoon: number;
    capAfternoon: number;
    used: number;
    cap: number;
  }[];
  health: HealthReport;
  creditsUsed: Record<string, number>;
}

function runCoreSchedule(
  input: GenerateInput,
  allowRepair = true,
): GenerateResult {
  const cfg = normalizeSettings(input.config);
  const rawNeeds = buildNeeds(input.subjects, input.faculties);

  const ctx: Ctx = {
    cfg,
    subjects: input.subjects,
    faculties: input.faculties,
    rooms: input.rooms,
    batches: input.batches,
    preferLateLowPriority: Boolean(input.preferLateLowPriority),

    needs: new Map(rawNeeds.map((n) => [n.id, n])),
    remaining: new Set(rawNeeds.map((n) => n.id)),
    entries: new Map(),

    fBusy: new Map(),
    rBusy: new Map(),
    dBusy: new Map(),
    usedMorning: new Map(),
    usedAfternoon: new Map(),
    perDay: new Map(),
  };

  const groups = new Map<string, LectureNeed[]>();
  const solo: LectureNeed[] = [];
  for (const n of rawNeeds) {
    if (!n.parallelGroupId) {
      solo.push(n);
      continue;
    }
    const arr = groups.get(n.parallelGroupId) || [];
    arr.push(n);
    groups.set(n.parallelGroupId, arr);
  }

  const visitingGroups = new Map<string, LectureNeed[]>();
  const regularGroups = new Map<string, LectureNeed[]>();

  for (const [pgid, arr] of groups) {
    if (arr.some((n) => n.priority === 0)) {
      visitingGroups.set(pgid, arr);
    } else {
      regularGroups.set(pgid, arr);
    }
  }

  const visitingSolo = solo.filter((n) => n.priority === 0);
  const regularSolo = solo.filter((n) => n.priority !== 0);

  const processGroups = (targetGroups: Map<string, LectureNeed[]>) => {
    for (const [, arr] of targetGroups) {
      const pairs: LectureNeed[][] = [];
      const bySubject = new Map<string, LectureNeed[]>();
      for (const n of arr) {
        const l = bySubject.get(n.subject.id) || [];
        l.push(n);
        bySubject.set(n.subject.id, l);
      }
      const lists = [...bySubject.values()];
      const maxLen = Math.max(...lists.map((l) => l.length));
      for (let i = 0; i < maxLen; i++)
        pairs.push(lists.map((l) => l[i]).filter(Boolean));

      for (const pair of pairs) {
        const placedNow: string[] = [];
        let okAll = true;
        let firstPlacement: Placement | undefined;

        for (const n of pair) {
          const res = firstPlacement
            ? findPlacement(ctx, n, {
                exclude: (p) =>
                  !(
                    p.day === firstPlacement!.day &&
                    p.slot.start === firstPlacement!.slot.start
                  ),
              })
            : findPlacement(ctx, n);

          if (!res.placement) {
            if (firstPlacement) {
              okAll = false;
              break;
            }
            const ok = placeWithBacktracking(ctx, n.id, 2);
            if (!ok) {
              okAll = false;
              break;
            }
            placedNow.push(n.id);
            const activeEntry = ctx.entries.get(n.id)!;
            firstPlacement = extractPlacement(activeEntry);
            continue;
          }

          commit(ctx, n, res.placement);
          placedNow.push(n.id);
          firstPlacement = res.placement;
        }

        if (!okAll) {
          placedNow.forEach((id) => release(ctx, id));
          for (const n of pair) {
            placeWithBacktracking(ctx, n.id, 2);
          }
        }
      }
    }
  };

  const processSolos = (targetSolos: LectureNeed[]) => {
    const needsByDiv = new Map<string, string[]>();
    for (const n of targetSolos) {
      const key = needDivKey(n);
      if (!needsByDiv.has(key)) needsByDiv.set(key, []);
      needsByDiv.get(key)!.push(n.id);
    }

    const rrSolo: string[] = [];
    let added = true;
    while (added) {
      added = false;
      for (const [, list] of needsByDiv) {
        if (list.length > 0) {
          rrSolo.push(list.shift()!);
          added = true;
        }
      }
    }

    for (const needId of rrSolo) {
      placeWithBacktracking(ctx, needId, 2);
    }
  };

  processGroups(visitingGroups);
  processSolos(visitingSolo);

  processGroups(regularGroups);
  processSolos(regularSolo);

  let improved = true;
  let optimizationPasses = 0;

  while (improved && optimizationPasses < 10) {
    improved = false;
    optimizationPasses++;

    const failedIds = Array.from(ctx.remaining);
    for (const needId of failedIds) {
      if (placeWithBacktracking(ctx, needId, 3)) {
        improved = true;
      }
    }
  }

  if (allowRepair && ctx.remaining.size > 0) {
    let repairPasses = 0;
    while (ctx.remaining.size > 0 && repairPasses < 4) {
      repairPasses++;
      if (!repairUnplacedViaSwap(ctx)) break;
      for (const needId of Array.from(ctx.remaining)) {
        placeWithBacktracking(ctx, needId, 2);
      }
    }
  }

  if (allowRepair && ctx.remaining.size > 0) {
    for (const needId of Array.from(ctx.remaining)) {
      placeWithBacktracking(ctx, needId, 2, new Set(), true, false);
    }
  }

  if (allowRepair && ctx.remaining.size > 0) {
    for (const needId of Array.from(ctx.remaining)) {
      placeWithBacktracking(ctx, needId, 2, new Set(), true, true);
    }
  }

  // --- BIDIRECTIONAL COMPRESSION / GAP CLOSING PHASE ---
  let gapClosed = true;
  let compressionPasses = 0;

  while (gapClosed && compressionPasses < 16) {
    gapClosed = false;
    compressionPasses++;

    const divDays = new Set<string>();
    for (const e of ctx.entries.values()) {
      divDays.add(`${e.batchId}:${e.divisionName || ""}@${e.day}`);
    }

    for (const dd of divDays) {
      if (gapClosed) break;

      const [batchDiv, day] = dd.split("@");
      const [batchId, divName] = batchDiv.split(":");

      const dayEntries = Array.from(ctx.entries.values()).filter(
        (e) =>
          e.batchId === batchId &&
          (e.divisionName || "") === divName &&
          e.day === day,
      );

      if (dayEntries.length <= 1) continue;

      const trackGroups = Array.from(
        new Set(dayEntries.map((e) => e.subGroup || "_")),
      );

      for (const trk of trackGroups) {
        if (gapClosed) break;
        const trkEntries = dayEntries.filter(
          (e) => (e.subGroup || "_") === trk,
        );
        if (trkEntries.length <= 1) continue;

        const sampleEntry = trkEntries[0];
        const need = ctx.needs.get(sampleEntry.id);
        if (!need) continue;
        const shift = needShift(ctx, need);
        const div = divisionOf(ctx, need.subject, divName);
        const slots = slotsForDivisionDay(
          ctx.cfg,
          shift,
          div,
          day as Day,
        ).filter((s) => !dayUsable(ctx, day as Day, s, div));

        const tryShiftGroupToSlot = (
          occupants: TimetableEntry[],
          targetSlot: SlotDef,
          skipStartLimit = false,
        ): boolean => {
          const snap = snapshotCtx(ctx);
          for (const occ of occupants) release(ctx, occ.id);

          let canMoveAll = true;
          for (const occ of occupants) {
            const ok = placeWithBacktracking(
              ctx,
              occ.id,
              3,
              new Set(),
              true,
              skipStartLimit,
              day as Day,
              targetSlot.start,
              true, // strictTarget: must land on targetSlot.start (never fall back to old slot)
            );
            const placedEntry = ctx.entries.get(occ.id);
            if (
              !ok ||
              !placedEntry ||
              placedEntry.day !== day ||
              toMin(placedEntry.start) !== targetSlot.start
            ) {
              canMoveAll = false;
              break;
            }
          }

          if (canMoveAll) return true;

          restoreCtx(ctx, snap);
          return false;
        };

        // Pass A: Pull later lectures earlier into empty slots
        for (let i = 0; i < slots.length - 1; i++) {
          const slotI = slots[i];
          const occupantsI = trkEntries.filter(
            (e) => toMin(e.start) === slotI.start,
          );
          if (occupantsI.length > 0) continue;

          for (let j = i + 1; j < slots.length; j++) {
            const slotJ = slots[j];
            const occupantsJ = trkEntries.filter(
              (e) => toMin(e.start) === slotJ.start,
            );
            if (!occupantsJ.length) continue;

            if (tryShiftGroupToSlot(occupantsJ, slotI, false)) {
              gapClosed = true;
              break;
            }
          }
          if (gapClosed) break;
        }

        if (gapClosed) break;

        // Pass B: If an internal gap still exists, try pushing the earliest slot down into slot 1 to close it
        const occIndices = Array.from(
          new Set(
            trkEntries
              .map((e) => slots.findIndex((s) => s.start === toMin(e.start)))
              .filter((idx) => idx !== -1),
          ),
        ).sort((a, b) => a - b);

        if (occIndices.length >= 2) {
          const minIdx = occIndices[0];
          const maxIdx = occIndices[occIndices.length - 1];
          for (let gapIdx = minIdx + 1; gapIdx < maxIdx; gapIdx++) {
            if (occIndices.includes(gapIdx)) continue;
            if (minIdx === 0 && gapIdx === 1) {
              const firstOccupants = trkEntries.filter(
                (e) => toMin(e.start) === slots[minIdx].start,
              );
              if (
                firstOccupants.length &&
                tryShiftGroupToSlot(firstOccupants, slots[gapIdx], false)
              ) {
                gapClosed = true;
                break;
              }
            }
          }
        }
      }
    }
  }

  // --- FINAL HARD VALIDATION PASS ---
  let validationReruns = 0;
  let validationDirty = true;
  while (validationDirty && validationReruns < 3) {
    validationDirty = false;
    validationReruns++;
    const currentEntries = Array.from(ctx.entries.values());
    const removedIds: string[] = [];

    const facDayCounts = new Map<string, number>();
    const facDayLabCounts = new Map<string, number>();
    for (const e of currentEntries) {
      if (ctx.entries.has(e.id)) {
        const k = dk(e.facultyId, e.day);
        facDayCounts.set(k, (facDayCounts.get(k) || 0) + 1);
        if (e.isLab) facDayLabCounts.set(k, (facDayLabCounts.get(k) || 0) + 1);
      }
    }

    for (const entry of currentEntries) {
      if (!ctx.entries.has(entry.id)) continue;

      let conflictReason: string | null = null;

      const facConflicts = currentEntries.filter(
        (e) =>
          e.id !== entry.id &&
          e.facultyId === entry.facultyId &&
          e.day === entry.day &&
          e.start === entry.start &&
          ctx.entries.has(e.id),
      );
      if (facConflicts.length > 0) conflictReason = REASONS.FAC_BUSY;

      if (!conflictReason) {
        const roomConflicts = currentEntries.filter(
          (e) =>
            e.id !== entry.id &&
            e.roomId === entry.roomId &&
            e.day === entry.day &&
            e.start === entry.start &&
            ctx.entries.has(e.id),
        );
        if (roomConflicts.length > 0) conflictReason = REASONS.ROOM_BUSY;
      }

      if (!conflictReason) {
        const divConflicts = currentEntries.filter(
          (e) =>
            e.id !== entry.id &&
            e.batchId === entry.batchId &&
            (e.divisionName || "") === (entry.divisionName || "") &&
            e.day === entry.day &&
            e.start === entry.start &&
            groupsOverlap(e.subGroup, entry.subGroup) &&
            ctx.entries.has(e.id),
        );
        if (divConflicts.length > 0) conflictReason = REASONS.DIV_BUSY;
      }

      if (!conflictReason) {
        const consecutiveConflicts = currentEntries.filter(
          (e) =>
            e.id !== entry.id &&
            e.batchId === entry.batchId &&
            (e.divisionName || "") === (entry.divisionName || "") &&
            (e.subGroup || "_") === (entry.subGroup || "_") &&
            e.day === entry.day &&
            e.facultyId === entry.facultyId &&
            e.subjectId !== entry.subjectId &&
            (e.end === entry.start || e.start === entry.end) &&
            ctx.entries.has(e.id),
        );
        if (consecutiveConflicts.length > 0)
          conflictReason = REASONS.CONSECUTIVE_FACULTY;
      }

      if (!conflictReason) {
        const fac = input.faculties.find((f) => f.id === entry.facultyId);
        const facDayLimit =
          fac && typeof fac.maxPerDay === "number" && fac.maxPerDay > 0
            ? fac.maxPerDay
            : (cfg.maxFacultyLecturesPerDay ?? 7);

        const k = dk(entry.facultyId, entry.day);
        const count = facDayCounts.get(k) || 0;
        const labs = facDayLabCounts.get(k) || 0;

        if (count > facDayLimit || (count > 6 && labs < 2)) {
          conflictReason = REASONS.FAC_DAY_CAP;
          facDayCounts.set(k, count - 1);
          if (entry.isLab) facDayLabCounts.set(k, Math.max(0, labs - 1));
        }
      }

      if (conflictReason) {
        release(ctx, entry.id);
        removedIds.push(entry.id);
        validationDirty = true;
      }
    }

    for (const id of removedIds) {
      placeWithBacktracking(ctx, id, 3);
    }
  }

  const totalRequired = ctx.needs.size;
  const totalScheduled = ctx.entries.size;
  const totalRemaining = ctx.remaining.size;

  if (totalRequired !== totalScheduled + totalRemaining) {
    console.error(
      `[CRITICAL] Integrity Failure: Required(${totalRequired}) != Scheduled(${totalScheduled}) + Remaining(${totalRemaining})`,
    );
    throw new Error(
      "Internal Scheduler Invariant Violated. Check console logs.",
    );
  }

  for (const [id] of ctx.needs) {
    if (!ctx.entries.has(id) && !ctx.remaining.has(id)) {
      console.error(
        `[CRITICAL] Session ${id} has vanished entirely from both scheduled and remaining pools.`,
      );
      throw new Error("Missing Internal Session. Check console logs.");
    }
    if (ctx.entries.has(id) && ctx.remaining.has(id)) {
      console.error(
        `[CRITICAL] Session ${id} exists simultaneously as scheduled AND remaining! Duplicate detected.`,
      );
      throw new Error("Duplicate Mathematical Session. Check console logs.");
    }
  }

  const unscheduled: UnscheduledItem[] = [];
  for (const needId of ctx.remaining) {
    const need = ctx.needs.get(needId)!;
    const res = findPlacement(ctx, need);

    const fac = input.faculties.find((f) => f.id === need.facultyId);
    const r = topReasons(res.reasons);
    const reasonList = r.length
      ? r
      : [{ reason: "No feasible slot found", count: 1 }];
    const needBatch = input.batches.find((b) => b.id === need.subject.batchId);
    const divisionLabel = `${needBatch?.name || "?"}${needDivisionName(need) ? ` / ${needDivisionName(need)}` : ""}`;
    const scopeText = scopeLabel(
      needBatch,
      needDivisionName(need) || undefined,
      needGroup(need),
    );

    const rowKey = `${need.subject.id}|${need.facultyId}|${need.isLab}|${needDivKey(need)}`;
    const existing = unscheduled.find((u) => u.rowKey === rowKey);
    if (existing) {
      existing.required += 1;
    } else {
      unscheduled.push({
        rowKey,
        subjectId: need.subject.id,
        subjectName: need.subject.name,
        subjectCode: need.subject.code,
        facultyId: need.facultyId,
        facultyName: fac?.name || "—",
        isLab: need.isLab,
        divisionLabel,
        group: scopeText,
        required: 1,
        scheduled: 0,
        blockingResource: blockingResourceFor(
          reasonList[0].reason,
          fac?.name || "—",
          need.isLab,
          divisionLabel,
        ),
        reasons: reasonList,
        suggestion: suggestionFor(r, fac),
        details: buildDetails(ctx, need, fac),
      });
    }
  }

  const exportEntries = Array.from(ctx.entries.values());

  const workload = input.subjects.map((s) => {
    const expected = Array.from(ctx.needs.values()).filter(
      (n) => n.subject.id === s.id,
    ).length;
    const mine = exportEntries.filter((e) => e.subjectId === s.id);
    const scheduled = mine.length;

    if (scheduled > expected) {
      console.error(
        `[CRITICAL] Overscheduling Detected on Subject ${s.id}: ${scheduled} scheduled out of ${expected} required.`,
      );
    }

    const perFaculty = (s.facultyIds || []).map((fid) => {
      const expectedMyNeeds = Array.from(ctx.needs.values()).filter(
        (n) => n.subject.id === s.id && n.facultyId === fid,
      ).length;
      const scheduledMyNeeds = mine.filter((e) => e.facultyId === fid).length;
      if (scheduledMyNeeds > expectedMyNeeds) {
        console.error(
          `[CRITICAL] Faculty Overscheduling Detected on ${fid} for Subject ${s.id}.`,
        );
      }
      return {
        facultyId: fid,
        name: input.faculties.find((f) => f.id === fid)?.name || "?",
        expected: expectedMyNeeds,
        scheduled: scheduledMyNeeds,
      };
    });

    return {
      subjectId: s.id,
      name: s.name,
      expected,
      scheduled,
      ok: scheduled === expected,
      perFaculty,
    };
  });

  const facultyLoad = input.faculties.map((f) => {
    const mUsed = ctx.usedMorning.get(f.id) || 0;
    const aUsed = ctx.usedAfternoon.get(f.id) || 0;
    const mCap = getMornCap(f);
    const aCap = getAftCap(f);

    return {
      facultyId: f.id,
      name: f.name,
      usedMorning: mUsed,
      capMorning: mCap,
      usedAfternoon: aUsed,
      capAfternoon: aCap,
      used: mUsed + aUsed,
      cap: mCap + aCap,
    };
  });

  const health = buildHealthReport(
    { ...input, config: cfg },
    Array.from(ctx.needs.values()),
    exportEntries,
    unscheduled,
  );

  const creditsUsed: Record<string, number> = {};
  for (const f of input.faculties) {
    creditsUsed[f.id] =
      (ctx.usedMorning.get(f.id) || 0) + (ctx.usedAfternoon.get(f.id) || 0);
  }

  return {
    entries: exportEntries,
    unscheduled,
    workload,
    facultyLoad,
    health,
    creditsUsed,
  };
}

export function generateTimetable(input: GenerateInput): GenerateResult {
  return runCoreSchedule(input, true);
}

export interface DivisionReport {
  divisionLabel: string;
  shift: "Morning" | "Afternoon";
  morningPlaced: number;
  morningRequired: number;
  afternoonPlaced: number;
  afternoonRequired: number;
  status: "Complete" | "Incomplete";
  missing: number;
  reasons: { reason: string; count: number }[];
}

export interface HealthReport {
  totalNeeded: number;
  totalPlaced: number;
  completion: number;
  bottlenecks: {
    kind: "Faculty" | "Division" | "Room" | "Config";
    label: string;
    demand: number;
    capacity: number;
    note: string;
  }[];
  suggestions: string[];
  divisionReports?: DivisionReport[];
}

export function buildHealthReport(
  input: GenerateInput & { config: Settings },
  needs: LectureNeed[],
  entries: TimetableEntry[],
  unscheduled: UnscheduledItem[],
): HealthReport {
  const cfg = normalizeSettings(input.config);
  const workDays = cfg.workingDays.length;
  const uniqueDaySlots = allSlots(cfg);
  const bottlenecks: HealthReport["bottlenecks"] = [];

  for (const f of input.faculties) {
    const demand = needs.filter((n) => n.facultyId === f.id).length;
    if (!demand) continue;

    const capacity = getMornCap(f) + getAftCap(f);

    const windowSlots = (f.availability || []).reduce((acc, w) => {
      const ws = toMin(w.start),
        we = toMin(w.end);
      const fits = uniqueDaySlots.filter(
        (s) => ws <= s.start && we >= s.end,
      ).length;
      return acc + fits;
    }, 0);

    const effectiveCap = Math.min(capacity, windowSlots || 0);
    if (demand > effectiveCap) {
      bottlenecks.push({
        kind: "Faculty",
        label: f.name,
        demand,
        capacity: effectiveCap,
        note:
          windowSlots < capacity
            ? "Availability windows are too narrow for the assigned load."
            : "Assigned load exceeds the weekly shift caps.",
      });
    }
  }

  const divWorkloads = new Map<string, Map<string, number>>();
  const divDemandLabels = new Map<
    string,
    { label: string; shift: ShiftType2; div?: Division }
  >();
  const divisionReportsMap = new Map<string, DivisionReport>();

  for (const n of needs) {
    const b = input.batches.find((x) => x.id === n.subject.batchId);
    const div = n.divisionName
      ? b?.divisions?.find((d) => d.name === n.divisionName)
      : b?.divisions?.[0];

    const baseKey = `${n.subject.batchId}:${n.divisionName || ""}`;
    const shift: ShiftType2 =
      div?.shift === "Afternoon" ? "Afternoon" : "Morning";
    const label = `${b?.name || "?"}${div ? ` / ${div.name}` : ""}`;

    if (!divisionReportsMap.has(label)) {
      divisionReportsMap.set(label, {
        divisionLabel: label,
        shift,
        morningPlaced: 0,
        morningRequired: 0,
        afternoonPlaced: 0,
        afternoonRequired: 0,
        status: "Complete",
        missing: 0,
        reasons: [],
      });
    }

    const rep = divisionReportsMap.get(label)!;
    if (shift === "Morning") rep.morningRequired++;
    else rep.afternoonRequired++;

    if (!divWorkloads.has(baseKey)) {
      divWorkloads.set(baseKey, new Map());
    }
    const sgMap = divWorkloads.get(baseKey)!;
    const sg = n.group || "_";

    sgMap.set(sg, (sgMap.get(sg) || 0) + 1);

    divDemandLabels.set(baseKey, { label, shift, div });
  }

  for (const e of entries) {
    const b = input.batches.find((x) => x.id === e.batchId);
    const div = e.divisionName
      ? b?.divisions?.find((d) => d.name === e.divisionName)
      : b?.divisions?.[0];
    const shift = div?.shift || "Morning";
    const label = `${b?.name || "?"}${div ? ` / ${div.name}` : ""}`;

    const rep = divisionReportsMap.get(label);
    if (rep) {
      if (shift === "Morning") rep.morningPlaced++;
      else rep.afternoonPlaced++;
    }
  }

  for (const u of unscheduled) {
    const rep = divisionReportsMap.get(u.divisionLabel);
    if (rep) {
      rep.missing += u.required;
      for (const r of u.reasons) {
        const existing = rep.reasons.find((x) => x.reason === r.reason);
        if (existing) existing.count += r.count;
        else rep.reasons.push({ ...r });
      }
    }
  }

  for (const [baseKey, sgMap] of divWorkloads) {
    const wholeDemand = sgMap.get("_") || 0;
    let maxStreamDemand = 0;

    for (const [sg, count] of sgMap.entries()) {
      if (sg !== "_" && count > maxStreamDemand) {
        maxStreamDemand = count;
      }
    }

    const demand = wholeDemand + maxStreamDemand;
    const info = divDemandLabels.get(baseKey)!;
    const activeDivDays = cfg.workingDays.filter(
      (d) => !isDivisionOffDay(info.div, d),
    );
    const capacity = activeDivDays.reduce((sum, d) => {
      const usableDaySlots = slotsForDivisionDay(
        cfg,
        info.shift,
        info.div,
        d,
      ).filter((s) => {
        if (d === "Sat" && cfg.saturdayEnd && s.end > toMin(cfg.saturdayEnd))
          return false;
        if (inRecess(cfg, s.start, s.end)) return false;
        return true;
      });
      return sum + usableDaySlots.length;
    }, 0);

    if (demand > capacity) {
      bottlenecks.push({
        kind: "Division",
        label: info.label,
        demand,
        capacity,
        note: `Only ${capacity} usable lecture slots available across ${activeDivDays.length} active working days (check shift, off days, max end time & start-lecture setting).`,
      });
    }
  }

  const labDemand = needs.filter((n) => n.isLab).length;
  const theoryDemand = needs.length - labDemand;
  const labs = input.rooms.filter((r) => r.type === "Computer Lab").length;
  const lectureRooms = input.rooms.filter(
    (r) => r.type === "Lecture Room",
  ).length;
  const slotsPerWeek = uniqueDaySlots.length * workDays;

  if (labDemand > labs * slotsPerWeek) {
    bottlenecks.push({
      kind: "Room",
      label: "Computer Labs",
      demand: labDemand,
      capacity: labs * slotsPerWeek,
      note: "Not enough lab hours in the week.",
    });
  }
  if (theoryDemand > lectureRooms * slotsPerWeek) {
    bottlenecks.push({
      kind: "Room",
      label: "Lecture Rooms",
      demand: theoryDemand,
      capacity: lectureRooms * slotsPerWeek,
      note: "Not enough lecture room hours in the week.",
    });
  }
  if (!labs && labDemand)
    bottlenecks.push({
      kind: "Config",
      label: "No Computer Lab defined",
      demand: labDemand,
      capacity: 0,
      note: "Add at least one Computer Lab.",
    });
  if (!lectureRooms && theoryDemand)
    bottlenecks.push({
      kind: "Config",
      label: "No Lecture Room defined",
      demand: theoryDemand,
      capacity: 0,
      note: "Add at least one Lecture Room.",
    });

  const suggestions = new Set<string>();
  for (const u of unscheduled) suggestions.add(u.suggestion);
  for (const b of bottlenecks) {
    if (b.kind === "Faculty")
      suggestions.add(
        `${b.label}: needs ${b.demand} slots but can only take ${b.capacity}. Add a co-faculty or widen availability.`,
      );
    if (b.kind === "Division")
      suggestions.add(
        `${b.label}: needs ${b.demand} slots but only has ${b.capacity} usable slots. Start earlier, extend Max End Time, or add more working days.`,
      );
    if (b.kind === "Room")
      suggestions.add(
        `${b.label}: demand ${b.demand} vs capacity ${b.capacity}. Add rooms or stagger shifts.`,
      );
  }

  const divisionReports = Array.from(divisionReportsMap.values()).map((rep) => {
    rep.status = rep.missing === 0 ? "Complete" : "Incomplete";
    return rep;
  });

  const totalNeeded = needs.length;
  const totalPlaced = entries.length;

  return {
    totalNeeded,
    totalPlaced,
    completion: totalNeeded
      ? Math.round((totalPlaced / totalNeeded) * 100)
      : 100,
    bottlenecks,
    suggestions: [...suggestions].slice(0, 8),
    divisionReports,
  };
}

export interface WhatIfResult {
  label: string;
  completion: number;
  delta: number;
  placed: number;
  needed: number;
}

export function runWhatIf(input: GenerateInput): WhatIfResult[] {
  const base = runCoreSchedule(input, false);
  const cfg = normalizeSettings(input.config);
  const variants: { label: string; cfg: Settings; rooms?: Room[] }[] = [
    {
      label: "+1 lecture per day (both shifts)",
      cfg: {
        ...cfg,
        timingMode: "auto",
        morning: { ...cfg.morning, lectures: cfg.morning.lectures + 1 },
        afternoon: { ...cfg.afternoon, lectures: cfg.afternoon.lectures + 1 },
      },
    },
    {
      label: "+2 lectures per day (both shifts)",
      cfg: {
        ...cfg,
        timingMode: "auto",
        morning: { ...cfg.morning, lectures: cfg.morning.lectures + 2 },
        afternoon: { ...cfg.afternoon, lectures: cfg.afternoon.lectures + 2 },
      },
    },
    { label: "Full-day Saturday", cfg: { ...cfg, saturdayEnd: "" } },
    {
      label: "No recess block",
      cfg: { ...cfg, recessStart: "", recessEnd: "" },
    },
    {
      label: "Ignore room eligibility rules",
      cfg,
      rooms: input.rooms.map((r) => ({
        id: r.id,
        name: r.name,
        type: r.type,
        priority: r.priority,
      })),
    },
    {
      label: "One extra Lecture Room + one extra Lab",
      cfg,
      rooms: [
        ...input.rooms,
        {
          id: "__wi_lr",
          name: "Extra Lecture Room",
          type: "Lecture Room" as const,
        },
        { id: "__wi_lab", name: "Extra Lab", type: "Computer Lab" as const },
      ],
    },
  ];

  return variants.map((v) => {
    const r = runCoreSchedule(
      { ...input, rooms: v.rooms || input.rooms, config: v.cfg },
      false,
    );
    return {
      label: v.label,
      completion: r.health.completion,
      delta: r.health.completion - base.health.completion,
      placed: r.health.totalPlaced,
      needed: r.health.totalNeeded,
    };
  });
}
