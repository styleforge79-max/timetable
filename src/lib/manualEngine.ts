/**
 * Manual & Proxy timetable engine.
 *
 * This module never calls the automatic scheduler — it only REUSES the
 * existing eligibility primitives (`roomRules.ts`) and the existing time
 * helpers so that manual editing and proxy generation obey exactly the same
 * hard rules (lab eligibility, Lab-3 restrictions, required/preferred rooms,
 * class & subject criteria, extra-room windows) as `generateTimetable`.
 */
import {
  groupsOverlap,
  sameScope,
  scopeLabel,
  affectedGroups,
  isEntireDivision,
} from "./groupScope";
import type {
  Batch,
  Day,
  Faculty,
  LabReservationRule,
  Room,
  Subject,
  TimetableEntry,
} from "./types";
import { toMin } from "./timeUtils";
import { hasReservedLab, isRoomEligible, orderRooms } from "./roomRules";
import type { SlotDef } from "./scheduler";

export const UNSUPERVISED_FACULTY_ID = "__UNSUPERVISED__";
export const isUnsupervised = (facultyId?: string) =>
  facultyId === UNSUPERVISED_FACULTY_ID;

export type ProxyStrategy = "least-load" | "same-class";

export interface ProxyOptions {
  strategy?: ProxyStrategy;
  excludeVisiting?: boolean;
}

export interface EngineData {
  subjects: Subject[];
  faculties: Faculty[];
  rooms: Room[];
  batches: Batch[];
  labReservationRules?: LabReservationRule[];
}

export interface SlotRef {
  day: Day;
  start: number;
  end: number;
}

export interface Draft {
  subjectId: string;
  facultyId: string;
  batchId: string;
  divisionName: string;
  subGroup: string;
  roomId: string;
  isLab: boolean;
}

export type CheckState =
  "ok" | "warn" | "busy" | "unavailable" | "ineligible" | "unknown";

export interface CheckResult {
  label: string;
  state: CheckState;
  message: string;
}

export const dot = (s: CheckState) =>
  s === "ok" ? "🟢" : s === "warn" ? "🟡" : s === "unknown" ? "⚪" : "🔴";

const overlaps = (e: TimetableEntry, slot: SlotRef) =>
  e.day === slot.day && toMin(e.start) < slot.end && toMin(e.end) > slot.start;

const sameStream = (
  e: TimetableEntry,
  d: { batchId: string; divisionName?: string },
) =>
  e.batchId === d.batchId && (e.divisionName || "") === (d.divisionName || "");

/**
 * Group semantics live in ONE place: src/lib/groupScope.ts.
 * "Entire Division" is a scope covering every group of the parent division.
 */
export const groupClash = groupsOverlap;
/** Exactly the same teaching scope (batch + division + group). */
export const sameExactGroup = sameScope;

/** Checks that block automation. `warn` items are soft and may be force-saved. */
export const blockingChecks = (checks: CheckResult[]) =>
  checks.filter((c) => c.state !== "ok" && c.state !== "warn");
export const warningChecks = (checks: CheckResult[]) =>
  checks.filter((c) => c.state === "warn");
export const problemChecks = (checks: CheckResult[]) =>
  checks.filter((c) => c.state !== "ok");

export function findDivision(
  batches: Batch[],
  batchId: string,
  divisionName?: string,
) {
  const b = batches.find((x) => x.id === batchId);
  if (!b) return undefined;
  return divisionName
    ? b.divisions?.find((d) => d.name === divisionName)
    : b.divisions?.[0];
}

export function facultyAvailable(fac: Faculty, slot: SlotRef) {
  const windows = fac.availability || [];
  const forDay = windows.filter((w) => w.day === slot.day);
  const pool = forDay.length ? forDay : [];
  return pool.some(
    (w) => toMin(w.start) <= slot.start && toMin(w.end) >= slot.end,
  );
}

function facultyMaxPerDay(fac: Faculty): number | undefined {
  const f = fac as Faculty & { maxPerDay?: number; maxLecturesPerDay?: number };
  const val = f.maxPerDay ?? f.maxLecturesPerDay;
  return typeof val === "number" && val > 0 ? val : undefined;
}

