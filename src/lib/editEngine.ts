/**
 * EDIT ENGINE — the single conflict-resolution engine used by every timetable
 * view (main, day-wise, faculty-wise, room-wise, division-wise) when the
 * administrator edits a timetable.
 *
 * It never mutates the array it is given: every operation runs on a snapshot
 * and either COMMITS (returns a brand-new entry list) or ROLLS BACK (returns
 * the original list untouched).
 *
 * Hard rules are reused from the existing primitives so manual editing obeys
 * exactly the same physics as `generateTimetable`:
 *   - room / lab eligibility ....... roomRules.ts (via manualEngine)
 *   - faculty & division clashes ... manualEngine.validateDraft
 *   - working day / recess / Saturday cut-off / faculty daily cap ... here
 */
import type {
  Batch,
  Day,
  Faculty,
  Room,
  Settings,
  Subject,
  TimetableEntry,
} from "./types";
import { DAYS } from "./types";
import { toMin } from "./timeUtils";
import { toHM, slotsForShift, type SlotDef } from "./scheduler";
import {
  eligibleRooms,
  validateDraft,
  isValid,
  facultyAvailable,
  groupClash,
  type Draft,
  type SlotRef,
  type EngineData,
  type CheckResult,
} from "./manualEngine";

export type { CheckResult, Draft, SlotRef, EngineData };

export interface EditContext {
  data: EngineData;
  cfg: Settings;
  /** Every physically usable slot of the week (both shifts). */
  slots: SlotDef[];
  days: Day[];
}

export const DEFAULT_FACULTY_DAILY_MAX = 6;

export const draftOf = (e: TimetableEntry): Draft => ({
  subjectId: e.subjectId,
  facultyId: e.facultyId,
  batchId: e.batchId,
  divisionName: e.divisionName || "",
  subGroup: e.subGroup || "",
  roomId: e.roomId,
  isLab: e.isLab,
});

const slotOf = (e: TimetableEntry): SlotRef => ({
  day: e.day,
  start: toMin(e.start),
  end: toMin(e.end),
});

const withSlot = (
  e: TimetableEntry,
  slot: SlotRef,
  roomId?: string,
): TimetableEntry => ({
  ...e,
  day: slot.day,
  start: toHM(slot.start),
  end: toHM(slot.end),
  roomId: roomId || e.roomId,
});

// ---------------------------------------------------------------------------
// Priorities & protection
// ---------------------------------------------------------------------------

/** Visiting faculty lectures are PROTECTED placements — never auto-displaced. */
export function isProtectedEntry(data: EngineData, e: TimetableEntry): boolean {
  return data.faculties.find((f) => f.id === e.facultyId)?.shift === "Visiting";
}

/** Scheduling priority: lower number = scheduled/kept first. */
export function entryPriority(
  data: EngineData,
  e: { facultyId: string; isLab: boolean },
): number {
  const fac = data.faculties.find((f) => f.id === e.facultyId);
  if (fac?.shift === "Visiting") return 0; // 1. visiting faculty
  if (e.isLab) return 1; // 2. constrained practicals
  const windows = (fac?.availability || []).length;
  if (windows > 0 && windows < 4) return 2; // 3. restricted availability
  return 5; // normal theory
}

// ---------------------------------------------------------------------------
// Hard constraints
// ---------------------------------------------------------------------------

export function facultyDailyMax(cfg: Settings, fac?: Faculty): number {
  if (fac && typeof fac.maxPerDay === "number" && fac.maxPerDay > 0)
    return fac.maxPerDay;
  const fromCfg = cfg.maxFacultyLecturesPerDay;
  return fromCfg && fromCfg > 0 ? fromCfg : DEFAULT_FACULTY_DAILY_MAX;
}

export function inRecess(cfg: Settings, slot: SlotRef): boolean {
  if (!cfg.recessStart || !cfg.recessEnd) return false;
  const rs = toMin(cfg.recessStart),
    re = toMin(cfg.recessEnd);
  return !(slot.end <= rs || slot.start >= re);
}

