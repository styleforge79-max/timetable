export type RoomType = "Lecture Room" | "Computer Lab";

export type TimingMode = "auto" | "manual";
export type ShiftSlotType = "Morning" | "Afternoon";

export interface CustomSlot {
  id: string;
  start: string; // "HH:MM" (24-hr)
  end: string;   // "HH:MM" (24-hr)
  shifts: ShiftSlotType[];
}

export interface Room {
  id: string;
  name: string;
  type: RoomType;
  capacity?: number;
  // Eligibility filters — an empty/undefined list means "no restriction".
  allowedDepartments?: string[];
  allowedCourses?: string[];
  allowedPrograms?: string[];
  allowedSemesters?: string[];
  /** Legacy free-text division names — still honoured for backward compatibility. */
  allowedDivisions?: string[];
  /** Structured class eligibility: `${batchId}::${divisionName}` keys. */
  allowedClassKeys?: string[];
  /** When true the room is eligible for every class/batch (subject to other rules). */
  allowAllClasses?: boolean;
  allowedSubjectIds?: string[];

  availableDays?: Day[];       // undefined/empty = all working days
  availableStart?: string;     // "HH:MM" — undefined = whole day
  availableEnd?: string;
  priority?: number;           // higher = preferred
}

export interface Division {
  name: string;             // e.g. "Div-A"
  shift: ShiftType;         // Morning or Afternoon
  courses: string[];        // e.g. ["Normal BCA", "BCA/AI"]
  roomId?: string;          // optional fixed/home room (PREFERRED by default)
  /** When true the assigned classroom is REQUIRED — no other room may be used. */
  roomRequired?: boolean;
  /** Optional 0-based starting lecture index for all days (0/omitted = 1st lecture, 1 = 2nd lecture, etc.). */
  startSlotIndex?: number;
  /** Optional per-day 0-based starting lecture index override (e.g. { Sat: 0 }). */
  dayStartSlots?: Partial<Record<Day, number>>;
  /** Optional division-specific off days (e.g. ["Sat"] for Mon–Fri divisions). */
  offDays?: Day[];
  /** Optional division end-time cut-off in "HH:MM" (e.g. "12:30" for TY-A/B, "13:30" for TY-C/D). */
  maxEndTime?: string;
}

export interface Batch {
  id: string;
  name: string;              // e.g. SYBCA
  divisions: Division[];     // structured divisions
  subGroups?: string[];      // legacy, retained for backward compat
}

export type SubjectType = "Theory" | "Practical" | "Both";
/** -1 = Off (no slot preference), 0/undefined = Auto (by credits), 1 = High (early), 2 = Medium, 3 = Low (late) */
export type SubjectPriority = -1 | 0 | 1 | 2 | 3;

/** One admin-entered workload row: faculty × division × academic group. */
export interface SubjectAssignment {
  facultyId: string;
  divisionName: string;  // "" = whole batch
  group: string;         // "" = Entire Division, else "AI" / "Normal" / custom
  theory: number;        // theory lectures per week for this row
  practical: number;     // practical lectures per week for this row
}

export interface Subject {
  id: string;
  code?: string;
  name: string;
  subjectType?: SubjectType;
  priority?: SubjectPriority; // -1 = Off, 0/undefined = Auto, 1 = High (early), 2 = Medium, 3 = Low (late)
  theoryCredits: number;    // T: number of Lecture Room slots per week
  practicalCredits: number; // P: number of Computer Lab slots per week
  batchId: string;
  divisionName?: string;    // optional: scope subject to a specific division
  subGroup?: string;        // course/specialization (e.g. "BCA/AI")
  semester?: string;
  department?: string;
  program?: string;
  assignments?: SubjectAssignment[]; // source of truth when present
  facultyIds: string[];     // derived from assignments (kept for filters/back-compat)
  facultyLoads?: Record<string, number>; // legacy explicit lectures per faculty
  parallelWithId?: string;
}

export type ShiftType = "Morning" | "Afternoon" | "Visiting";

export interface FacultyAvailabilityWindow {
  day: Day;
  start: string; // "HH:MM"
  end: string;
}

/** A leave block — single day (from === to) or a date range. */
export interface LeavePeriod {
  id: string;
  from: string;   // ISO yyyy-mm-dd
  to: string;     // ISO yyyy-mm-dd
  kind: "Planned" | "Emergency";
  reason?: string;
}

export interface Faculty {
  id: string;
  name: string;
  /** Timetable colour (hex, e.g. "#6366f1"). Admin-selectable; stable default when unset. */
  color?: string;
  shift: ShiftType;
  maxCredits?: number;        // primary weekly cap
  maxPerDay?: number;         // daily lecture limit
  afternoonCredits?: number;  // additional afternoon cap when extraAfternoon=true
  extraAfternoon?: boolean;   // Morning faculty allowed to teach in afternoon
  availability: FacultyAvailabilityWindow[];
  unavailableDates?: string[]; // ISO date list for absence
  leaves?: LeavePeriod[];
}