/** Rooms that pass EVERY existing eligibility rule for this draft + slot. */
export function eligibleRooms(
  data: EngineData,
  draft: Draft,
  slot: SlotRef,
): Room[] {
  const subject = data.subjects.find((s) => s.id === draft.subjectId);
  if (!subject) return [];
  const batch = data.batches.find((b) => b.id === draft.batchId);
  const division = findDivision(
    data.batches,
    draft.batchId,
    draft.divisionName,
  );
  const list = data.rooms.filter((r) =>
    isRoomEligible(r, {
      subject: { ...subject, subGroup: draft.subGroup || subject.subGroup },
      batch,
      division,
      divisionName: draft.divisionName,
      group: draft.subGroup || subject.subGroup,
      isLab: draft.isLab,
      day: slot.day,
      slot: { start: slot.start, end: slot.end },
      lab3Exists: hasReservedLab(data.rooms, data.labReservationRules),
      labReservationRules: data.labReservationRules,
      minimumCapacity: division?.studentCount,
    }),
  );
  return orderRooms(list, draft.isLab ? undefined : division?.roomId);
}

/** Eligible computer labs that are completely unoccupied in this entry's slot. */
export function freeEligibleLabs(
  data: EngineData,
  entries: TimetableEntry[],
  entry: TimetableEntry,
): Room[] {
  const slot: SlotRef = {
    day: entry.day,
    start: toMin(entry.start),
    end: toMin(entry.end),
  };
  const others = entries.filter((e) => e.id !== entry.id);
  const labDraft: Draft = { ...draftOf(entry), isLab: true };
  return eligibleRooms(data, labDraft, slot).filter(
    (r) => !others.some((e) => e.roomId === r.id && overlaps(e, slot)),
  );
}

/** Live availability panel used by manual add / move / proxy edit. */
export function validateDraft(
  data: EngineData,
  entries: TimetableEntry[],
  draft: Draft,
  slot: SlotRef,
  ignoreEntryId?: string,
): CheckResult[] {
  const others = entries.filter((e) => e.id !== ignoreEntryId);
  const out: CheckResult[] = [];

  // Faculty (including Unsupervised Lab mode)
  if (isUnsupervised(draft.facultyId)) {
    out.push(
      draft.isLab
        ? {
            label: "Faculty",
            state: "ok",
            message: "Unsupervised Lab (no faculty required)",
          }
        : {
            label: "Faculty",
            state: "ineligible",
            message: "Unsupervised mode requires a free Lab room",
          },
    );
  } else {
    const fac = data.faculties.find((f) => f.id === draft.facultyId);
    if (!fac)
      out.push({
        label: "Faculty",
        state: "unknown",
        message: "Select a faculty",
      });
    else if (!facultyAvailable(fac, slot))
      out.push({
        label: "Faculty",
        state: "unavailable",
        message: `${fac.name} has no availability window covering this period`,
      });
    else {
      const clash = others.find(
        (e) => e.facultyId === fac.id && overlaps(e, slot),
      );
      out.push(
        clash
          ? {
              label: "Faculty",
              state: "busy",
              message: `${fac.name} is already teaching in this slot`,
            }
          : {
              label: "Faculty",
              state: "ok",
              message: `${fac.name} is available`,
            },
      );
    }
  }

  // Teaching group: batchId + divisionName + scope (group or Entire Division).
  const draftBatch = data.batches.find((b) => b.id === draft.batchId);
  const draftScope = scopeLabel(
    draftBatch,
    draft.divisionName || undefined,
    draft.subGroup,
  );
  const streamOverlaps = others.filter(
    (e) => sameStream(e, draft) && overlaps(e, slot),
  );
  const exact = streamOverlaps.find((e) =>
    sameExactGroup(e.subGroup, draft.subGroup),
  );
  const partial = streamOverlaps.find(
    (e) =>
      !sameExactGroup(e.subGroup, draft.subGroup) &&
      groupClash(e.subGroup, draft.subGroup),
  );
  if (exact) {
    out.push({
      label: "Teaching group",
      state: "busy",
      message: `This exact teaching group (${[draft.batchId && "class", draft.divisionName, draftScope].filter(Boolean).join(" / ")}) already has a lecture in this slot`,
    });
  } else if (partial) {
    const entireSide = isEntireDivision(partial.subGroup)
      ? scopeLabel(
          draftBatch,
          partial.divisionName || undefined,
          partial.subGroup,
        )
      : draftScope;
    out.push({
      label: "Teaching group",
      state: "busy",
      message: `${entireSide} already occupies every group of this division in this slot — an Entire Division lecture blocks all its groups (${affectedGroups(draftBatch, draft.divisionName || undefined, "").join(", ") || "whole class"})`,
    });
  } else {
    out.push({
      label: "Teaching group",
      state: "ok",
      message: `Teaching group is free (${draftScope})`,
    });
  }

  // Room / Lab
  const room = data.rooms.find((r) => r.id === draft.roomId);
  const label = draft.isLab ? "Lab" : "Room";
  if (!room) out.push({ label, state: "unknown", message: "Select a room" });
  else {
    const eligible = eligibleRooms(data, draft, slot).some(
      (r) => r.id === room.id,
    );
    if (!eligible)
      out.push({
        label,
        state: "ineligible",
        message: `${room.name} is not eligible for this class/subject at this time`,
      });
    else {
      const occupied = others.find(
        (e) => e.roomId === room.id && overlaps(e, slot),
      );
      out.push(
        occupied
          ? { label, state: "busy", message: `${room.name} is occupied` }
          : {
              label,
              state: "ok",
              message: `${room.name} is eligible and free`,
            },
      );
    }
  }

  return out;
}

