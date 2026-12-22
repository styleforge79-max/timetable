import test from "node:test";
import assert from "node:assert/strict";
import type { FacultyLeaveRequest } from "./types";
import {
  approvedAbsencesOnDate,
  isoDatesInRange,
  weekdayForISODate,
} from "./proxyWorkflow";

test("leave date ranges include both endpoints without timezone drift", () => {
  assert.deepEqual(isoDatesInRange("2026-12-21", "2026-12-23"), [
    "2026-12-21",
    "2026-12-22",
    "2026-12-23",
  ]);
  assert.deepEqual(isoDatesInRange("2026-12-23", "2026-12-21"), []);
});

test("ISO date maps to the timetable weekday", () => {
  assert.equal(weekdayForISODate("2026-12-21"), "Mon");
  assert.equal(weekdayForISODate("2026-12-27"), "Sun");
  assert.equal(weekdayForISODate("not-a-date"), null);
});

test("approved absences on the same date are combined once", () => {
  const requests: FacultyLeaveRequest[] = [
    {
      id: "a",
      facultyId: "fac-a",
      from: "2026-12-21",
      to: "2026-12-22",
      kind: "Planned",
      status: "approved",
      createdAt: "",
    },
    {
      id: "b",
      facultyId: "fac-b",
      from: "2026-12-21",
      to: "2026-12-21",
      kind: "Emergency",
      status: "approved",
      createdAt: "",
    },
    {
      id: "c",
      facultyId: "fac-c",
      from: "2026-12-21",
      to: "2026-12-21",
      kind: "Planned",
      status: "pending",
      createdAt: "",
    },
  ];
  assert.deepEqual(approvedAbsencesOnDate(requests, "2026-12-21"), [
    "fac-a",
    "fac-b",
  ]);
  assert.deepEqual(approvedAbsencesOnDate(requests, "2026-12-22"), ["fac-a"]);
});
