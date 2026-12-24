import assert from "node:assert/strict";
import test from "node:test";

import { applyRoomAllocation } from "./roomAllocation";
import { generateTimetable } from "./scheduler";
import { groupsOverlap, sameScope, scopeLabel } from "./groupScope";
import {
  generateProxy,
  UNSUPERVISED_FACULTY_ID,
  validateDraft,
  type Draft,
  type EngineData,
} from "./manualEngine";
import { isRoomEligible, labSpecialisationOk } from "./roomRules";
import { generateSpecialDay } from "./specialDayEngine";
import { DEFAULT_SCHEDULING_OPTIONS, DEFAULT_SETTINGS } from "./types";
import type {
  Batch,
  Faculty,
  Room,
  Settings,
  Subject,
  TimetableEntry,
} from "./types";

const faculty: Faculty = {
  id: "faculty-1",
  name: "Dr. Example",
  shift: "Morning",
  maxCredits: 10,
  availability: ["Mon", "Tue", "Wed", "Thu", "Fri"].map((day) => ({
    day: day as Faculty["availability"][number]["day"],
    start: "08:00",
    end: "16:00",
  })),
};

const batch: Batch = {
  id: "batch-1",
  name: "BA English",
  divisions: [{ name: "A", shift: "Morning", courses: ["English Literature"] }],
};

const room: Room = {
  id: "room-1",
  name: "Room 101",
  type: "Lecture Room",
  capacity: 40,
  allowedCourses: ["English Literature"],
};

const subject: Subject = {
  id: "subject-1",
  code: "ENG101",
  name: "Introduction to Literature",
  subjectType: "Theory",
  theoryCredits: 2,
  practicalCredits: 0,
  batchId: batch.id,
  divisionName: "A",
  subGroup: "English Literature",
  department: "Humanities",
  program: "BA",
  facultyIds: [faculty.id],
  assignments: [
    {
      facultyId: faculty.id,
      divisionName: "A",
      group: "English Literature",
      theory: 2,
      practical: 0,
    },
  ],
};

const config: Settings = {
  id: "test-settings",
  ...DEFAULT_SETTINGS,
  workingDays: ["Mon", "Tue", "Wed", "Thu", "Fri"],
  saturdayEnd: "",
  morning: {
    startTime: "08:00",
    lectures: 3,
    lectureDuration: 60,
    breakStart: "",
    breakDuration: 0,
  },
  afternoon: {
    startTime: "13:00",
    lectures: 0,
    lectureDuration: 60,
    breakStart: "",
    breakDuration: 0,
  },
};

test("entire-division scope overlaps specific groups, but separate groups do not", () => {
  assert.equal(groupsOverlap("", "English Literature"), true);
  assert.equal(groupsOverlap("English Literature", "History"), false);
  assert.equal(sameScope("", "English Literature"), false);
  assert.match(scopeLabel(batch, "A", ""), /Entire Division/);
});

test("room rules accept college-defined course names without BCA-specific assumptions", () => {
  assert.equal(
    isRoomEligible(room, {
      subject,
      batch,
      division: batch.divisions[0],
      divisionName: "A",
      group: "English Literature",
      isLab: false,
      day: "Mon",
      slot: { start: 480, end: 540 },
      lab3Exists: false,
    }),
    true,
  );
});

test("automatic scheduler places a generic course's weekly workload", () => {
  const result = generateTimetable({
    subjects: [subject],
    faculties: [faculty],
    rooms: [room],
    batches: [batch],
    config,
  });

  assert.equal(result.entries.length, 2);
  assert.equal(result.unscheduled.length, 0);
  assert.equal(result.health.completion, 100);
  assert.equal(new Set(result.entries.map((entry) => entry.day)).size, 2);
});

test("college lab reservation rules can be configured for non-BCA programs", () => {
  const reservedLab = {
    id: "lab-networking",
    name: "Networking Lab",
    type: "Computer Lab" as const,
  };
  const otherLab = {
    id: "lab-general",
    name: "General Lab",
    type: "Computer Lab" as const,
  };
  const rule = {
    id: "school-computing-lab",
    batchPrefixes: ["Grade 9"],
    groupKeywords: ["Robotics"],
    roomNameIncludes: "Networking Lab",
    mode: "only" as const,
  };

  assert.equal(
    labSpecialisationOk(reservedLab, "Grade 9A", "Robotics", true, true, [
      rule,
    ]),
    true,
  );
  assert.equal(
    labSpecialisationOk(otherLab, "Grade 9A", "Robotics", true, true, [rule]),
    false,
  );
  assert.equal(
    labSpecialisationOk(otherLab, "Grade 9A", "General", true, true, [rule]),
    true,
  );
});