export const isValid = (checks: CheckResult[]) =>
  checks.length > 0 && checks.every((c) => c.state === "ok");

/**
 * Single shared placement validator used by manual add, manual edit and
 * drag/drop. Returns the same CheckResult list as `validateDraft`.
 */
export function validateTimetableEntryPlacement(
  data: EngineData,
  entries: TimetableEntry[],
  entry: TimetableEntry,
  slot: SlotRef,
): CheckResult[] {
  return validateDraft(data, entries, draftOf(entry), slot, entry.id);
}

// ---------------------------------------------------------------------------
// Safe chain relocation
// ---------------------------------------------------------------------------

export const draftOf = (e: TimetableEntry): Draft => ({
  subjectId: e.subjectId,
  facultyId: e.facultyId,
  batchId: e.batchId,
  divisionName: e.divisionName || "",
  subGroup: e.subGroup || "",
  roomId: e.roomId,
  isLab: e.isLab,
});

function blockersFor(
  entries: TimetableEntry[],
  entry: TimetableEntry,
  slot: SlotRef,
): TimetableEntry[] {
  const d = draftOf(entry);
  return entries.filter(
    (e) =>
      e.id !== entry.id &&
      overlaps(e, slot) &&
      ((!isUnsupervised(entry.facultyId) && e.facultyId === entry.facultyId) ||
        e.roomId === entry.roomId ||
        (sameStream(e, d) && groupClash(e.subGroup, d.subGroup))),
  );
}

function placeable(
  data: EngineData,
  entries: TimetableEntry[],
  entry: TimetableEntry,
  slot: SlotRef,
) {
  return isValid(validateDraft(data, entries, draftOf(entry), slot, entry.id));
}

const moveEntry = (
  entry: TimetableEntry,
  slot: SlotRef,
  hm: (m: number) => string,
): TimetableEntry => ({
  ...entry,
  day: slot.day,
  start: hm(slot.start),
  end: hm(slot.end),
});

export interface ChainResult {
  ok: boolean;
  entries: TimetableEntry[];
  steps: string[];
  reason?: string;
}

