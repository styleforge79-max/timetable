import test from "node:test";
import assert from "node:assert/strict";
import { omitUndefined } from "./firestoreData";

test("omitUndefined strips optional fields recursively before Firestore writes", () => {
  const date = new Date("2026-12-22T00:00:00.000Z");
  const input = {
    id: "entry-1",
    divisionName: undefined,
    lectures: [
      {
        subjectName: "Math",
        group: undefined,
      },
    ],
    createdAt: date,
  };

  assert.deepEqual(omitUndefined(input), {
    id: "entry-1",
    lectures: [{ subjectName: "Math" }],
    createdAt: date,
  });
});

test("omitUndefined converts undefined array items to null and preserves class instances", () => {
  const date = new Date("2026-12-22T00:00:00.000Z");
  assert.deepEqual(omitUndefined(["a", undefined, { optional: undefined }]), [
    "a",
    null,
    {},
  ]);
  assert.equal(omitUndefined(date), date);
});