export function slotUsable(cfg: Settings, slot: SlotRef): string | null {
  if (!cfg.workingDays.includes(slot.day)) return "Not a working day";
  if (
    slot.day === "Sat" &&
    cfg.saturdayEnd &&
    slot.end > toMin(cfg.saturdayEnd)
  )
    return "After the Saturday cut-off";
  if (inRecess(cfg, slot)) return "Inside the recess / break window";
  return null;
}

/** Structured live-availability panel (used by Add Lecture and Move dialogs). */
export function availabilityChecks(
  ctx: EditContext,
  entries: TimetableEntry[],
  draft: Draft,
  slot: SlotRef,
  ignoreEntryId?: string,
): CheckResult[] {
  const out: CheckResult[] = [];

  const dayIssue = slotUsable(ctx.cfg, slot);
  out.push(
    dayIssue
      ? { label: "Slot", state: "unavailable", message: dayIssue }
      : {
          label: "Slot",
          state: "ok",
          message: `${slot.day} ${toHM(slot.start)}–${toHM(slot.end)} is a teaching period`,
        },
  );

  out.push(...validateDraft(ctx.data, entries, draft, slot, ignoreEntryId));

  // Faculty daily maximum (faculty-side limit — NOT the student day limit)
  const fac = ctx.data.faculties.find((f) => f.id === draft.facultyId);
  if (fac) {
    const max = facultyDailyMax(ctx.cfg, fac);
    const count = entries.filter(
      (e) =>
        e.id !== ignoreEntryId && e.facultyId === fac.id && e.day === slot.day,
    ).length;
    out.push(
      count + 1 > max
        ? {
            label: "Faculty daily limit",
            state: "busy",
            message: `${fac.name} already has ${count} of max ${max} lectures on ${slot.day}`,
          }
        : {
            label: "Faculty daily limit",
            state: "ok",
            message: `${count + 1} of ${max} lectures on ${slot.day}`,
          },
    );
  }

  // Student / class daily maximum (configured day limits)
  const dayMax = Math.max(
    0,
    Math.floor(ctx.cfg.dayLimits?.[slot.day]?.max || 0),
  );
  if (dayMax > 0) {
    const count = entries.filter(
      (e) =>
        e.id !== ignoreEntryId &&
        e.day === slot.day &&
        e.batchId === draft.batchId &&
        (e.divisionName || "") === (draft.divisionName || "") &&
        groupClash(e.subGroup, draft.subGroup),
    ).length;
    out.push(
      count + 1 > dayMax
        ? {
            label: "Class daily limit",
            state: "busy",
            message: `This class already has ${count} of max ${dayMax} lectures on ${slot.day}`,
          }
        : {
            label: "Class daily limit",
            state: "ok",
            message: `${count + 1} of ${dayMax} class lectures on ${slot.day}`,
          },
    );
  }

  return out;
}

export function hardOk(checks: CheckResult[]): boolean {
  return checks.length > 0 && checks.every((c) => c.state === "ok");
}

/** Every hard-constraint violation currently present in a timetable. */
export interface Violation {
  entryId: string;
  kind: string;
  message: string;
}