test("BCA lab reservation is a special-case rule while generic courses can use any lab", () => {
  const lab3 = { id: "lab-3", name: "Lab-3", type: "Computer Lab" as const };
  const otherLab = {
    id: "lab-1",
    name: "Lab-1",
    type: "Computer Lab" as const,
  };

  assert.equal(labSpecialisationOk(lab3, "SYBCA", "BCA/AI", true, true), true);
  assert.equal(
    labSpecialisationOk(otherLab, "SYBCA", "BCA/AI", true, true),
    false,
  );
  assert.equal(
    labSpecialisationOk(lab3, "BA English", "English Literature", true, true),
    true,
  );
});

test("proxy generation substitutes an absent faculty without mutating the source timetable", () => {
  const substitute: Faculty = {
    ...faculty,
    id: "faculty-2",
    name: "Prof. Substitute",
    availability: [{ day: "Mon", start: "08:00", end: "12:00" }],
  };
  const entry: TimetableEntry = {
    id: "lecture-1",
    day: "Mon",
    start: "08:00",
    end: "09:00",
    subjectId: subject.id,
    facultyId: faculty.id,
    roomId: room.id,
    batchId: batch.id,
    divisionName: "A",
    subGroup: "English Literature",
    isLab: false,
  };
  const data: EngineData = {
    subjects: [subject],
    faculties: [faculty, substitute],
    rooms: [room],
    batches: [batch],
  };

  const result = generateProxy(data, [entry], [faculty.id], "Mon", {
    strategy: "least-load",
  });

  assert.equal(entry.facultyId, faculty.id);
  assert.equal(result.entries[0]?.facultyId, substitute.id);
  assert.equal(result.changes[0]?.status, "Substituted");
  assert.equal(result.changes[0]?.originalFacultyId, faculty.id);
});

test("proxy generation does not assign one available faculty to overlapping cover classes", () => {
  const absentTwo: Faculty = {
    ...faculty,
    id: "faculty-absent-2",
    name: "Prof. Absent Two",
  };
  const substituteOne: Faculty = {
    ...faculty,
    id: "faculty-substitute-1",
    name: "Prof. Substitute One",
    availability: [{ day: "Mon", start: "08:00", end: "12:00" }],
  };
  const substituteTwo: Faculty = {
    ...faculty,
    id: "faculty-substitute-2",
    name: "Prof. Substitute Two",
    availability: [{ day: "Mon", start: "08:00", end: "12:00" }],
  };
  const secondRoom: Room = { ...room, id: "room-2", name: "Room 102" };
  const secondBatch: Batch = { ...batch, id: "batch-2", name: "BA English B" };
  const secondSubject: Subject = {
    ...subject,
    id: "subject-2",
    batchId: secondBatch.id,
    facultyIds: [absentTwo.id],
  };
  const firstEntry: TimetableEntry = {
    id: "cover-1",
    day: "Mon",
    start: "08:00",
    end: "09:00",
    subjectId: subject.id,
    facultyId: faculty.id,
    roomId: room.id,
    batchId: batch.id,
    divisionName: "A",
    subGroup: "English Literature",
    isLab: false,
  };
  const secondEntry: TimetableEntry = {
    ...firstEntry,
    id: "cover-2",
    facultyId: absentTwo.id,
    subjectId: secondSubject.id,
    batchId: secondBatch.id,
    roomId: secondRoom.id,
    subGroup: "English Literature",
  };
  const data: EngineData = {
    subjects: [subject, secondSubject],
    faculties: [faculty, absentTwo, substituteOne, substituteTwo],
    rooms: [room, secondRoom],
    batches: [batch, secondBatch],
  };

  const result = generateProxy(
    data,
    [firstEntry, secondEntry],
    [faculty.id, absentTwo.id],
    "Mon",
    { strategy: "least-load" },
  );
  const assigned = result.changes
    .filter((change) => change.status === "Substituted")
    .map((change) => change.substituteFacultyId);

  assert.equal(assigned.length, 2);
  assert.equal(new Set(assigned).size, 2);
});

test("proxy generation keeps an unresolved lecture instead of deleting it", () => {
  const entry: TimetableEntry = {
    id: "lecture-unresolved",
    day: "Mon",
    start: "08:00",
    end: "09:00",
    subjectId: subject.id,
    facultyId: faculty.id,
    roomId: room.id,
    batchId: batch.id,
    divisionName: "A",
    subGroup: "English Literature",
    isLab: false,
  };
  const data: EngineData = {
    subjects: [subject],
    faculties: [faculty],
    rooms: [room],
    batches: [batch],
  };

  const result = generateProxy(data, [entry], [faculty.id], "Mon");

  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0]?.facultyId, faculty.id);
  assert.equal(result.changes[0]?.status, "Unresolved");
  assert.ok(result.changes[0]?.reasons?.length);
});

