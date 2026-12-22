/**
 * SPECIAL DAY ENGINE v4.1 — completely isolated from the weekly scheduler.
 *
 * Architecture:
 * - Global Pass-by-Pass across the whole day (Pass 1 Regular → Pass 2 Class Proxy
 *   → Pass 3 General Proxy → Pass 4 Same-Batch Clubbing) so an earlier-slot proxy
 *   never blocks a later-slot regular lecture.
 * - Scarcity-first (MRV) ordering so divisions/groups with fewer available
 *   teachers get allocated before abundant ones.
 * - Two-phase atomic parallel split across configured groups so half a
 *   division is never left idle and Group 1 never steals Group 2's teacher.
 * - Strict same-batch clubbing (FY with FY, SY with SY, TY with TY ONLY).
 * - Room-availability pre-check in Pass 1 & Pass 2 to prevent infinite loops
 *   when rooms are blocked.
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
import { hasReservedLab, isRoomEligible, orderRooms } from "./roomRules";

export const GENERAL_PROXY_SUBJECT_ID = "__GENERAL_PROXY__";
export const isGeneralProxySubject = (subjectId?: string) =>
  subjectId === GENERAL_PROXY_SUBJECT_ID;

const MAX_FAC_PER_DIV_PROXY = 2;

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
  respectAvailability: boolean;
  maxPerFaculty?: number;
  facultyIds?: string[];
  facultySchedule?: Record<string, FacultyDayConfig>;
  classKeys?: string[];
  blockedRoomIds?: string[];
  skipLabs?: boolean;
  /** Allow same-class faculty to take an extra lecture of THEIR OWN subject in that scope (default false). */
  allowClassProxy?: boolean;
  /** Allow any free faculty in the college to take a General Proxy slot (default false). */
  allowGeneralProxy?: boolean;
  /** If no faculty is free, allow clubbing this division with another division of the SAME year/batch (default false). */
  allowClubbing?: boolean;
  /** Schedule each configured group alongside common whole-division lectures. */
  bifurcateGroups?: boolean;
}

export interface SpecialDaySkip {
  subject: string;
  faculty: string;
  divisionLabel: string;
  reason: string;
}