export function validateTimetable(
  ctx: EditContext,
  entries: TimetableEntry[],
): Violation[] {
  const out: Violation[] = [];
  const seenPair = new Set<string>();
  const overlap = (a: TimetableEntry, b: TimetableEntry) =>
    a.day === b.day &&
    toMin(a.start) < toMin(b.end) &&
    toMin(a.end) > toMin(b.start);

  for (const a of entries) {
    for (const b of entries) {
      if (a.id >= b.id || !overlap(a, b)) continue;
      const key = `${a.id}|${b.id}`;
      if (seenPair.has(key)) continue;
      seenPair.add(key);
      if (a.facultyId === b.facultyId)
        out.push({
          entryId: a.id,
          kind: "Faculty double booking",
          message: `Faculty is booked twice on ${a.day} ${a.start}`,
        });
      if (a.roomId === b.roomId)
        out.push({
          entryId: a.id,
          kind: "Room double booking",
          message: `Room is booked twice on ${a.day} ${a.start}`,
        });
      if (
        a.batchId === b.batchId &&
        (a.divisionName || "") === (b.divisionName || "") &&
        groupClash(a.subGroup, b.subGroup)
      ) {
        out.push({
          entryId: a.id,
          kind: "Division double booking",
          message: `Division/group is booked twice on ${a.day} ${a.start}`,
        });
      }
    }
  }

  for (const e of entries) {
    const slot = slotOf(e);
    const issue = slotUsable(ctx.cfg, slot);
    if (issue) out.push({ entryId: e.id, kind: "Calendar", message: issue });
    const fac = ctx.data.faculties.find((f) => f.id === e.facultyId);
    if (fac && !facultyAvailable(fac, slot))
      out.push({
        entryId: e.id,
        kind: "Faculty unavailable",
        message: `${fac.name} has no availability window covering ${e.day} ${e.start}`,
      });
    const rooms = eligibleRooms(ctx.data, draftOf(e), slot);
    if (rooms.length && !rooms.some((r) => r.id === e.roomId)) {
      out.push({
        entryId: e.id,
        kind: e.isLab ? "Lab eligibility" : "Room eligibility",
        message: `Assigned room is not eligible for this class`,
      });
    }
  }

  // faculty daily maximum
  const perFacDay = new Map<string, number>();
  for (const e of entries) {
    const k = `${e.facultyId}@${e.day}`;
    perFacDay.set(k, (perFacDay.get(k) || 0) + 1);
  }
  for (const [k, n] of perFacDay) {
    const [fid, day] = k.split("@");
    const fac = ctx.data.faculties.find((f) => f.id === fid);
    const max = facultyDailyMax(ctx.cfg, fac);
    if (n > max)
      out.push({
        entryId: "",
        kind: "Faculty daily maximum",
        message: `${fac?.name || fid} has ${n} lectures on ${day} (max ${max})`,
      });
  }

  return out;
}

// ---------------------------------------------------------------------------
// Candidate slots + scoring
// ---------------------------------------------------------------------------

export interface Candidate {
  day: Day;
  slot: SlotDef;
  roomId: string;
  roomName: string;
  score: number;
  requiresMove: boolean;
  displaces: string[]; // entry ids that would have to move
  blockedBy?: string; // hard reason when not usable at all
  protectedBlock?: boolean; // blocked by a protected (visiting) lecture
  checks: CheckResult[];
}

function shiftSlotsFor(
  ctx: EditContext,
  entry: { batchId: string; divisionName?: string },
): SlotDef[] {
  const b = ctx.data.batches.find((x) => x.id === entry.batchId);
  const div = entry.divisionName
    ? b?.divisions?.find((d) => d.name === entry.divisionName)
    : b?.divisions?.[0];
  return slotsForShift(
    ctx.cfg,
    div?.shift === "Afternoon" ? "Afternoon" : "Morning",
  );
}

/** Conflicting lectures that occupy a target slot for this entry. */
export function blockersAt(
  data: EngineData,
  entries: TimetableEntry[],
  entry: TimetableEntry,
  slot: SlotRef,
  roomId: string,
): TimetableEntry[] {
  const d = draftOf(entry);
  return entries.filter(
    (e) =>
      e.id !== entry.id &&
      e.day === slot.day &&
      toMin(e.start) < slot.end &&
      toMin(e.end) > slot.start &&
      (e.facultyId === entry.facultyId ||
        e.roomId === roomId ||
        (e.batchId === d.batchId &&
          (e.divisionName || "") === (d.divisionName || "") &&
          groupClash(e.subGroup, d.subGroup))),
  );
}