test("special-day generation uses configured slots and availability for a generic course", () => {
  const result = generateSpecialDay({
    day: "Mon",
    subjects: [subject],
    faculties: [faculty],
    rooms: [room],
    batches: [batch],
    sessions: [{ name: "Morning", slots: [{ start: 480, end: 540 }] }],
    respectAvailability: true,
  });

  assert.equal(result.entries.length, 1);
  assert.equal(result.skipped.length, 0);
  assert.equal(result.entries[0]?.day, "Mon");
  assert.equal(result.entries[0]?.start, "08:00");
  assert.equal(result.entries[0]?.facultyId, faculty.id);
});

test("room eligibility permits a lab only for explicitly enabled theory fallback", () => {
  const lab: Room = {
    id: "fallback-lab",
    name: "Open Practical Space",
    type: "Computer Lab",
  };
  const theorySubject: Subject = { ...subject, subjectType: "Theory" };
  const query = {
    subject: theorySubject,
    batch,
    division: batch.divisions[0],
    divisionName: "A",
    group: "English Literature",
    isLab: false,
    day: "Mon" as const,
    slot: { start: 480, end: 540 },
    lab3Exists: false,
  };

  assert.equal(isRoomEligible(lab, query), false);
  assert.equal(isRoomEligible(lab, { ...query, allowTheoryInLab: true }), true);
});

const makeSpecialFaculty = (id: string): Faculty => ({
  id,
  name: id,
  shift: "Morning",
  availability: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(
    (day) => ({
      day: day as Faculty["availability"][number]["day"],
      start: "07:00",
      end: "18:00",
    }),
  ),
});

const makeSpecialBatch = (
  divisions: Batch["divisions"],
  id = "special-batch",
): Batch => ({ id, name: "Generic Program", divisions });

const makeSpecialSubject = (
  id: string,
  batchId: string,
  divisionName: string,
  facultyId: string,
  options: { group?: string; isLab?: boolean } = {},
): Subject => ({
  id,
  name: `Course ${id}`,
  subjectType: options.isLab ? "Practical" : "Theory",
  theoryCredits: options.isLab ? 0 : 1,
  practicalCredits: options.isLab ? 1 : 0,
  batchId,
  divisionName,
  subGroup: options.group,
  facultyIds: [facultyId],
  assignments: [
    {
      facultyId,
      divisionName,
      group: options.group || "",
      theory: options.isLab ? 0 : 1,
      practical: options.isLab ? 1 : 0,
    },
  ],
});

const specialRoom = (id: string, type: Room["type"]): Room => ({
  id,
  name: `Room ${id}`,
  type,
});

const specialInput = (
  overrides: Partial<Parameters<typeof generateSpecialDay>[0]> = {},
) => ({
  day: "Mon" as const,
  subjects: [],
  faculties: [],
  rooms: [],
  batches: [],
  sessions: [
    {
      name: "Morning" as const,
      slots: [
        { start: 480, end: 540 },
        { start: 540, end: 600 },
      ],
    },
  ],
  respectRegularShiftWindows: false,
  respectDivisionWindows: true,
  ...overrides,
});

test("special-day blocking all labs drops practical tasks and keeps theory schedulable", () => {
  const batch = makeSpecialBatch([
    { name: "A", shift: "Morning", courses: [] },
  ]);
  const teacher = makeSpecialFaculty("teacher");
  const theory = makeSpecialSubject("theory", batch.id, "A", teacher.id);
  const practical = makeSpecialSubject("practical", batch.id, "A", teacher.id, {
    isLab: true,
  });
  const result = generateSpecialDay(
    specialInput({
      subjects: [theory, practical],
      faculties: [teacher],
      rooms: [
        specialRoom("classroom", "Lecture Room"),
        specialRoom("lab", "Computer Lab"),
      ],
      batches: [batch],
      blockedRoomIds: ["lab"],
      sessions: [{ name: "Morning", slots: [{ start: 480, end: 540 }] }],
    }),
  );

  assert.deepEqual(
    result.entries.map((entry) => entry.subjectId),
    [theory.id],
  );
  assert.equal(result.skipped.length, 0);

  const practicalOnly = generateSpecialDay(
    specialInput({
      subjects: [practical],
      faculties: [teacher],
      rooms: [
        specialRoom("classroom", "Lecture Room"),
        specialRoom("lab", "Computer Lab"),
      ],
      batches: [batch],
      blockedRoomIds: ["lab"],
      sessions: [{ name: "Morning", slots: [{ start: 480, end: 540 }] }],
    }),
  );
  assert.equal(practicalOnly.entries.length, 0);
  assert.equal(practicalOnly.skipped.length, 0);
});