export function moveWithChain(
  data: EngineData,
  entries: TimetableEntry[],
  entryId: string,
  target: SlotRef,
  slots: SlotDef[],
  days: Day[],
  hm: (m: number) => string,
  depth = 3,
): ChainResult {
  const original = entries;
  const entry = entries.find((e) => e.id === entryId);
  if (!entry)
    return {
      ok: false,
      entries: original,
      steps: [],
      reason: "Lecture no longer exists",
    };

  const steps: string[] = [];
  const subjName = (id: string) =>
    data.subjects.find((s) => s.id === id)?.name || "Lecture";

  const run = (
    list: TimetableEntry[],
    id: string,
    slot: SlotRef,
    left: number,
  ): TimetableEntry[] | null => {
    const cur = list.find((e) => e.id === id);
    if (!cur) return null;
    const blockers = blockersFor(list, cur, slot);
    if (blockers.length && left <= 0) return null;

    let working = list;
    for (const b of blockers) {
      const options: SlotRef[] = [];
      for (const d of days)
        for (const s of slots) {
          if (d === slot.day && s.start === slot.start) continue;
          options.push({ day: d, start: s.start, end: s.end });
        }
      const spot = options.find((o) =>
        placeable(
          data,
          working.filter((e) => e.id !== cur.id),
          b,
          o,
        ),
      );
      if (!spot) return null;
      working = working.map((e) =>
        e.id === b.id ? moveEntry(e, spot, hm) : e,
      );
      steps.push(
        `${subjName(b.subjectId)} moved to ${spot.day} ${hm(spot.start)}`,
      );
    }

    const withoutSelf = working.filter((e) => e.id !== cur.id);
    if (!isValid(validateDraft(data, withoutSelf, draftOf(cur), slot, cur.id)))
      return null;
    return working.map((e) => (e.id === cur.id ? moveEntry(e, slot, hm) : e));
  };

  const next = run(entries, entryId, target, depth);
  if (!next) {
    return {
      ok: false,
      entries: original,
      steps: [],
      reason:
        "No safe relocation chain exists for this slot — the move was rolled back and nothing changed.",
    };
  }
  steps.unshift(
    `${subjName(entry.subjectId)} moved to ${target.day} ${hm(target.start)}`,
  );
  return { ok: true, entries: next, steps };
}

/** Straight swap of two lectures' day/time (must not produce hard blocks). */
export function swapEntries(
  data: EngineData,
  entries: TimetableEntry[],
  aId: string,
  bId: string,
  hm: (m: number) => string,
): ChainResult {
  const a = entries.find((e) => e.id === aId);
  const b = entries.find((e) => e.id === bId);
  if (!a || !b)
    return { ok: false, entries, steps: [], reason: "Lecture not found" };
  const slotA: SlotRef = {
    day: a.day,
    start: toMin(a.start),
    end: toMin(a.end),
  };
  const slotB: SlotRef = {
    day: b.day,
    start: toMin(b.start),
    end: toMin(b.end),
  };
  const swapped = entries.map((e) =>
    e.id === aId
      ? moveEntry(e, slotB, hm)
      : e.id === bId
        ? moveEntry(e, slotA, hm)
        : e,
  );

  const checksA = validateDraft(
    data,
    swapped.filter((e) => e.id !== aId),
    draftOf(a),
    slotB,
    aId,
  );
  const checksB = validateDraft(
    data,
    swapped.filter((e) => e.id !== bId),
    draftOf(b),
    slotA,
    bId,
  );

  const okA = blockingChecks(checksA).length === 0;
  const okB = blockingChecks(checksB).length === 0;

  if (!okA || !okB) {
    return {
      ok: false,
      entries,
      steps: [],
      reason: "The swap breaks a hard rule — rolled back, nothing changed.",
    };
  }
  return { ok: true, entries: swapped, steps: ["Lectures swapped"] };
}

// ---------------------------------------------------------------------------
// Proxy / substitute generation (Least-Load Balanced OR Same-Class Priority)
// ---------------------------------------------------------------------------