/** Soft score — higher is better. Hard rules are checked separately. */
export function scoreCandidate(
  ctx: EditContext,
  entries: TimetableEntry[],
  entry: TimetableEntry,
  slot: SlotRef,
  roomId: string,
  displaces: TimetableEntry[],
): number {
  let score = 500;
  const d = draftOf(entry);
  const stream = entries.filter(
    (e) =>
      e.id !== entry.id &&
      e.batchId === d.batchId &&
      (e.divisionName || "") === (d.divisionName || "") &&
      groupClash(e.subGroup, d.subGroup) &&
      e.day === slot.day,
  );

  // Student continuity — reward adjacency, punish isolated gaps.
  const shiftSlots = shiftSlotsFor(ctx, entry).filter(
    (s) => !slotUsable(ctx.cfg, { day: slot.day, start: s.start, end: s.end }),
  );
  const idx = shiftSlots.findIndex((s) => s.start === slot.start);
  const occupied = new Set(
    stream
      .map((e) => shiftSlots.findIndex((s) => s.start === toMin(e.start)))
      .filter((i) => i >= 0),
  );
  if (occupied.size) {
    const min = Math.min(...occupied),
      max = Math.max(...occupied);
    if (idx === min - 1 || idx === max + 1 || occupied.has(idx)) score += 200;
    else if (idx < min - 1 || idx > max + 1)
      score -=
        250 * Math.min(3, Math.min(Math.abs(idx - min), Math.abs(idx - max)));
  }

  // Balanced class day load (respect configured student min/max).
  const dayMax = Math.max(
    0,
    Math.floor(ctx.cfg.dayLimits?.[slot.day]?.max || 0),
  );
  const dayMin = Math.max(
    0,
    Math.floor(ctx.cfg.dayLimits?.[slot.day]?.min || 0),
  );
  if (dayMin > 0 && stream.length < dayMin) score += 150;
  if (dayMax > 0 && stream.length >= dayMax) score -= 200;

  // Balanced faculty workload across days.
  const facDay = entries.filter(
    (e) =>
      e.id !== entry.id &&
      e.facultyId === entry.facultyId &&
      e.day === slot.day,
  ).length;
  score += Math.max(0, 150 - facDay * 40);

  // Unnecessary faculty gap.
  const facSameDay = entries.filter(
    (e) =>
      e.id !== entry.id &&
      e.facultyId === entry.facultyId &&
      e.day === slot.day,
  );
  if (facSameDay.length) {
    const adjacent = facSameDay.some(
      (e) => toMin(e.end) === slot.start || toMin(e.start) === slot.end,
    );
    if (!adjacent) score -= 150;
  }

  // Room preference — division's assigned classroom for theory.
  const b = ctx.data.batches.find((x) => x.id === d.batchId);
  const div = d.divisionName
    ? b?.divisions?.find((x) => x.name === d.divisionName)
    : b?.divisions?.[0];
  if (!entry.isLab && div?.roomId && div.roomId === roomId) score += 100;

  // Scarcity: consuming a lab for theory is expensive.
  const room = ctx.data.rooms.find((r) => r.id === roomId);
  if (!entry.isLab && room?.type === "Computer Lab") score -= 500;

  // Displacement cost, weighted by the displaced lecture's priority.
  for (const dEntry of displaces) {
    score -= 300;
    if (dEntry.isLab) score -= 200;
    if (isProtectedEntry(ctx.data, dEntry)) score -= 1000;
  }

  return Math.round(score);
}

export interface RankOptions {
  /** Include slots that require displacing another lecture. */
  allowDisplacement?: boolean;
  /** Allow displacing protected (visiting-faculty) lectures — admin action only. */
  allowDisplaceProtected?: boolean;
  limit?: number;
  /** Restrict to a single day. */
  day?: Day;
}