test("lab-first Phase A fills eleven divisions across eight classrooms and three labs", () => {
  const divisions = Array.from({ length: 11 }, (_, index) => ({
    name: `Division ${index + 1}`,
    shift: "Morning" as const,
    courses: [],
  }));
  const batch = makeSpecialBatch(divisions);
  const teachers = Array.from({ length: 13 }, (_, index) =>
    makeSpecialFaculty(`teacher-${index + 1}`),
  );
  const subjects = divisions.flatMap((division, index) => {
    const subject = makeSpecialSubject(
      `theory-${index + 1}`,
      batch.id,
      division.name,
      teachers[index]!.id,
    );
    return index < 3
      ? [
          subject,
          makeSpecialSubject(
            `practical-${index + 1}`,
            batch.id,
            division.name,
            teachers[index]!.id,
            { isLab: true },
          ),
        ]
      : [subject];
  });
  const result = generateSpecialDay(
    specialInput({
      subjects,
      faculties: teachers,
      rooms: [
        ...Array.from({ length: 8 }, (_, index) =>
          specialRoom(`classroom-${index + 1}`, "Lecture Room"),
        ),
        ...Array.from({ length: 3 }, (_, index) =>
          specialRoom(`lab-${index + 1}`, "Computer Lab"),
        ),
      ],
      batches: [batch],
      sessions: [{ name: "Morning", slots: [{ start: 480, end: 540 }] }],
    }),
  );

  assert.equal(result.entries.length, 11);
  assert.equal(result.skipped.length, 0);
  assert.equal(result.entries.filter((entry) => entry.isLab).length, 3);
  assert.equal(new Set(result.entries.map((entry) => entry.roomId)).size, 11);
  assert.equal(
    new Set(result.entries.map((entry) => entry.facultyId)).size,
    11,
  );
});

test("division off-days and per-day start/end limits suppress tasks, not unfilled diagnostics", () => {
  const batch = makeSpecialBatch([
    { name: "Off", shift: "Morning", courses: [], offDays: ["Mon"] },
    { name: "Early End", shift: "Morning", courses: [], maxEndTime: "09:00" },
    {
      name: "Late Start",
      shift: "Morning",
      courses: [],
      dayStartSlots: { Mon: 1 },
    },
  ]);
  const teachers = ["off-teacher", "early-teacher", "late-teacher"].map(
    makeSpecialFaculty,
  );
  const subjects = [
    makeSpecialSubject("off-subject", batch.id, "Off", teachers[0]!.id),
    makeSpecialSubject("early-subject", batch.id, "Early End", teachers[1]!.id),
    makeSpecialSubject("late-subject", batch.id, "Late Start", teachers[2]!.id),
  ];
  const result = generateSpecialDay(
    specialInput({
      subjects,
      faculties: teachers,
      rooms: ["r1", "r2", "r3"].map((id) => specialRoom(id, "Lecture Room")),
      batches: [batch],
    }),
  );

  assert.deepEqual(
    new Set(result.entries.map((entry) => entry.divisionName)),
    new Set(["Early End", "Late Start"]),
  );
  assert.equal(
    result.entries.find((entry) => entry.divisionName === "Early End")?.start,
    "08:00",
  );
  assert.equal(
    result.entries.find((entry) => entry.divisionName === "Late Start")?.start,
    "09:00",
  );
  assert.equal(result.skipped.length, 0);
});

test("division-window override permits off-day and configured-time slots", () => {
  const batch = makeSpecialBatch([
    {
      name: "A",
      shift: "Morning",
      courses: [],
      offDays: ["Mon"],
      maxEndTime: "09:00",
    },
  ]);
  const teacher = makeSpecialFaculty("teacher");
  const result = generateSpecialDay(
    specialInput({
      subjects: [makeSpecialSubject("subject", batch.id, "A", teacher.id)],
      faculties: [teacher],
      rooms: [specialRoom("room", "Lecture Room")],
      batches: [batch],
      respectDivisionWindows: false,
      sessions: [{ name: "Morning", slots: [{ start: 540, end: 600 }] }],
    }),
  );

  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0]?.start, "09:00");
  assert.equal(result.skipped.length, 0);
});