export interface SubstituteOption {
  facultyId: string;
  name: string;
  state: CheckState;
  message: string;
  priority?: 1 | 2 | 3 | 4;
  dayLoad?: number;
  weekLoad?: number;
  isAdjacent?: boolean;
  isUnsupervised?: boolean;
  labRoomId?: string;
}

export function substituteOptions(
  data: EngineData,
  entries: TimetableEntry[],
  entry: TimetableEntry,
  absentIds: string[],
  originalEntries?: TimetableEntry[],
  opts?: ProxyOptions,
): SubstituteOption[] {
  const strategy: ProxyStrategy = opts?.strategy || "same-class";
  const excludeVisiting = opts?.excludeVisiting ?? false;
  const slot: SlotRef = {
    day: entry.day,
    start: toMin(entry.start),
    end: toMin(entry.end),
  };
  const base = originalEntries || entries;

  // Faculties who regularly teach this exact batch + division in the original timetable
  const classFacultyIds = new Set(
    base
      .filter((e) => sameStream(e, entry) && !isUnsupervised(e.facultyId))
      .map((e) => e.facultyId),
  );

  const options: SubstituteOption[] = data.faculties
    .filter((f) => f.id !== entry.facultyId)
    .map<SubstituteOption>((f) => {
      if (absentIds.includes(f.id)) {
        return {
          facultyId: f.id,
          name: f.name,
          state: "unavailable",
          message: "Marked absent for this proxy",
        };
      }
      if (excludeVisiting && f.shift === "Visiting") {
        return {
          facultyId: f.id,
          name: f.name,
          state: "unavailable",
          message: "Visiting faculty (excluded from auto-proxy)",
        };
      }
      if (!facultyAvailable(f, slot)) {
        return {
          facultyId: f.id,
          name: f.name,
          state: "unavailable",
          message: "Outside shift / availability window",
        };
      }
      const busy = entries.some(
        (e) => e.id !== entry.id && e.facultyId === f.id && overlaps(e, slot),
      );
      if (busy) {
        return {
          facultyId: f.id,
          name: f.name,
          state: "busy",
          message: "Already teaching another class",
        };
      }

      const facDayEntries = entries.filter(
        (e) => e.id !== entry.id && e.facultyId === f.id && e.day === entry.day,
      );
      const dayLoad = facDayEntries.length;
      const weekLoad = entries.filter(
        (e) => e.id !== entry.id && e.facultyId === f.id,
      ).length;
      const isAdjacent = facDayEntries.some(
        (e) => toMin(e.end) === slot.start || toMin(e.start) === slot.end,
      );

      const maxDay = facultyMaxPerDay(f);
      if (maxDay !== undefined && dayLoad >= maxDay) {
        return {
          facultyId: f.id,
          name: f.name,
          state: "busy",
          message: `Daily limit reached (${dayLoad}/${maxDay})`,
          dayLoad,
          weekLoad,
        };
      }

      const checks = validateDraft(
        data,
        entries,
        { ...draftOf(entry), facultyId: f.id },
        slot,
        entry.id,
      );
      const bad = checks.find((c) => c.state !== "ok" && c.state !== "warn");
      if (bad) {
        return {
          facultyId: f.id,
          name: f.name,
          state: bad.state,
          message: bad.message,
          dayLoad,
          weekLoad,
        };
      }

      const teachesClass = classFacultyIds.has(f.id);
      const alreadyInClassToday = facDayEntries.some((e) =>
        sameStream(e, entry),
      );
      const priority: 1 | 2 | 3 = teachesClass
        ? alreadyInClassToday
          ? 2
          : 1
        : 3;

      if (strategy === "least-load") {
        const tag = teachesClass ? "Same-class" : "General";
        const adjNote = isAdjacent ? " · Back-to-back" : "";
        return {
          facultyId: f.id,
          name: f.name,
          state: "ok",
          priority,
          dayLoad,
          weekLoad,
          isAdjacent,
          message: `${dayLoad} lec today · ${tag}${adjNote}`,
        };
      }

      // Same-class priority ladder (P1 → P2 → P3)
      if (priority === 1) {
        return {
          facultyId: f.id,
          name: f.name,
          state: "ok",
          priority: 1,
          dayLoad,
          weekLoad,
          isAdjacent,
          message: `P1 · Same-class faculty (${dayLoad} lec today)`,
        };
      }
      if (priority === 2) {
        return {
          facultyId: f.id,
          name: f.name,
          state: "ok",
          priority: 2,
          dayLoad,
          weekLoad,
          isAdjacent,
          message: `P2 · Same-class 2nd lecture today (${dayLoad} lec today)`,
        };
      }
      return {
        facultyId: f.id,
        name: f.name,
        state: "ok",
        priority: 3,
        dayLoad,
        weekLoad,
        isAdjacent,
        message: `P3 · General proxy (${dayLoad} lec today)`,
      };
    });

  // Priority 4: Unsupervised Lab (always last fallback when no real faculty is free)
  const freeLabs = freeEligibleLabs(data, entries, entry);
  if (freeLabs.length > 0) {
    options.push({
      facultyId: UNSUPERVISED_FACULTY_ID,
      name: "Unsupervised Lab (No Faculty)",
      state: "ok",
      priority: 4,
      dayLoad: 0,
      weekLoad: 0,
      isUnsupervised: true,
      labRoomId: freeLabs[0].id,
      message: `P4 · Unsupervised Lab in ${freeLabs[0].name} (no faculty needed)`,
    });
  }

  return options.sort((a, b) => {
    const okDiff = (a.state === "ok" ? 0 : 1) - (b.state === "ok" ? 0 : 1);
    if (okDiff !== 0) return okDiff;

    // Always prefer an actual free faculty over Unsupervised Lab
    const unsupDiff = (a.isUnsupervised ? 1 : 0) - (b.isUnsupervised ? 1 : 0);
    if (unsupDiff !== 0) return unsupDiff;

    if (strategy === "least-load") {
      // 1. Fewest lectures on this day (dynamically includes already-assigned proxies)
      const dayDiff = (a.dayLoad ?? 0) - (b.dayLoad ?? 0);
      if (dayDiff !== 0) return dayDiff;
      // 2. Avoid back-to-back continuous fatigue
      const adjDiff = (a.isAdjacent ? 1 : 0) - (b.isAdjacent ? 1 : 0);
      if (adjDiff !== 0) return adjDiff;
      // 3. Tie-breaker: prefer same-class faculty
      const pDiff = (a.priority ?? 99) - (b.priority ?? 99);
      if (pDiff !== 0) return pDiff;
      // 4. Lower weekly load
      const weekDiff = (a.weekLoad ?? 0) - (b.weekLoad ?? 0);
      if (weekDiff !== 0) return weekDiff;
      return a.name.localeCompare(b.name);
    }

    const pDiff = (a.priority ?? 99) - (b.priority ?? 99);
    if (pDiff !== 0) return pDiff;
    const dayDiff = (a.dayLoad ?? 0) - (b.dayLoad ?? 0);
    if (dayDiff !== 0) return dayDiff;
    const adjDiff = (a.isAdjacent ? 1 : 0) - (b.isAdjacent ? 1 : 0);
    if (adjDiff !== 0) return adjDiff;
    const weekDiff = (a.weekLoad ?? 0) - (b.weekLoad ?? 0);
    if (weekDiff !== 0) return weekDiff;
    return a.name.localeCompare(b.name);
  });
}

