import { doc, writeBatch } from "firebase/firestore";
import { db } from "./firebase";
import { omitUndefined } from "./firestoreData";
import type {
  Batch,
  Faculty,
  FacultyScheduleLecture,
  FacultyScheduleShare,
  Room,
  Subject,
  TimetableEntry,
} from "./types";

export async function publishTimetable(input: {
  tenantId: string;
  publishedBy: string;
  timetableId: string;
  sourceType: "generated" | "manual";
  timetableName: string;
  academicYear?: string;
  entries: TimetableEntry[];
  existingShares: FacultyScheduleShare[];
  subjects: Subject[];
  faculties: Faculty[];
  rooms: Room[];
  batches: Batch[];
}) {
  const facultyLectures = new Map<string, FacultyScheduleLecture[]>();
  for (const entry of input.entries) {
    if (!entry.facultyId || entry.facultyId === "__UNSUPERVISED__") continue;
    const lecture: FacultyScheduleLecture = {
      id: entry.id,
      subjectId: entry.subjectId,
      batchId: entry.batchId,
      roomId: entry.roomId,
      day: entry.day,
      start: entry.start,
      end: entry.end,
      subjectName:
        input.subjects.find((item) => item.id === entry.subjectId)?.name ||
        "Scheduled class",
      className:
        input.batches.find((item) => item.id === entry.batchId)?.name ||
        "Class",
      roomName:
        input.rooms.find((item) => item.id === entry.roomId)?.name ||
        "Room not assigned",
      divisionName: entry.divisionName,
      group: entry.subGroup,
      isLab: entry.isLab,
    };
    facultyLectures.set(entry.facultyId, [
      ...(facultyLectures.get(entry.facultyId) || []),
      lecture,
    ]);
  }

  const firestore = db();
  const batch = writeBatch(firestore);
  const updatedAt = new Date().toISOString();
  for (const share of input.existingShares) {
    batch.set(
      doc(firestore, "facultySchedules", share.id),
      omitUndefined({
        timetableId: share.timetableId,
        timetableName: share.timetableName,
        academicYear: share.academicYear || "",
        facultyId: share.facultyId,
        lectures: share.lectures,
        published: false,
        tenantId: input.tenantId,
        updatedAt,
      }),
    );
  }
  for (const faculty of input.faculties) {
    const facultyId = faculty.id;
    const lectures = facultyLectures.get(facultyId) || [];
    const id = `${input.timetableId}__${facultyId}`;
    batch.set(
      doc(firestore, "facultySchedules", id),
      omitUndefined({
        timetableId: input.timetableId,
        timetableName: input.timetableName,
        academicYear: input.academicYear || "",
        facultyId,
        lectures,
        published: true,
        tenantId: input.tenantId,
        updatedAt,
      }),
    );
  }
  batch.set(
    doc(firestore, "timetablePublications", input.tenantId),
    omitUndefined({
      tenantId: input.tenantId,
      timetableId: input.timetableId,
      sourceType: input.sourceType,
      timetableName: input.timetableName,
      academicYear: input.academicYear || "",
      entries: input.entries,
      publishedAt: updatedAt,
      publishedBy: input.publishedBy,
    }),
  );
  await batch.commit();
}