test("group-only divisions receive a regular subgroup when parallel scheduling is off", () => {
  const batch = makeSpecialBatch([
    { name: "A", shift: "Morning", courses: ["Language A"] },
  ]);
  const teacher = makeSpecialFaculty("teacher");
  const result = generateSpecialDay(
    specialInput({
      subjects: [
        makeSpecialSubject("group-subject", batch.id, "A", teacher.id, {
          group: "Language A",
        }),
      ],
      faculties: [teacher],
      rooms: [specialRoom("room", "Lecture Room")],
      batches: [batch],
      bifurcateGroups: false,
      sessions: [{ name: "Morning", slots: [{ start: 480, end: 540 }] }],
    }),
  );

  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0]?.subGroup, "Language A");
  assert.equal(result.skipped.length, 0);
});

test("phase A gives every division one room before parallel groups can consume another", () => {
  const batch = makeSpecialBatch([
    { name: "Groups", shift: "Morning", courses: ["Group A", "Group B"] },
    { name: "Whole", shift: "Morning", courses: [] },
  ]);
  const teachers = ["group-a-teacher", "group-b-teacher", "whole-teacher"].map(
    makeSpecialFaculty,
  );
  const result = generateSpecialDay(
    specialInput({
      subjects: [
        makeSpecialSubject("group-a", batch.id, "Groups", teachers[0]!.id, {
          group: "Group A",
        }),
        makeSpecialSubject("group-b", batch.id, "Groups", teachers[1]!.id, {
          group: "Group B",
        }),
        makeSpecialSubject("whole", batch.id, "Whole", teachers[2]!.id),
      ],
      faculties: teachers,
      rooms: [
        specialRoom("room-a", "Lecture Room"),
        specialRoom("room-b", "Lecture Room"),
      ],
      batches: [batch],
      bifurcateGroups: true,
      sessions: [{ name: "Morning", slots: [{ start: 480, end: 540 }] }],
    }),
  );

  assert.equal(result.entries.length, 2);
  assert.deepEqual(
    new Set(result.entries.map((entry) => entry.divisionName)),
    new Set(["Groups", "Whole"]),
  );
});

test("theory uses a free lab as a room only when enabled and never displaces an existing placement", () => {
  const batch = makeSpecialBatch([
    { name: "A", shift: "Morning", courses: [] },
    { name: "B", shift: "Morning", courses: [] },
  ]);
  const teachers = [
    makeSpecialFaculty("teacher-a"),
    makeSpecialFaculty("teacher-b"),
  ];
  const subjects = [
    makeSpecialSubject("subject-a", batch.id, "A", teachers[0]!.id),
    makeSpecialSubject("subject-b", batch.id, "B", teachers[1]!.id),
  ];
  const result = generateSpecialDay(
    specialInput({
      subjects,
      faculties: teachers,
      rooms: [
        specialRoom("classroom", "Lecture Room"),
        specialRoom("lab", "Computer Lab"),
      ],
      batches: [batch],
      sessions: [{ name: "Morning", slots: [{ start: 480, end: 540 }] }],
    }),
  );

  assert.equal(result.entries.length, 2);
  const labRoom = result.entries.find((entry) => entry.roomId === "lab");
  assert.ok(labRoom);
  assert.equal(labRoom?.isLab, false);
  assert.equal(result.entryMeta[labRoom!.id]?.note, "Lab as Room");

  const withoutFallback = generateSpecialDay(
    specialInput({
      subjects,
      faculties: teachers,
      rooms: [
        specialRoom("classroom", "Lecture Room"),
        specialRoom("lab", "Computer Lab"),
      ],
      batches: [batch],
      allowTheoryInFreeLabs: false,
      sessions: [{ name: "Morning", slots: [{ start: 480, end: 540 }] }],
    }),
  );
  assert.match(
    withoutFallback.skipped[0]?.reason || "",
    /1\/1 classrooms busy; 1 labs free/,
  );
  assert.match(
    withoutFallback.skipped[0]?.reason || "",
    /enable Theory in Free Labs/,
  );
});