export interface ProxyChange {
  entryId: string;
  status: "Unchanged" | "Substituted" | "Merged" | "Unresolved";
  originalFacultyId: string;
  substituteFacultyId?: string;
  mergedWithEntryId?: string;
  note?: string;
  reasons?: string[];
  suggestions?: string[];
}

export interface ProxyOutcome {
  entries: TimetableEntry[];
  changes: ProxyChange[];
}

/**
 * Builds a proxy timetable. The source list is never mutated — a brand new
 * entry array is returned. Only lectures of absent faculty are touched.
 */
export function generateProxy(
  data: EngineData,
  source: TimetableEntry[],
  absentIds: string[],
  scopeDay?: Day | "",
  opts?: ProxyOptions,
): ProxyOutcome {
  const strategy: ProxyStrategy = opts?.strategy || "same-class";
  const excludeVisiting = opts?.excludeVisiting ?? false;

  let working: TimetableEntry[] = source.map((e) => ({ ...e }));
  const handled = new Map<string, ProxyChange>();

  // -------------------------------------------------------------------------
  // PRE-PASS: Auto-merge bifurcated split groups when ALL parallel teachers
  // are absent in the same slot & a common-subject faculty is free.
  // -------------------------------------------------------------------------
  const splitClusters = new Map<string, TimetableEntry[]>();
  for (const e of working) {
    if (!e.subGroup || isEntireDivision(e.subGroup)) continue;
    if (scopeDay && e.day !== scopeDay) continue;
    const key = `${e.day}|${toMin(e.start)}|${toMin(e.end)}|${e.batchId}|${e.divisionName || ""}`;
    const list = splitClusters.get(key) || [];
    list.push(e);
    splitClusters.set(key, list);
  }

  for (const groupEntries of splitClusters.values()) {
    if (groupEntries.length < 2) continue;
    if (!groupEntries.every((e) => absentIds.includes(e.facultyId))) continue;

    const primary = groupEntries[0];
    const slot: SlotRef = {
      day: primary.day,
      start: toMin(primary.start),
      end: toMin(primary.end),
    };
    const secondaryIds = new Set(groupEntries.slice(1).map((e) => e.id));

    const commonPairs = new Map<
      string,
      { facultyId: string; subjectId: string }
    >();
    for (const orig of source) {
      if (
        sameStream(orig, primary) &&
        isEntireDivision(orig.subGroup) &&
        !orig.isLab &&
        !isUnsupervised(orig.facultyId)
      ) {
        commonPairs.set(`${orig.facultyId}|${orig.subjectId}`, {
          facultyId: orig.facultyId,
          subjectId: orig.subjectId,
        });
      }
    }

    if (!commonPairs.size) continue;

    const candidates = [...commonPairs.values()]
      .map((pair) => {
        const fac = data.faculties.find((f) => f.id === pair.facultyId);
        if (!fac || absentIds.includes(fac.id)) return null;
        if (excludeVisiting && fac.shift === "Visiting") return null;
        if (!facultyAvailable(fac, slot)) return null;
        const busy = working.some(
          (e) =>
            !secondaryIds.has(e.id) &&
            e.facultyId === fac.id &&
            overlaps(e, slot),
        );
        if (busy) return null;

        const dayLoad = working.filter(
          (e) =>
            !secondaryIds.has(e.id) &&
            e.facultyId === fac.id &&
            e.day === primary.day,
        ).length;
        const maxDay = facultyMaxPerDay(fac);
        if (maxDay !== undefined && dayLoad >= maxDay) return null;

        const subjAlreadyToday = source.some(
          (e) =>
            sameStream(e, primary) &&
            e.day === primary.day &&
            e.subjectId === pair.subjectId,
        );
        const facAlreadyInClassToday = working.some(
          (e) =>
            !secondaryIds.has(e.id) &&
            sameStream(e, primary) &&
            e.day === primary.day &&
            e.facultyId === fac.id,
        );
        const weekLoad = working.filter(
          (e) => !secondaryIds.has(e.id) && e.facultyId === fac.id,
        ).length;

        return {
          fac,
          subjectId: pair.subjectId,
          subjAlreadyToday,
          facAlreadyInClassToday,
          dayLoad,
          weekLoad,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => {
        if (strategy === "least-load" && a.dayLoad !== b.dayLoad) {
          return a.dayLoad - b.dayLoad;
        }
        const sDiff =
          (a.subjAlreadyToday ? 1 : 0) - (b.subjAlreadyToday ? 1 : 0);
        if (sDiff !== 0) return sDiff;
        const cDiff =
          (a.facAlreadyInClassToday ? 1 : 0) -
          (b.facAlreadyInClassToday ? 1 : 0);
        if (cDiff !== 0) return cDiff;
        if (a.dayLoad !== b.dayLoad) return a.dayLoad - b.dayLoad;
        if (a.weekLoad !== b.weekLoad) return a.weekLoad - b.weekLoad;
        return a.fac.name.localeCompare(b.fac.name);
      });

    let merged = false;
    for (const cand of candidates) {
      const baseDraft: Draft = {
        subjectId: cand.subjectId,
        facultyId: cand.fac.id,
        batchId: primary.batchId,
        divisionName: primary.divisionName || "",
        subGroup: "",
        roomId: "",
        isLab: false,
      };
      const othersWithoutCluster = working.filter(
        (e) => !groupEntries.some((g) => g.id === e.id),
      );
      const room = eligibleRooms(data, baseDraft, slot).find((r) =>
        isValid(
          validateDraft(
            data,
            othersWithoutCluster,
            { ...baseDraft, roomId: r.id },
            slot,
          ),
        ),
      );
      if (!room) continue;

      const mergedGroupsLabel = groupEntries
        .map((g) => g.subGroup)
        .filter(Boolean)
        .join(" + ");
      const origPrimaryFacId = primary.facultyId;

      primary.subjectId = cand.subjectId;
      primary.facultyId = cand.fac.id;
      primary.subGroup = "";
      primary.isLab = false;
      primary.roomId = room.id;

      working = working.filter((e) => !secondaryIds.has(e.id));

      handled.set(primary.id, {
        entryId: primary.id,
        status: "Substituted",
        originalFacultyId: origPrimaryFacId,
        substituteFacultyId: cand.fac.id,
        note: `Merged (${mergedGroupsLabel})`,
      });

      for (const sec of groupEntries.slice(1)) {
        handled.set(sec.id, {
          entryId: sec.id,
          status: "Merged",
          originalFacultyId: sec.facultyId,
          substituteFacultyId: cand.fac.id,
          mergedWithEntryId: primary.id,
          note: `Combined (${mergedGroupsLabel})`,
        });
      }

      merged = true;
      break;
    }

    if (merged) continue;
  }

  // -------------------------------------------------------------------------
  // STANDARD PASS: Handle all remaining entries with selected strategy
  // -------------------------------------------------------------------------
  const changes: ProxyChange[] = [];

  for (const orig of source) {
    const pre = handled.get(orig.id);
    if (pre) {
      changes.push(pre);
      continue;
    }

    const entry = working.find((e) => e.id === orig.id);
    if (!entry) continue;

    const origFacultyId = entry.facultyId;
    const affected =
      absentIds.includes(origFacultyId) &&
      (!scopeDay || entry.day === scopeDay);
    if (!affected) {
      changes.push({
        entryId: entry.id,
        status: "Unchanged",
        originalFacultyId: origFacultyId,
      });
      continue;
    }

    const optsList = substituteOptions(
      data,
      working,
      entry,
      absentIds,
      source,
      { strategy, excludeVisiting },
    );
    const pick = optsList.find((o) => o.state === "ok");

    if (pick) {
      entry.facultyId = pick.facultyId;
      if (pick.isUnsupervised && pick.labRoomId) {
        entry.roomId = pick.labRoomId;
        entry.isLab = true;
      }
      changes.push({
        entryId: entry.id,
        status: "Substituted",
        originalFacultyId: origFacultyId,
        substituteFacultyId: pick.facultyId,
      });
    } else {
      const reasons = [...new Set(optsList.map((o) => o.message))].slice(0, 6);
      reasons.push(
        "No eligible computer lab is free in this slot for Unsupervised Lab",
      );
      changes.push({
        entryId: entry.id,
        status: "Unresolved",
        originalFacultyId: origFacultyId,
        reasons,
        suggestions: [
          "Widen another faculty's availability window for this period",
          "Move this lecture to a period where a faculty or eligible lab is free",
          "Swap with another lecture on the same day",
          "Leave the lecture unresolved (it is kept, not deleted)",
        ],
      });
    }
  }

  return { entries: working, changes };
}