export type Day = "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat" | "Sun";
/** Working-day axis used by the scheduler and every timetable grid. */
export const DAYS: Day[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** Every calendar day — only used by the Special Day workflow (Sunday events). */
export const ALL_DAYS: Day[] = [...DAYS, "Sun"];

export interface TimetableEntry {
  id: string;
  day: Day;
  start: string; // HH:MM
  end: string;
  subjectId: string;
  facultyId: string;
  roomId: string;
  batchId: string;
  divisionName?: string;
  subGroup?: string;
  isLab: boolean;
  conflict?: string;
  /** Room originally preferred (division's assigned classroom) when reallocated. */
  preferredRoomId?: string;
  /** True when the room differs from the division's assigned classroom. */
  temporaryRoom?: boolean;
}

/** Advanced (opt-in) room allocation options. All default OFF. */
export interface SchedulingOptions {
  dynamicClassroom: boolean;   // Option A
  theoryInEmptyLabs: boolean;  // Option B
  smartRoomPreference: boolean; // Option D
}

export const DEFAULT_SCHEDULING_OPTIONS: SchedulingOptions = {
  dynamicClassroom: false,
  theoryInEmptyLabs: false,
  smartRoomPreference: false,
};

/** Per-shift timing configuration set by the admin. */
export interface ShiftTiming {
  startTime: string;      // "08:00"
  lectures: number;       // lectures per day
  lectureDuration: number; // minutes
  breakStart: string;     // short break / lunch start ("" = none)
  breakDuration: number;  // minutes
}

/** Day-wise student lecture targets. min/max of 0 means "no limit". */
export interface DayLectureLimit {
  min: number;
  max: number;
}

export interface Settings {
  id: string;
  timingMode?: TimingMode;
  recessStart: string; // global block, "" = none
  recessEnd: string;
  morning: ShiftTiming;
  afternoon: ShiftTiming;
  customSlots?: CustomSlot[];
  workingDays: Day[];
  saturdayEnd: string; // half-day cutoff, "" = full day
  /** Per-day min/max lectures for a class/division (student side). */
  dayLimits?: Partial<Record<Day, DayLectureLimit>>;
}

export const DEFAULT_SETTINGS: Omit<Settings, "id"> = {
  timingMode: "auto",
  recessStart: "",
  recessEnd: "",
  morning: { startTime: "08:00", lectures: 6, lectureDuration: 60, breakStart: "10:00", breakDuration: 15 },
  afternoon: { startTime: "12:00", lectures: 6, lectureDuration: 60, breakStart: "14:30", breakDuration: 30 },
  customSlots: [],
  workingDays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  saturdayEnd: "12:00",
  dayLimits: {},
};

export interface SavedTimetable {
  id: string;
  name?: string;
  collegeName?: string;
  academicYear?: string;
  entries: TimetableEntry[];
  createdAt?: string;
  updatedAt?: string;
}

/** A saved substitute (emergency) plan for one or more specific dates. */
export interface SubstitutePlan {
  id: string;
  dates: string[];             // ISO dates covered
  absentFacultyIds: string[];
  changes: SubstituteChangeRecord[];
  createdAt?: string;
}

export interface SubstituteChangeRecord {
  entryId: string;
  date: string;
  day: Day;
  time: string;                 // "10:00–11:00"
  subjectName: string;
  divisionLabel: string;
  originalFacultyName: string;
  substituteFacultyId?: string;
  substituteFacultyName?: string;
  originalRoomName: string;
  newRoomName: string;
  newTime?: string;
  status: "Substituted" | "Cancelled";
  reason: string;
  suggestion: string;
}

export interface ManualTimetable {
  id: string;
  name: string;
  collegeName?: string;
  academicYear?: string;
  entries: TimetableEntry[];
  createdAt?: string;
  updatedAt?: string;
}

export type ProxyStatus = "Unchanged" | "Substituted" | "Unresolved";

export interface ProxyChange {
  entryId: string;
  status: ProxyStatus;
  originalFacultyId: string;
  substituteFacultyId?: string;
  reasons?: string[];
  suggestions?: string[];
}

export interface ProxyTimetable {
  id: string;
  name: string;
  manualId: string;
  manualName?: string;
  day?: Day | "";
  absentFacultyIds: string[];
  entries: TimetableEntry[];
  changes: ProxyChange[];
  createdAt?: string;
  updatedAt?: string;
}