test("Special Day OFF and Custom faculty windows always gate placements", () => {
  const batch = makeSpecialBatch([
    { name: "A", shift: "Morning", courses: [] },
  ]);
  const teacher = makeSpecialFaculty("teacher");
  const input = specialInput({
    subjects: [makeSpecialSubject("subject", batch.id, "A", teacher.id)],
    faculties: [teacher],
    rooms: [specialRoom("room", "Lecture Room")],
    batches: [batch],
    sessions: [{ name: "Morning", slots: [{ start: 480, end: 540 }] }],
  });

  const off = generateSpecialDay({
    ...input,
    facultySchedule: { [teacher.id]: { mode: "off" } },
  });
  const customMiss = generateSpecialDay({
    ...input,
    facultySchedule: {
      [teacher.id]: { mode: "custom", start: "09:00", end: "10:00" },
    },
  });
  const customHit = generateSpecialDay({
    ...input,
    facultySchedule: {
      [teacher.id]: { mode: "custom", start: "08:00", end: "09:00" },
    },
  });

  assert.equal(off.entries.length, 0);
  assert.equal(customMiss.entries.length, 0);
  assert.equal(customHit.entries.length, 1);
});

test("daily faculty cap is dynamic and diagnostics identify the cap", () => {
  const batch = makeSpecialBatch([
    { name: "A", shift: "Morning", courses: [] },
  ]);
  const teacher = makeSpecialFaculty("teacher");
  const result = generateSpecialDay(
    specialInput({
      subjects: [
        makeSpecialSubject("subject-a", batch.id, "A", teacher.id),
        makeSpecialSubject("subject-b", batch.id, "A", teacher.id),
      ],
      faculties: [teacher],
      rooms: [
        specialRoom("room-a", "Lecture Room"),
        specialRoom("room-b", "Lecture Room"),
      ],
      batches: [batch],
      maxPerFaculty: 1,
    }),
  );

  assert.equal(result.entries.length, 1);
  assert.match(result.skipped[0]?.reason || "", /daily cap reached/i);
  assert.match(result.skipped[0]?.reason || "", /1-lecture limit/i);
});

test("regular shift windows restrict faculty and division sessions only when enabled", () => {
  const batch = makeSpecialBatch([
    { name: "A", shift: "Morning", courses: [] },
  ]);
  const teacher = makeSpecialFaculty("teacher");
  teacher.availability = [{ day: "Mon", start: "08:00", end: "09:00" }];
  const subjects = [
    makeSpecialSubject("morning-subject", batch.id, "A", teacher.id),
    makeSpecialSubject("afternoon-subject", batch.id, "A", teacher.id),
  ];
  const shared = {
    subjects,
    faculties: [teacher],
    rooms: [
      specialRoom("room-a", "Lecture Room"),
      specialRoom("room-b", "Lecture Room"),
    ],
    batches: [batch],
    sessions: [
      { name: "Morning" as const, slots: [{ start: 480, end: 540 }] },
      { name: "Afternoon" as const, slots: [{ start: 780, end: 840 }] },
    ],
  };
  const respected = generateSpecialDay(
    specialInput({ ...shared, respectRegularShiftWindows: true }),
  );
  const crossShift = generateSpecialDay(
    specialInput({ ...shared, respectRegularShiftWindows: false }),
  );

  assert.equal(respected.entries.length, 1);
  assert.equal(crossShift.entries.length, 2);
});

test("General Proxy dynamically balances free teachers across divisions", () => {
  const batch = makeSpecialBatch([
    { name: "A", shift: "Morning", courses: [] },
    { name: "B", shift: "Morning", courses: [] },
  ]);
  const assignedA = makeSpecialFaculty("assigned-a");
  const assignedB = makeSpecialFaculty("assigned-b");
  const proxyTeachers = [
    makeSpecialFaculty("proxy-a"),
    makeSpecialFaculty("proxy-b"),
  ];
  const result = generateSpecialDay(
    specialInput({
      subjects: [
        makeSpecialSubject("subject-a", batch.id, "A", assignedA.id),
        makeSpecialSubject("subject-b", batch.id, "B", assignedB.id),
      ],
      faculties: [assignedA, assignedB, ...proxyTeachers],
      rooms: [
        specialRoom("room-a", "Lecture Room"),
        specialRoom("room-b", "Lecture Room"),
      ],
      batches: [batch],
      facultySchedule: {
        [assignedA.id]: { mode: "off" },
        [assignedB.id]: { mode: "off" },
      },
      allowGeneralProxy: true,
      sessions: [{ name: "Morning", slots: [{ start: 480, end: 540 }] }],
    }),
  );

  assert.equal(result.entries.length, 2);
  assert.equal(new Set(result.entries.map((entry) => entry.facultyId)).size, 2);
  assert.deepEqual(
    result.entries.map((entry) => entry.subjectId),
    ["__GENERAL_PROXY__", "__GENERAL_PROXY__"],
  );
});