/** Ranked list of usable slots for one lecture. */
export function rankSlots(
  ctx: EditContext,
  entries: TimetableEntry[],
  entry: TimetableEntry,
  opts: RankOptions = {},
): Candidate[] {
  const out: Candidate[] = [];
  const slots = shiftSlotsFor(ctx, entry);
  const days = (opts.day ? [opts.day] : ctx.days).filter((d) =>
    ctx.cfg.workingDays.includes(d),
  );

  for (const day of days) {
    for (const s of slots) {
      const slot: SlotRef = { day, start: s.start, end: s.end };
      if (slotUsable(ctx.cfg, slot)) continue;
      if (slot.day === entry.day && slot.start === toMin(entry.start)) continue;

      const rooms = eligibleRooms(ctx.data, draftOf(entry), slot);
      if (!rooms.length) continue;

      let best: Candidate | null = null;
      for (const room of rooms) {
        const displaced = blockersAt(ctx.data, entries, entry, slot, room.id);
        const protectedBlock = displaced.some((e) =>
          isProtectedEntry(ctx.data, e),
        );
        if (displaced.length && !opts.allowDisplacement) continue;
        if (protectedBlock && !opts.allowDisplaceProtected) {
          if (!best) {
            best = {
              day,
              slot: s,
              roomId: room.id,
              roomName: room.name,
              score: -9999,
              requiresMove: true,
              displaces: displaced.map((e) => e.id),
              blockedBy: "Blocked by a protected visiting-faculty lecture",
              protectedBlock: true,
              checks: [],
            };
          }
          continue;
        }
        const rest = entries.filter(
          (e) => !displaced.some((x) => x.id === e.id),
        );
        const checks = availabilityChecks(
          ctx,
          rest,
          { ...draftOf(entry), roomId: room.id },
          slot,
          entry.id,
        );
        if (!hardOk(checks)) continue;
        const score = scoreCandidate(
          ctx,
          entries,
          entry,
          slot,
          room.id,
          displaced,
        );
        const cand: Candidate = {
          day,
          slot: s,
          roomId: room.id,
          roomName: room.name,
          score,
          requiresMove: displaced.length > 0,
          displaces: displaced.map((e) => e.id),
          checks,
        };
        if (!best || cand.score > best.score) best = cand;
      }
      if (best && best.score > -9999) out.push(best);
      else if (best) out.push(best);
    }
  }

  out.sort((a, b) => b.score - a.score);
  return typeof opts.limit === "number" ? out.slice(0, opts.limit) : out;
}

// ---------------------------------------------------------------------------
// Transactional move with recursive displacement
// ---------------------------------------------------------------------------

export interface AuditEntry {
  timestamp: string;
  user: string;
  action: "Move" | "Add" | "Delete" | "Edit" | "Generate";
  lecture: string;
  from?: string;
  to?: string;
  displaced: string[];
  reason: string;
}

export type FailureKind =
  | "OK"
  | "PROTECTED_BLOCKED"
  | "NO_VALID_SLOT"
  | "REARRANGEMENT_EXHAUSTED"
  | "CONFIG_INFEASIBLE";

export interface MoveResult {
  ok: boolean;
  entries: TimetableEntry[];
  steps: string[];
  displaced: string[];
  reason?: string;
  failure: FailureKind;
}

const labelOf = (data: EngineData, e: TimetableEntry) => {
  const s = data.subjects.find((x) => x.id === e.subjectId);
  const f = data.faculties.find((x) => x.id === e.facultyId);
  return `${s?.name || "Lecture"}${e.isLab ? " (Lab)" : ""} — ${f?.name || "?"}`;
};

export const placeLabel = (e: TimetableEntry) => `${e.day} ${e.start}`;

/**
 * BEGIN TRANSACTION → move `entryId` to `target` → recursively relocate every
 * blocking lecture → validate the WHOLE timetable → COMMIT, or ROLLBACK.
 */
