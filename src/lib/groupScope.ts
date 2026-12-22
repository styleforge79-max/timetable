/**
 * SINGLE SOURCE OF TRUTH for the meaning of "Entire Division".
 *
 * A parent division (e.g. "SY-A") may contain several student groups /
 * streams (e.g. "Normal BCA", "BCA/AI").
 *
 * A subject assignment is either:
 *   - scoped to ONE specific group      → divisionScope = "specific_group"
 *   - scoped to the WHOLE division      → divisionScope = "entire_division"
 *
 * "Entire Division" is a SCOPE, never a third student group, and it never
 * implies OR/choice logic. An entire-division subject is ONE lecture that all
 * groups of the parent division attend together (same day/time/faculty/room),
 * and it counts as ONE lecture in workload, health report and what-if.
 *
 * Internally an entire-division assignment is stored as an EMPTY group string
 * (`subGroup`/`group` = "" or undefined) — this module is the only place that
 * knows that convention.
 */

import type { Batch } from "./types";

export const ENTIRE_DIVISION_LABEL = "Entire Division";

export type DivisionScope = "specific_group" | "entire_division";

/** Normalise any stored group value to "" (entire division) or the group name. */
export function normalizeGroup(group?: string | null): string {
  const g = (group || "").trim();
  if (
    !g ||
    g === "_" ||
    g.toLowerCase() === ENTIRE_DIVISION_LABEL.toLowerCase()
  )
    return "";
  return g;
}

/** True when the value means "all groups of the parent division". */
export const isEntireDivision = (group?: string | null) =>
  normalizeGroup(group) === "";

/** Explicit scope of an assignment/entry. */
export const scopeOf = (group?: string | null): DivisionScope =>
  isEntireDivision(group) ? "entire_division" : "specific_group";

/**
 * Do two teaching scopes inside the SAME batch + division occupy the same
 * students? An entire-division scope occupies every group, so it overlaps with
 * everything; two specific groups only overlap when identical.
 */
export function groupsOverlap(a?: string | null, b?: string | null): boolean {
  const ga = normalizeGroup(a);
  const gb = normalizeGroup(b);
  if (ga === "" || gb === "") return true;
  return ga === gb;
}

/** Exactly the same teaching scope (used to distinguish hard vs soft clashes). */
export const sameScope = (a?: string | null, b?: string | null) =>
  normalizeGroup(a) === normalizeGroup(b);

/** Every group configured under a parent division. */
export function groupsOfDivision(
  batch: Batch | undefined,
  divisionName?: string,
): string[] {
  if (!batch) return [];
  const divs = divisionName
    ? (batch.divisions || []).filter((d) => d.name === divisionName)
    : batch.divisions || [];
  const out: string[] = [];
  for (const d of divs)
    for (const c of d.courses || []) if (c && !out.includes(c)) out.push(c);
  return out;
}

/**
 * Resolve the student groups actually affected by an assignment.
 * Entire division → all groups of the parent division (empty list when the
 * division has no declared streams, which simply means "the whole class").
 */
export function affectedGroups(
  batch: Batch | undefined,
  divisionName: string | undefined,
  group?: string | null,
): string[] {
  const g = normalizeGroup(group);
  if (g) return [g];
  return groupsOfDivision(batch, divisionName);
}

/** Human label for the scope, e.g. "Entire Division (Normal BCA + BCA/AI)". */
export function scopeLabel(
  batch: Batch | undefined,
  divisionName: string | undefined,
  group?: string | null,
): string {
  const g = normalizeGroup(group);
  if (g) return g;
  const all = groupsOfDivision(batch, divisionName);
  return all.length
    ? `${ENTIRE_DIVISION_LABEL} (${all.join(" + ")})`
    : ENTIRE_DIVISION_LABEL;
}

/**
 * Canonical scheduling-unit key: ONE key per logical lecture. Entire-division
 * lectures collapse to a single key so workload/health/what-if never
 * double-count them per group.
 */
export const schedulingUnitKey = (s: {
  batchId: string;
  divisionName?: string;
  subGroup?: string;
}) =>
  `${s.batchId}:${s.divisionName || "_"}:${normalizeGroup(s.subGroup) || "__ALL__"}`;