test("clubbing labels the shared same-shift class when the second division has no usable teacher or room", () => {
  const batch = makeSpecialBatch([
    { name: "A", shift: "Morning", courses: [] },
    { name: "B", shift: "Morning", courses: [] },
  ]);
  const teachers = [
    makeSpecialFaculty("teacher-a"),
    makeSpecialFaculty("teacher-b"),
  ];
  const result = generateSpecialDay(
    specialInput({
      subjects: [
        makeSpecialSubject("subject-a", batch.id, "A", teachers[0]!.id),
        makeSpecialSubject("subject-b", batch.id, "B", teachers[1]!.id),
      ],
      faculties: teachers,
      rooms: [specialRoom("room", "Lecture Room")],
      batches: [batch],
      facultySchedule: { [teachers[1]!.id]: { mode: "off" } },
      allowClubbing: true,
      sessions: [{ name: "Morning", slots: [{ start: 480, end: 540 }] }],
    }),
  );

  assert.equal(result.entries.length, 2);
  const clubbed = result.entries.find(
    (entry) => result.entryMeta[entry.id]?.tag === "Clubbed",
  );
  assert.ok(clubbed);
  assert.match(
    result.entryMeta[clubbed!.id]?.note || "",
    /Clubbed with A.*verify seating capacity/,
  );
});

test("unsupervised self-study uses the shared sentinel only when enabled and no teacher is free", () => {
  const batch = makeSpecialBatch([
    { name: "A", shift: "Morning", courses: [] },
  ]);
  const teacher = makeSpecialFaculty("teacher");
  const practical = makeSpecialSubject("practical", batch.id, "A", teacher.id, {
    isLab: true,
  });
  const result = generateSpecialDay(
    specialInput({
      subjects: [practical],
      faculties: [teacher],
      rooms: [specialRoom("lab", "Computer Lab")],
      batches: [batch],
      facultySchedule: { [teacher.id]: { mode: "off" } },
      allowUnsupervisedLab: true,
      sessions: [{ name: "Morning", slots: [{ start: 480, end: 540 }] }],
    }),
  );

  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0]?.facultyId, UNSUPERVISED_FACULTY_ID);
  assert.equal(
    result.entryMeta[result.entries[0]!.id]?.tag,
    "Unsupervised Lab",
  );
});

test("respecting shift windows blocks cross-shift faculty while unchecked allows the configured event slot", () => {
  const batch = makeSpecialBatch([
    { name: "Afternoon Division", shift: "Afternoon", courses: [] },
  ]);
  const teacher = makeSpecialFaculty("morning-teacher");
  teacher.shift = "Morning";
  teacher.availability = [{ day: "Mon", start: "07:00", end: "18:00" }];
  const config = {
    subjects: [
      makeSpecialSubject(
        "shift-subject",
        batch.id,
        "Afternoon Division",
        teacher.id,
      ),
    ],
    faculties: [teacher],
    rooms: [specialRoom("room", "Lecture Room")],
    batches: [batch],
    sessions: [
      { name: "Morning" as const, slots: [{ start: 480, end: 540 }] },
      { name: "Afternoon" as const, slots: [{ start: 780, end: 840 }] },
    ],
  };
  const respected = generateSpecialDay(
    specialInput({ ...config, respectRegularShiftWindows: true }),
  );
  const crossShift = generateSpecialDay(
    specialInput({ ...config, respectRegularShiftWindows: false }),
  );

  assert.equal(respected.entries.length, 0);
  assert.equal(crossShift.entries.length, 1);
  assert.equal(crossShift.entries[0]?.start, "08:00");
});

test("room allocation avoids assigning one classroom to two simultaneous lectures", () => {
  const rooms: Room[] = [
    { id: "room-a", name: "Room A", type: "Lecture Room" },
    { id: "room-b", name: "Room B", type: "Lecture Room" },
  ];
  const entries: TimetableEntry[] = ["batch-1", "batch-2"].map(
    (batchId, index) => ({
      id: `lecture-${index + 1}`,
      day: "Mon",
      start: "08:00",
      end: "09:00",
      subjectId: subject.id,
      facultyId: `faculty-${index + 1}`,
      roomId: "",
      batchId,
      isLab: false,
    }),
  );

  const allocated = applyRoomAllocation(
    entries,
    rooms,
    [],
    DEFAULT_SCHEDULING_OPTIONS,
  );

  assert.notEqual(allocated[0]?.roomId, allocated[1]?.roomId);
  assert.equal(
    allocated.every((entry) => !entry.conflict),
    true,
  );
});

