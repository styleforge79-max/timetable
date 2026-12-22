import assert from "node:assert/strict";
import test from "node:test";

import { applyRoomAllocation } from "./roomAllocation";
import { generateTimetable } from "./scheduler";
import { groupsOverlap, sameScope, scopeLabel } from "./groupScope";
import {
  generateProxy,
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