export interface SpecialDayEntryMeta {
  tag: "Regular" | "Class Proxy" | "General Proxy" | "Clubbed";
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

const push = (m: Map<string, Busy[]>, key: string, slot: Busy) => {
  const list = m.get(key) || [];
  list.push(slot);
  m.set(key, list);
};
const isBusy = (m: Map<string, Busy[]>, key: string, slot: Busy) =>
  (m.get(key) || []).some((b) => overlaps(b, slot));

function regularAvailableAt(f: Faculty, day: Day, slot: Busy) {
  const windows = f.availability || [];
  if (!windows.length) return false;
  const forDay = windows.filter((w) => w.day === day);
  const pool = forDay.length ? forDay : windows;
  return pool.some(
    (w) => toMin(w.start) <= slot.start && toMin(w.end) >= slot.end,
  );
}

export function generateSpecialDay(input: SpecialDayInput): SpecialDayResult {
  const {
    day,
    subjects,
    faculties,
    rooms,
    batches,
    sessions,
    respectAvailability,
    maxPerFaculty = 0,
    facultySchedule,
    skipLabs = false,
    allowClassProxy = false,
    allowGeneralProxy = false,
    allowClubbing = false,
    bifurcateGroups = true,
  } = input;

  const blockedRooms = new Set(input.blockedRoomIds || []);
  const activeRooms = rooms.filter((r) => !blockedRooms.has(r.id));
  const reservedLabExists = hasReservedLab(
    activeRooms,
    input.labReservationRules,
  );

  const legacyFacSet = input.facultyIds?.length
    ? new Set(input.facultyIds)
    : null;
  const classFilter = input.classKeys?.length ? new Set(input.classKeys) : null;

  const facBusy = new Map<string, Busy[]>();
  const roomBusy = new Map<string, Busy[]>();
  const divBusy = new Map<string, Busy[]>();
  const facCount = new Map<string, number>();
  const facDivCount = new Map<string, number>(); // `${facId}::${divKey}`

  const entries: TimetableEntry[] = [];
  const skipped: SpecialDaySkip[] = [];
  const entryMeta: Record<string, SpecialDayEntryMeta> = {};

  interface TargetDiv {
    key: string;
    batchId: string;
    divisionName: string;
    label: string;
    batch: Batch;
    div?: Division;
    session?: SpecialDaySession;
    needs: LectureNeed[];
    subGroups: string[];
    allRegularFacultyIds: Set<string>;
    commonFacultyIds: Set<string>;
    groupFacultyIds: Map<string, Set<string>>;
  }

  const sessionFor = (
    divisionShift?: string,
  ): SpecialDaySession | undefined => {
    const wanted = divisionShift === "Afternoon" ? "Afternoon" : "Morning";
    return (
      sessions.find((s) => s.name === wanted && s.slots.length) ||
      sessions.find((s) => s.slots.length)
    );
  };

  // Deduplicate by (subject + faculty + isLab + subGroup) so parallel groups are preserved
  const allNeeds = buildNeeds(subjects, faculties).filter(
    (n) => !(skipLabs && n.isLab),
  );
  const needsByDiv = new Map<string, LectureNeed[]>();
  for (const n of allNeeds) {
    const key = `${n.subject.batchId}::${needDivisionName(n)}`;
    const grp = needGroup(n);
    const list = needsByDiv.get(key) || [];
    if (
      !list.some(
        (x) =>
          x.subject.id === n.subject.id &&
          x.facultyId === n.facultyId &&
          x.isLab === n.isLab &&
          needGroup(x) === grp,
      )
    ) {
      list.push(n);
    }
    needsByDiv.set(key, list);
  }

  const targets: TargetDiv[] = [];
  for (const b of batches) {
    const divs = b.divisions?.length ? b.divisions : [undefined];
    for (const d of divs) {
      const dn = d?.name || "";
      const key = `${b.id}::${dn}`;
      if (classFilter && !classFilter.has(key)) continue;
      const divNeeds = needsByDiv.get(key) || [];
      divNeeds.sort((x, y) => {
        const xEntire = !needGroup(x) ? 0 : 1;
        const yEntire = !needGroup(y) ? 0 : 1;
        if (xEntire !== yEntire) return xEntire - yEntire;
        return (x.isLab ? 1 : 0) - (y.isLab ? 1 : 0);
      });

      const subGroups = Array.from(
        new Set(divNeeds.map((n) => needGroup(n)).filter(Boolean)),
      );
      const isSplit = subGroups.length >= 2;

      const commonFacultyIds = new Set(
        (isSplit ? divNeeds.filter((n) => !needGroup(n)) : divNeeds).map(
          (n) => n.facultyId,
        ),
      );
      const groupFacultyIds = new Map<string, Set<string>>();
      for (const grp of subGroups) {
        groupFacultyIds.set(
          grp,
          new Set(
            divNeeds
              .filter((n) => needGroup(n) === grp)
              .map((n) => n.facultyId),
          ),
        );
      }

      targets.push({
        key,
        batchId: b.id,
        divisionName: dn,
        label: `${b.name}${dn ? ` • ${dn}` : ""}`,
        batch: b,
        div: d,
        session: sessionFor(d?.shift),
        needs: divNeeds,
        subGroups,
        allRegularFacultyIds: new Set(divNeeds.map((n) => n.facultyId)),
        commonFacultyIds,
        groupFacultyIds,
      });
    }
  }

  const allSlotsUnion: SlotDef[] = [];
  for (const s of sessions) {
    for (const sl of s.slots) {
      if (
        !allSlotsUnion.some((x) => x.start === sl.start && x.end === sl.end)
      ) {
        allSlotsUnion.push(sl);
      }
    }
  }
  allSlotsUnion.sort((a, b) => a.start - b.start || a.end - b.end);

  const isFacultyAllowedAt = (f: Faculty, slot: Busy): boolean => {
    if (facultySchedule && facultySchedule[f.id]) {
      const cfg = facultySchedule[f.id];
      if (cfg.mode === "off") return false;
      if (cfg.mode === "custom") {
        if (!cfg.start || !cfg.end) return false;
        return toMin(cfg.start) <= slot.start && toMin(cfg.end) >= slot.end;
      }
    } else if (legacyFacSet && !legacyFacSet.has(f.id)) {
      return false;
    }
    if (respectAvailability && !regularAvailableAt(f, day, slot)) return false;
    return true;
  };

  const isFacultyFree = (
    f: Faculty,
    slot: Busy,
    excludeFacIds?: Set<string>,
    divKeyForProxyCap?: string,
  ): boolean => {
    if (excludeFacIds?.has(f.id)) return false;
    if (!isFacultyAllowedAt(f, slot)) return false;
    if (isBusy(facBusy, f.id, slot)) return false;
    if (maxPerFaculty > 0 && (facCount.get(f.id) || 0) >= maxPerFaculty)
      return false;
    if (
      divKeyForProxyCap &&
      (facDivCount.get(`${f.id}::${divKeyForProxyCap}`) || 0) >=
        MAX_FAC_PER_DIV_PROXY
    ) {
      return false;
    }
    return true;
  };

  const remainingWindowSlots = (f: Faculty, fromStart: number) =>
    allSlotsUnion.filter(
      (s) => s.start >= fromStart && isFacultyAllowedAt(f, s),
    ).length;

  const sortFacultiesSmart = (list: Faculty[], slot: Busy, divKey?: string) =>
    [...list].sort((a, b) => {
      if (divKey) {
        const da = facDivCount.get(`${a.id}::${divKey}`) || 0;
        const db = facDivCount.get(`${b.id}::${divKey}`) || 0;
        if (da !== db) return da - db;
      }
      const remA = remainingWindowSlots(a, slot.start);
      const remB = remainingWindowSlots(b, slot.start);
      if (remA !== remB) return remA - remB;
      const cntA = facCount.get(a.id) || 0;
      const cntB = facCount.get(b.id) || 0;
      if (cntA !== cntB) return cntA - cntB;
      return a.name.localeCompare(b.name);
    });

  const pickRoom = (
    t: TargetDiv,
    subj: Subject | undefined,
    isLab: boolean,
    slot: Busy,
    group = "",
    excludeRoomIds?: Set<string>,
  ): Room | undefined => {
    const freeCheck = (r: Room) =>
      !excludeRoomIds?.has(r.id) && !isBusy(roomBusy, r.id, slot);
    if (subj) {
      const eligible = orderRooms(
        activeRooms.filter((r) =>
          isRoomEligible(r, {
            subject: { ...subj, subGroup: group || subj.subGroup },
            batch: t.batch,
            division: t.div,
            divisionName: t.div?.name,
            group,
            isLab,
            day,
            slot,
            lab3Exists: reservedLabExists,
            labReservationRules: input.labReservationRules,
            minimumCapacity: t.div?.studentCount,
          }),
        ),
        isLab ? undefined : t.div?.roomId,
      );
      const strict = eligible.find(freeCheck);
      if (strict) return strict;
    }

    if (!isLab) {
      const fallback = orderRooms(
        activeRooms.filter(
          (r) =>
            r.type === "Lecture Room" &&
            (t.div?.studentCount === undefined ||
              (r.capacity !== undefined && r.capacity >= t.div.studentCount)),
        ),
        t.div?.roomId,
      );
      return fallback.find(freeCheck);
    }
    return undefined;
  };

  const subjectCountByScope = new Map<string, Map<string, number>>();
  const scopeKey = (divKey: string, group = "") => `${divKey}::${group}`;
  const getSubjCount = (divKey: string, group: string, subjId: string) =>
    subjectCountByScope.get(scopeKey(divKey, group))?.get(subjId) || 0;
  const incSubjCount = (divKey: string, group: string, subjId: string) => {
    const sk = scopeKey(divKey, group);
    const m = subjectCountByScope.get(sk) || new Map<string, number>();
    m.set(subjId, (m.get(subjId) || 0) + 1);
    subjectCountByScope.set(sk, m);
  };

  const splitSlotsByDiv = new Map<string, number>();
  const commonSlotsByDiv = new Map<string, number>();
  const clubbedCountByRoomSlot = new Map<string, number>();

  const recordPlacement = (
    t: TargetDiv,
    subj: Subject | undefined,
    fac: Faculty,
    room: Room,
    isLab: boolean,
    slot: Busy,
    meta: SpecialDayEntryMeta,
    isClubbed = false,
    subGroup = "",
    markDivBusy = true,
  ) => {
    const id = crypto.randomUUID();
    entries.push({
      id,
      day,
      start: toHM(slot.start),
      end: toHM(slot.end),
      subjectId: subj ? subj.id : GENERAL_PROXY_SUBJECT_ID,
      facultyId: fac.id,
      roomId: room.id,
      batchId: t.batchId,
      divisionName: t.divisionName || undefined,
      subGroup: subGroup || undefined,
      isLab,
      preferredRoomId: t.div?.roomId,
      temporaryRoom: !isLab && !!t.div?.roomId && t.div.roomId !== room.id,
    });
    entryMeta[id] = meta;
    if (!isClubbed) {
      push(facBusy, fac.id, slot);
      push(roomBusy, room.id, slot);
      facCount.set(fac.id, (facCount.get(fac.id) || 0) + 1);
      const fdk = `${fac.id}::${t.key}`;
      facDivCount.set(fdk, (facDivCount.get(fdk) || 0) + 1);
    }
    if (markDivBusy) push(divBusy, t.key, slot);
    if (subj) incSubjCount(t.key, subGroup, subj.id);
  };

  const pickFacultyOwnNeed = (
    t: TargetDiv,
    facId: string,
    group = "",
  ): LectureNeed | undefined => {
    const scopeNeeds = group
      ? t.needs.filter((n) => n.facultyId === facId && needGroup(n) === group)
      : t.subGroups.length >= 2
        ? t.needs.filter((n) => n.facultyId === facId && !needGroup(n))
        : t.needs.filter((n) => n.facultyId === facId);

    if (!scopeNeeds.length) return undefined;
    return [...scopeNeeds].sort((a, b) => {
      const labDiff = (a.isLab ? 1 : 0) - (b.isLab ? 1 : 0);
      if (labDiff !== 0) return labDiff;
      const cDiff =
        getSubjCount(t.key, group, a.subject.id) -
        getSubjCount(t.key, group, b.subject.id);
      if (cDiff !== 0) return cDiff;
      return a.subject.name.localeCompare(b.subject.name);
    })[0];
  };

  interface PlannedGroupPick {
    group: string;
    subj?: Subject;
    fac: Faculty;
    room: Room;
    isLab: boolean;
    meta: SpecialDayEntryMeta;
  }

  /**
   * Two-phase atomic parallel split planner:
   * - Phase A1: Match Regular (unused subject) for ALL sub-groups first.
   * - Phase A2: If `maxTier !== "regular"` & `allowClassProxy`, fill missing group(s)
   *   with that group's faculty's OWN subject (respecting MAX_FAC_PER_DIV_PROXY).
   * - Phase B: Only if `maxTier === "general"` AND at least 1 group already got a real
   *   teacher, fill remaining group with General Proxy (never 2 General Proxies).
   */
  const tryPlanParallelSplit = (
    t: TargetDiv,
    slot: Busy,
    maxTier: "regular" | "class" | "general",
  ): PlannedGroupPick[] | null => {
    if (!bifurcateGroups || t.subGroups.length < 2) return null;
    const matched = new Map<string, PlannedGroupPick>();
    const tempFac = new Set<string>();
    const tempRoom = new Set<string>();

    // Phase A1: Regular (unused subject) for every subGroup first
    for (const grp of t.subGroups) {
      const grpNeeds = t.needs.filter((n) => needGroup(n) === grp);
      const p1Pool = grpNeeds.filter((n) => {
        if (getSubjCount(t.key, grp, n.subject.id) > 0) return false;
        const fac = faculties.find((f) => f.id === n.facultyId);
        return fac ? isFacultyFree(fac, slot, tempFac) : false;
      });

      p1Pool.sort((a, b) => {
        const fa = faculties.find((f) => f.id === a.facultyId)!;
        const fb = faculties.find((f) => f.id === b.facultyId)!;
        const remDiff =
          remainingWindowSlots(fa, slot.start) -
          remainingWindowSlots(fb, slot.start);
        if (remDiff !== 0) return remDiff;
        return (facCount.get(fa.id) || 0) - (facCount.get(fb.id) || 0);
      });

      for (const n of p1Pool) {
        const fac = faculties.find((f) => f.id === n.facultyId)!;
        const room = pickRoom(t, n.subject, n.isLab, slot, grp, tempRoom);
        if (room) {
          matched.set(grp, {
            group: grp,
            subj: n.subject,
            fac,
            room,
            isLab: n.isLab,
            meta: { tag: "Regular" },
          });
          tempFac.add(fac.id);
          tempRoom.add(room.id);
          break;
        }
      }
    }

    // Phase A2: Class Proxy (same-group own subject extra lecture) if tier allows
    if (maxTier !== "regular" && allowClassProxy) {
      for (const grp of t.subGroups) {
        if (matched.has(grp)) continue;
        const grpFacSet = t.groupFacultyIds.get(grp) || new Set<string>();
        const freeGrpFacs = sortFacultiesSmart(
          faculties.filter(
            (f) =>
              grpFacSet.has(f.id) && isFacultyFree(f, slot, tempFac, t.key),
          ),
          slot,
          t.key,
        );
        for (const fac of freeGrpFacs) {
          const own = pickFacultyOwnNeed(t, fac.id, grp);
          if (!own) continue;
          const room = pickRoom(t, own.subject, false, slot, grp, tempRoom);
          if (room) {
            matched.set(grp, {
              group: grp,
              subj: own.subject,
              fac,
              room,
              isLab: false,
              meta: { tag: "Class Proxy", note: `Extra lecture for ${grp}` },
            });
            tempFac.add(fac.id);
            tempRoom.add(room.id);
            break;
          }
        }
      }
    }

    // Phase B: General Proxy — ONLY if at least 1 group got a real teacher (never 2 General Proxies)
    if (
      maxTier === "general" &&
      allowGeneralProxy &&
      matched.size > 0 &&
      matched.size < t.subGroups.length
    ) {
      for (const grp of t.subGroups) {
        if (matched.has(grp)) continue;
        const freeAny = sortFacultiesSmart(
          faculties.filter((f) => isFacultyFree(f, slot, tempFac, t.key)),
          slot,
          t.key,
        );
        for (const fac of freeAny) {
          const room = pickRoom(t, undefined, false, slot, grp, tempRoom);
          if (room) {
            matched.set(grp, {
              group: grp,
              subj: undefined,
              fac,
              room,
              isLab: false,
              meta: { tag: "General Proxy", note: `Covering ${grp}` },
            });
            tempFac.add(fac.id);
            tempRoom.add(room.id);
            break;
          }
        }
      }
    }

    if (matched.size < t.subGroups.length) return null;
    return t.subGroups.map((grp) => matched.get(grp)!);
  };

  const commitSplit = (t: TargetDiv, slot: Busy, picks: PlannedGroupPick[]) => {
    picks.forEach((p, idx) =>
      recordPlacement(
        t,
        p.subj,
        p.fac,
        p.room,
        p.isLab,
        slot,
        p.meta,
        false,
        p.group,
        idx === picks.length - 1,
      ),
    );
    splitSlotsByDiv.set(t.key, (splitSlotsByDiv.get(t.key) || 0) + 1);
  };

  const getRegularCommonCandidates = (
    t: TargetDiv,
    slot: Busy,
  ): LectureNeed[] => {
    const baseNeeds =
      t.subGroups.length >= 2 ? t.needs.filter((n) => !needGroup(n)) : t.needs;
    return baseNeeds
      .filter((n) => {
        if (getSubjCount(t.key, needGroup(n), n.subject.id) > 0) return false;
        const fac = faculties.find((f) => f.id === n.facultyId);
        return fac ? isFacultyFree(fac, slot) : false;
      })
      .sort((a, b) => {
        const fa = faculties.find((f) => f.id === a.facultyId)!;
        const fb = faculties.find((f) => f.id === b.facultyId)!;
        const remDiff =
          remainingWindowSlots(fa, slot.start) -
          remainingWindowSlots(fb, slot.start);
        if (remDiff !== 0) return remDiff;
        return (facCount.get(fa.id) || 0) - (facCount.get(fb.id) || 0);
      });
  };

  for (const t of targets) {
    if (!t.session || !t.session.slots.length) {
      skipped.push({
        subject: "All",
        faculty: "—",
        divisionLabel: t.label,
        reason: "No periods configured for this class's shift.",
      });
    }
  }

  // Build all (target, slot) tasks across the entire day
  interface SlotTask {
    t: TargetDiv;
    slot: Busy;
  }
  const allTasks: SlotTask[] = [];
  for (const t of targets) {
    for (const slot of t.session?.slots || []) {
      allTasks.push({ t, slot });
    }
  }

  const openTasks = () =>
    allTasks.filter(({ t, slot }) => !isBusy(divBusy, t.key, slot));

  // =========================================================================
  // GLOBAL PASS 1: ALL REGULAR LECTURES ACROSS THE WHOLE DAY (Scarcity-First)
  // =========================================================================
  while (true) {
    const candidates: {
      task: SlotTask;
      commonOpts: LectureNeed[];
      splitPlan: PlannedGroupPick[] | null;
      optionCount: number;
    }[] = [];

    for (const task of openTasks()) {
      const { t, slot } = task;
      // Only include regular candidates that ALSO have a free eligible room
      const commonOpts = getRegularCommonCandidates(t, slot).filter(
        (n) => !!pickRoom(t, n.subject, n.isLab, slot, needGroup(n)),
      );
      const splitPlan =
        bifurcateGroups && t.subGroups.length >= 2
          ? tryPlanParallelSplit(t, slot, "regular")
          : null;
      const optionCount = commonOpts.length + (splitPlan ? 1 : 0);
      if (optionCount > 0) {
        candidates.push({ task, commonOpts, splitPlan, optionCount });
      }
    }

    if (!candidates.length) break;

    // Pick the most constrained (target, slot) first so scarce divisions never lose teachers
    candidates.sort((a, b) => {
      if (a.optionCount !== b.optionCount) return a.optionCount - b.optionCount;
      const facDiff =
        a.task.t.allRegularFacultyIds.size - b.task.t.allRegularFacultyIds.size;
      if (facDiff !== 0) return facDiff;
      return a.task.slot.start - b.task.slot.start;
    });

    const best = candidates[0];
    const { t, slot } = best.task;
    const splitCnt = splitSlotsByDiv.get(t.key) || 0;
    const commonCnt = commonSlotsByDiv.get(t.key) || 0;
    const hasCommonNeeds = t.needs.some((n) => !needGroup(n));

    const tryCommon = () => {
      for (const n of best.commonOpts) {
        const fac = faculties.find((f) => f.id === n.facultyId)!;
        const room = pickRoom(t, n.subject, n.isLab, slot, needGroup(n));
        if (room) {
          recordPlacement(
            t,
            n.subject,
            fac,
            room,
            n.isLab,
            slot,
            { tag: "Regular" },
            false,
            needGroup(n),
          );
          commonSlotsByDiv.set(t.key, commonCnt + 1);
          return true;
        }
      }
      return false;
    };

    let placed = false;
    const wantSplitFirst =
      !!best.splitPlan && (!hasCommonNeeds || splitCnt <= commonCnt);
    if (wantSplitFirst && best.splitPlan) {
      commitSplit(t, slot, best.splitPlan);
      placed = true;
    } else if (tryCommon()) {
      placed = true;
    } else if (best.splitPlan) {
      commitSplit(t, slot, best.splitPlan);
      placed = true;
    }

    if (!placed) break;
  }

  // =========================================================================
  // GLOBAL PASS 2: CLASS PROXY (OPT-IN — Own Subject Extra Lecture, Max 2/div)
  // =========================================================================
  if (allowClassProxy) {
    while (true) {
      const candidates: {
        task: SlotTask;
        splitPlan: PlannedGroupPick[] | null;
        commonFacs: Faculty[];
        optionCount: number;
      }[] = [];

      for (const task of openTasks()) {
        const { t, slot } = task;
        const splitPlan =
          bifurcateGroups && t.subGroups.length >= 2
            ? tryPlanParallelSplit(t, slot, "class")
            : null;
        const commonFacs = sortFacultiesSmart(
          faculties.filter((f) => {
            if (
              !t.commonFacultyIds.has(f.id) ||
              !isFacultyFree(f, slot, undefined, t.key)
            )
              return false;
            const own = pickFacultyOwnNeed(t, f.id, "");
            return !!own && !!pickRoom(t, own.subject, false, slot);
          }),
          slot,
          t.key,
        );
        const optionCount = commonFacs.length + (splitPlan ? 1 : 0);
        if (optionCount > 0) {
          candidates.push({ task, splitPlan, commonFacs, optionCount });
        }
      }

      if (!candidates.length) break;

      candidates.sort((a, b) => {
        if (a.optionCount !== b.optionCount)
          return a.optionCount - b.optionCount;
        return a.task.slot.start - b.task.slot.start;
      });

      const best = candidates[0];
      const { t, slot } = best.task;
      let placed = false;

      if (best.splitPlan) {
        commitSplit(t, slot, best.splitPlan);
        placed = true;
      }

      if (!placed) {
        for (const fac of best.commonFacs) {
          const own = pickFacultyOwnNeed(t, fac.id, "");
          if (!own) continue;
          const room = pickRoom(t, own.subject, false, slot);
          if (room) {
            recordPlacement(t, own.subject, fac, room, false, slot, {
              tag: "Class Proxy",
              note: "Own subject extra lecture",
            });
            commonSlotsByDiv.set(t.key, (commonSlotsByDiv.get(t.key) || 0) + 1);
            placed = true;
            break;
          }
        }
      }

      if (!placed) break;
    }
  }

  // =========================================================================
  // GLOBAL PASS 3: GENERAL PROXY (OPT-IN — Any Free Faculty, No Fake Subject)
  // =========================================================================
  if (allowGeneralProxy) {
    for (const { t, slot } of openTasks().sort(
      (a, b) => a.slot.start - b.slot.start,
    )) {
      if (bifurcateGroups && t.subGroups.length >= 2) {
        const picks = tryPlanParallelSplit(t, slot, "general");
        if (picks) {
          commitSplit(t, slot, picks);
          continue;
        }
      }

      const freeAnyFacs = sortFacultiesSmart(
        faculties.filter((f) => isFacultyFree(f, slot, undefined, t.key)),
        slot,
        t.key,
      );
      for (const fac of freeAnyFacs) {
        const room = pickRoom(t, undefined, false, slot);
        if (room) {
          recordPlacement(t, undefined, fac, room, false, slot, {
            tag: "General Proxy",
            note: "Free faculty covering slot",
          });
          commonSlotsByDiv.set(t.key, (commonSlotsByDiv.get(t.key) || 0) + 1);
          break;
        }
      }
    }
  }

  // =========================================================================
  // GLOBAL PASS 4: SAME-BATCH CLUBBING ONLY (FY-FY, SY-SY, TY-TY ONLY!)
  // =========================================================================
  for (const { t, slot } of openTasks().sort(
    (a, b) => a.slot.start - b.slot.start,
  )) {
    let clubbed = false;
    if (allowClubbing) {
      const sameBatchHosts = entries.filter(
        (e) =>
          e.batchId === t.batchId &&
          !e.isLab &&
          !e.subGroup &&
          !isGeneralProxySubject(e.subjectId) &&
          toMin(e.start) === slot.start &&
          toMin(e.end) === slot.end,
      );

      for (const host of sameBatchHosts) {
        const rk = `${host.roomId}:${slot.start}`;
        const already = clubbedCountByRoomSlot.get(rk) || 0;
        if (already >= 1) continue; // Max 2 divisions of same year per clubbed room
        const hostFac = faculties.find((f) => f.id === host.facultyId);
        const hostRoom = rooms.find((r) => r.id === host.roomId);
        const hostSubj = subjects.find((s) => s.id === host.subjectId);
        if (hostFac && hostRoom && hostSubj) {
          const hostLabel = `${t.batch.name}${host.divisionName ? ` • ${host.divisionName}` : ""}`;
          recordPlacement(
            t,
            hostSubj,
            hostFac,
            hostRoom,
            false,
            slot,
            {
              tag: "Clubbed",
              note: `Combined with ${hostLabel} in ${hostRoom.name}`,
            },
            true,
          );
          clubbedCountByRoomSlot.set(rk, already + 1);
          clubbed = true;
          break;
        }
      }
    }

    if (!clubbed) {
      const anyFreeFacForDiv = faculties.some((f) =>
        isFacultyFree(f, slot, undefined, t.key),
      );
      const anyFreeFacOverall = faculties.some((f) => isFacultyFree(f, slot));
      const anyFreeRoom = activeRooms.some(
        (r) => r.type !== "Computer Lab" && !isBusy(roomBusy, r.id, slot),
      );
      let reason = `Slot ${toHM(slot.start)}–${toHM(slot.end)}: `;
      if (!anyFreeFacOverall) {
        reason += allowClubbing
          ? `No free faculty and no same-year (${t.batch.name}) common lecture available to club with.`
          : "No free faculty available in this slot (all are busy, OFF, or outside custom time window).";
      } else if (!anyFreeFacForDiv) {
        reason += `Free faculty already reached max ${MAX_FAC_PER_DIV_PROXY} lectures/day limit for this class.`;
      } else if (!anyFreeRoom) {
        reason += "No free classroom available (check blocked rooms).";
      } else if (!allowClassProxy && !allowGeneralProxy) {
        reason +=
          "No regular subject faculty free (enable Class Proxy or General Proxy if approved).";
      } else if (!allowGeneralProxy) {
        reason +=
          "No same-class faculty free (enable General Proxy to use other free faculty).";
      } else {
        reason += "Could not match subject, faculty, and room.";
      }
      skipped.push({
        subject: "—",
        faculty: "—",
        divisionLabel: t.label,
        reason,
      });
    }
  }

  return {
    entries: entries.sort((a, b) => toMin(a.start) - toMin(b.start)),
    skipped,
    entryMeta,
  };
}

/** Evenly divide a start→end window into `count` periods with an optional break after `breakAfter` lecture. */
export function buildSessionSlots(
  start: string,
  end: string,
  count: number,
  breakAfter = 0,
  breakMins = 0,
): SlotDef[] {
  const s = toMin(start),
    e = toMin(end);
  const n = Math.max(0, Math.floor(count));
  if (!n || e <= s) return [];
  const hasBreak = breakAfter > 0 && breakAfter < n && breakMins > 0;
  const totalBreak = hasBreak ? Math.floor(breakMins) : 0;
  const teaching = e - s - totalBreak;
  if (teaching <= 0) return [];
  const dur = Math.floor(teaching / n);
  if (dur <= 0) return [];

  const out: SlotDef[] = [];
  let cur = s;
  for (let i = 0; i < n; i++) {
    out.push({ start: cur, end: cur + dur });
    cur += dur;
    if (hasBreak && i + 1 === breakAfter) {
      cur += totalBreak;
    }
  }
  return out;
}