test("room allocation reports a conflict when no second classroom is available", () => {
  const rooms: Room[] = [
    { id: "room-a", name: "Room A", type: "Lecture Room" },
  ];
  const entries: TimetableEntry[] = ["batch-1", "batch-2"].map(
    (batchId, index) => ({
      id: `lecture-${index + 1}`,
      day: "Mon",
      start: "08:00",
      end: "09:00",
      subjectId: subject.id,
      facultyId: `faculty-${index + 1}`,
      roomId: "",
      batchId,
      isLab: false,
    }),
  );

  const allocated = applyRoomAllocation(
    entries,
    rooms,
    [],
    DEFAULT_SCHEDULING_OPTIONS,
  );

  assert.equal(allocated.filter((entry) => !entry.conflict).length, 1);
  assert.match(
    allocated.find((entry) => entry.conflict)?.conflict || "",
    /No eligible classroom/,
  );
});

test("weekly scheduling can use Sunday when it is configured as a working day", () => {
  const sundayFaculty: Faculty = {
    ...faculty,
    availability: [{ day: "Sun", start: "08:00", end: "12:00" }],
  };
  const sundaySubject = {
    ...subject,
    theoryCredits: 1,
    assignments: subject.assignments?.map((assignment) => ({
      ...assignment,
      theory: 1,
    })),
  };
  const result = generateTimetable({
    subjects: [sundaySubject],
    faculties: [sundayFaculty],
    rooms: [room],
    batches: [batch],
    config: { ...config, workingDays: ["Sun"] },
  });

  assert.equal(result.entries.length, sundaySubject.theoryCredits);
  assert.equal(
    result.entries.every((entry) => entry.day === "Sun"),
    true,
  );
  assert.equal(result.unscheduled.length, 0);
});

test("room allocation excludes rooms smaller than a division's enrolled strength", () => {
  const capacityBatch: Batch = {
    ...batch,
    divisions: [{ ...batch.divisions[0]!, studentCount: 35 }],
  };
  const entries: TimetableEntry[] = [
    {
      id: "capacity-lecture",
      day: "Mon",
      start: "08:00",
      end: "09:00",
      subjectId: subject.id,
      facultyId: faculty.id,
      roomId: "",
      batchId: batch.id,
      divisionName: "A",
      isLab: false,
    },
  ];
  const result = applyRoomAllocation(
    entries,
    [
      { id: "small", name: "Small Room", type: "Lecture Room", capacity: 30 },
      { id: "large", name: "Large Room", type: "Lecture Room", capacity: 40 },
    ],
    [capacityBatch],
    DEFAULT_SCHEDULING_OPTIONS,
  );

  assert.equal(result[0]?.roomId, "large");
  assert.equal(result[0]?.conflict, undefined);
});

test("room allocation reports a conflict if no room meets the declared strength", () => {
  const capacityBatch: Batch = {
    ...batch,
    divisions: [{ ...batch.divisions[0]!, studentCount: 45 }],
  };
  const result = applyRoomAllocation(
    [
      {
        id: "capacity-lecture",
        day: "Mon",
        start: "08:00",
        end: "09:00",
        subjectId: subject.id,
        facultyId: faculty.id,
        roomId: "",
        batchId: batch.id,
        divisionName: "A",
        isLab: false,
      },
    ],
    [{ id: "small", name: "Small Room", type: "Lecture Room", capacity: 30 }],
    [capacityBatch],
    DEFAULT_SCHEDULING_OPTIONS,
  );

  assert.match(result[0]?.conflict || "", /No eligible classroom/);
});

test("manual placement validation reports an occupied faculty and room", () => {
  const data: EngineData = {
    subjects: [subject],
    faculties: [faculty],
    rooms: [room],
    batches: [batch],
  };
  const existing: TimetableEntry = {
    id: "existing-entry",
    day: "Mon",
    start: "08:00",
    end: "09:00",
    subjectId: subject.id,
    facultyId: faculty.id,
    roomId: room.id,
    batchId: batch.id,
    divisionName: "A",
    subGroup: "English Literature",
    isLab: false,
  };
  const draft: Draft = {
    subjectId: subject.id,
    facultyId: faculty.id,
    batchId: batch.id,
    divisionName: "A",
    subGroup: "English Literature",
    roomId: room.id,
    isLab: false,
  };

  const checks = validateDraft(data, [existing], draft, {
    day: "Mon",
    start: 480,
    end: 540,
  });

  assert.equal(
    checks.find((check) => check.label === "Faculty")?.state,
    "busy",
  );
  assert.equal(checks.find((check) => check.label === "Room")?.state, "busy");
});