export function moveWithResolution(
  ctx: EditContext,
  entries: TimetableEntry[],
  entryId: string,
  target: SlotRef,
  opts: {
    roomId?: string;
    depth?: number;
    allowDisplaceProtected?: boolean;
  } = {},
): MoveResult {
  const original = entries;
  const source = entries.find((e) => e.id === entryId);
  if (!source)
    return {
      ok: false,
      entries: original,
      steps: [],
      displaced: [],
      reason: "Lecture no longer exists",
      failure: "NO_VALID_SLOT",
    };

  const steps: string[] = [];
  const displaced: string[] = [];
  const maxDepth = opts.depth ?? 3;
  let failure: FailureKind = "REARRANGEMENT_EXHAUSTED";
  let reason = "";

  const relocate = (
    list: TimetableEntry[],
    id: string,
    slot: SlotRef,
    roomId: string | undefined,
    depth: number,
  ): TimetableEntry[] | null => {
    const cur = list.find((e) => e.id === id);
    if (!cur) return null;

    const slotIssue = slotUsable(ctx.cfg, slot);
    if (slotIssue) {
      reason = slotIssue;
      failure = "NO_VALID_SLOT";
      return null;
    }

    const rooms = eligibleRooms(ctx.data, draftOf(cur), slot);
    if (!rooms.length) {
      reason = cur.isLab
        ? "No laboratory is eligible for this class at that period."
        : "No lecture room is eligible for this class at that period.";
      failure = "CONFIG_INFEASIBLE";
      return null;
    }
    const roomOrder = roomId
      ? ([rooms.find((r) => r.id === roomId), ...rooms].filter(
          Boolean,
        ) as Room[])
      : rooms;

    for (const room of roomOrder) {
      const blockers = blockersAt(ctx.data, list, cur, slot, room.id);

      if (
        blockers.some((b) => isProtectedEntry(ctx.data, b)) &&
        !opts.allowDisplaceProtected
      ) {
        reason = `A visiting-faculty lecture (${labelOf(
          ctx.data,
          blockers.find((b) => isProtectedEntry(ctx.data, b))!,
        )}) occupies that slot and is protected from automatic rearrangement.`;
        failure = "PROTECTED_BLOCKED";
        continue;
      }
      if (blockers.length && depth <= 0) {
        reason =
          "Rearrangement depth exhausted — the blocking lectures could not be relocated.";
        failure = "REARRANGEMENT_EXHAUSTED";
        continue;
      }

      // Displace each blocker onto its own best alternative slot.
      let working = list;
      let allMoved = true;
      const localSteps: string[] = [];
      const localDisplaced: string[] = [];

      // Reserve: pretend the mover already sits in the target so blockers cannot come back.
      for (const b of blockers
        .slice()
        .sort(
          (x, y) => entryPriority(ctx.data, y) - entryPriority(ctx.data, x),
        )) {
        const reserved = working
          .filter((e) => e.id !== b.id)
          .map((e) => (e.id === cur.id ? withSlot(e, slot, room.id) : e));
        const bEntry = working.find((e) => e.id === b.id)!;
        const cands = rankSlots({ ...ctx }, reserved, bEntry, {
          allowDisplacement: depth > 1,
          allowDisplaceProtected: false,
          limit: 12,
        }).filter((c) => !(c.day === slot.day && c.slot.start === slot.start));

        let moved = false;
        for (const c of cands) {
          if (c.blockedBy) continue;
          const attempt = relocate(
            working,
            b.id,
            { day: c.day, start: c.slot.start, end: c.slot.end },
            c.roomId,
            depth - 1,
          );
          if (attempt) {
            working = attempt;
            localSteps.push(
              `${labelOf(ctx.data, bEntry)} moved ${placeLabel(bEntry)} → ${c.day} ${toHM(c.slot.start)}`,
            );
            localDisplaced.push(b.id);
            moved = true;
            break;
          }
        }
        if (!moved) {
          allMoved = false;
          reason =
            reason ||
            `${labelOf(ctx.data, bEntry)} blocks that slot and has no other valid slot.`;
          failure = "REARRANGEMENT_EXHAUSTED";
          break;
        }
      }
      if (!allMoved) continue; // rollback this room branch, try the next room

      const rest = working.filter((e) => e.id !== cur.id);
      const checks = availabilityChecks(
        ctx,
        rest,
        { ...draftOf(cur), roomId: room.id },
        slot,
        cur.id,
      );
      if (!hardOk(checks)) {
        const bad = checks.find((c) => c.state !== "ok");
        reason = bad
          ? `${bad.label}: ${bad.message}`
          : "Hard constraint violated";
        failure = "NO_VALID_SLOT";
        continue;
      }

      steps.push(...localSteps);
      displaced.push(...localDisplaced);
      return working.map((e) =>
        e.id === cur.id ? withSlot(e, slot, room.id) : e,
      );
    }
    return null;
  };

  const next = relocate(entries, entryId, target, opts.roomId, maxDepth);
  if (!next) {
    return {
      ok: false,
      entries: original,
      steps: [],
      displaced: [],
      reason: reason || "No safe rearrangement exists — nothing was changed.",
      failure,
    };
  }

  // FULL hard-constraint validation before COMMIT.
  const violations = validateTimetable(ctx, next);
  if (violations.length) {
    return {
      ok: false,
      entries: original,
      steps: [],
      displaced: [],
      reason: `Rolled back — the result would violate: ${violations
        .slice(0, 3)
        .map((v) => v.kind)
        .join(", ")}.`,
      failure: "REARRANGEMENT_EXHAUSTED",
    };
  }

  steps.unshift(
    `${labelOf(ctx.data, source)} moved ${placeLabel(source)} → ${target.day} ${toHM(target.start)}`,
  );
  return { ok: true, entries: next, steps, displaced, failure: "OK" };
}

