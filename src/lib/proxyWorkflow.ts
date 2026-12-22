import {
  DAYS,
  type Day,
  type FacultyLeaveRequest,
  type ProxyDayPlan,
  type TimetableEntry,
} from "./types";
import {
  generateProxy,
  type EngineData,
  type ProxyStrategy,
} from "./manualEngine";

/** Enumerate ISO calendar dates inclusively without local-time/DST drift. */
export function isoDatesInRange(from: string, to: string): string[] {
  const start = new Date(`${from}T00:00:00.000Z`);
  const end = new Date(`${to}T00:00:00.000Z`);
  if (
    !Number.isFinite(start.getTime()) ||
    !Number.isFinite(end.getTime()) ||
    start > end
  )
    return [];
  const dates: string[] = [];
  for (
    let cursor = start;
    cursor <= end;
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  ) {
    dates.push(cursor.toISOString().slice(0, 10));
  }
  return dates;
}

export function weekdayForISODate(date: string): Day | null {
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime())) return null;
  const weekday = parsed.getUTCDay();
  return DAYS[weekday === 0 ? 6 : weekday - 1] || null;
}

export function approvedAbsencesOnDate(
  requests: FacultyLeaveRequest[],
  date: string,
): string[] {
  return [
    ...new Set(
      requests
        .filter(
          (request) =>
            request.status === "approved" &&
            request.from <= date &&
            request.to >= date,
        )
        .map((request) => request.facultyId),
    ),
  ];
}

export function buildProxyDayPlan(input: {
  id: string;
  tenantId: string;
  date: string;
  sourceTimetableId: string;
  sourceTimetableName: string;
  sourceEntries: TimetableEntry[];
  absences: string[];
  engine: EngineData;
  strategy?: ProxyStrategy;
  createdAt?: string;
}): ProxyDayPlan | null {
  const day = weekdayForISODate(input.date);
  if (!day || !input.absences.length) return null;
  const result = generateProxy(
    input.engine,
    input.sourceEntries,
    input.absences,
    day,
    { strategy: input.strategy || "least-load", excludeVisiting: true },
  );
  const sourceIdsForDay = new Set(
    input.sourceEntries
      .filter((entry) => entry.day === day)
      .map((entry) => entry.id),
  );
  const changes = result.changes.filter((change) =>
    sourceIdsForDay.has(change.entryId),
  );
  const now = new Date().toISOString();
  return {
    id: input.id,
    tenantId: input.tenantId,
    date: input.date,
    day,
    sourceTimetableId: input.sourceTimetableId,
    sourceTimetableName: input.sourceTimetableName,
    absentFacultyIds: input.absences,
    entries: result.entries.filter((entry) => entry.day === day),
    changes,
    status: "pendingReview",
    createdAt: input.createdAt || now,
    updatedAt: now,
  };
}