/** Adds a brand-new lecture (admin action) with full hard validation. */
export function addLecture(
  ctx: EditContext,
  entries: TimetableEntry[],
  draft: Draft,
  slot: SlotRef,
): MoveResult {
  const checks = availabilityChecks(ctx, entries, draft, slot);
  if (!hardOk(checks)) {
    const bad = checks.filter((c) => c.state !== "ok");
    return {
      ok: false,
      entries,
      steps: [],
      displaced: [],
      reason: bad.map((c) => `${c.label}: ${c.message}`).join(" · "),
      failure: "NO_VALID_SLOT",
    };
  }
  const entry: TimetableEntry = {
    id: crypto.randomUUID(),
    day: slot.day,
    start: toHM(slot.start),
    end: toHM(slot.end),
    subjectId: draft.subjectId,
    facultyId: draft.facultyId,
    roomId: draft.roomId,
    batchId: draft.batchId,
    divisionName: draft.divisionName || undefined,
    subGroup: draft.subGroup || undefined,
    isLab: draft.isLab,
  };
  const next = [...entries, entry];
  const violations = validateTimetable(ctx, next);
  if (violations.length) {
    return {
      ok: false,
      entries,
      steps: [],
      displaced: [],
      reason: `Rolled back — ${violations[0].kind}: ${violations[0].message}`,
      failure: "NO_VALID_SLOT",
    };
  }
  return {
    ok: true,
    entries: next,
    steps: [
      `${labelOf(ctx.data, entry)} added at ${slot.day} ${toHM(slot.start)}`,
    ],
    displaced: [],
    failure: "OK",
  };
}

/** Conflict explanation for a lecture that could not be placed at a slot. */
export interface ConflictReport {
  directBlockers: string[];
  displacementPossible: boolean;
  validSlotExists: boolean;
  protectedBlocked: boolean;
  verdict:
    | "VALID SLOT EXISTS"
    | "VALID SLOT EXISTS BUT REQUIRES REARRANGEMENT"
    | "PROTECTED LECTURE BLOCKED THE MOVE"
    | "SCHEDULER FAILED TO FIND A SOLUTION"
    | "CONFIGURATION INFEASIBLE";
}

export function explainConflicts(
  ctx: EditContext,
  entries: TimetableEntry[],
  entry: TimetableEntry,
): ConflictReport {
  const free = rankSlots(ctx, entries, entry, {
    allowDisplacement: false,
    limit: 1,
  });
  const withMove = rankSlots(ctx, entries, entry, {
    allowDisplacement: true,
    limit: 30,
  });
  const protectedBlocked = withMove.some((c) => c.protectedBlock);
  const movable = withMove.some((c) => c.requiresMove && !c.blockedBy);

  const blockers = new Set<string>();
  for (const c of withMove.slice(0, 8)) {
    for (const id of c.displaces) {
      const b = entries.find((e) => e.id === id);
      if (b)
        blockers.add(
          `${labelOf(ctx.data, b)} @ ${placeLabel(b)}${isProtectedEntry(ctx.data, b) ? " (protected)" : ""}`,
        );
    }
  }

  const anyEligibleRoom = ctx.days.some((day) =>
    shiftSlotsFor(ctx, entry).some(
      (s) =>
        eligibleRooms(ctx.data, draftOf(entry), {
          day,
          start: s.start,
          end: s.end,
        }).length > 0,
    ),
  );

  const verdict: ConflictReport["verdict"] = free.length
    ? "VALID SLOT EXISTS"
    : movable
      ? "VALID SLOT EXISTS BUT REQUIRES REARRANGEMENT"
      : protectedBlocked
        ? "PROTECTED LECTURE BLOCKED THE MOVE"
        : anyEligibleRoom
          ? "SCHEDULER FAILED TO FIND A SOLUTION"
          : "CONFIGURATION INFEASIBLE";

  return {
    directBlockers: [...blockers],
    displacementPossible: movable,
    validSlotExists: free.length > 0,
    protectedBlocked,
    verdict,
  };
}

// ---------------------------------------------------------------------------
// Reporting helpers (used by the health panel)
// ---------------------------------------------------------------------------

export interface ClassDayStat {
  label: string;
  day: Day;
  count: number;
  min: number;
  max: number;
}
export interface FacultyDayStat {
  facultyId: string;
  name: string;
  weekly: number;
  weeklyCap: number;
  perDay: Record<string, number>;
  dailyMax: number;
}

export function classDayStats(
  ctx: EditContext,
  entries: TimetableEntry[],
): ClassDayStat[] {
  const map = new Map<string, ClassDayStat>();
  for (const e of entries) {
    const batch = ctx.data.batches.find((b) => b.id === e.batchId);
    const label = `${batch?.name || e.batchId}${e.divisionName ? ` / ${e.divisionName}` : ""}`;
    const key = `${label}@${e.day}`;
    const cur = map.get(key) || {
      label,
      day: e.day,
      count: 0,
      min: Math.max(0, Math.floor(ctx.cfg.dayLimits?.[e.day]?.min || 0)),
      max: Math.max(0, Math.floor(ctx.cfg.dayLimits?.[e.day]?.max || 0)),
    };
    cur.count++;
    map.set(key, cur);
  }
  return [...map.values()].sort(
    (a, b) =>
      a.label.localeCompare(b.label) ||
      DAYS.indexOf(a.day) - DAYS.indexOf(b.day),
  );
}

export function facultyDayStats(
  ctx: EditContext,
  entries: TimetableEntry[],
  caps: Record<string, number> = {},
): FacultyDayStat[] {
  return ctx.data.faculties
    .map((f) => {
      const mine = entries.filter((e) => e.facultyId === f.id);
      const perDay: Record<string, number> = {};
      for (const d of ctx.days)
        perDay[d] = mine.filter((e) => e.day === d).length;
      return {
        facultyId: f.id,
        name: f.name,
        weekly: mine.length,
        weeklyCap: caps[f.id] ?? (f.maxCredits || 0),
        perDay,
        dailyMax: facultyDailyMax(ctx.cfg, f),
      };
    })
    .filter((s) => s.weekly > 0)
    .sort((a, b) => b.weekly - a.weekly);
}

export function buildEditContext(
  data: {
    subjects: Subject[];
    faculties: Faculty[];
    rooms: Room[];
    batches: Batch[];
  },
  cfg: Settings,
  slots: SlotDef[],
  days: Day[],
): EditContext {
  return { data, cfg, slots, days };
}
