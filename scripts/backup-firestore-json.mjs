import { mkdir, open, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {
  DocumentReference,
  FieldPath,
  GeoPoint,
  Timestamp,
} from "firebase-admin/firestore";
import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

const projectId = process.env.FIREBASE_PROJECT_ID;
if (!projectId) {
  console.error(
    "Set FIREBASE_PROJECT_ID to the project that contains the college data.",
  );
  process.exit(1);
}

const outputArg = process.argv.indexOf("--output-dir");
if (
  outputArg >= 0 &&
  (!process.argv[outputArg + 1] || process.argv[outputArg + 1].startsWith("--"))
) {
  console.error("--output-dir requires a directory path.");
  process.exit(1);
}
const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
const outputDir = path.resolve(
  outputArg >= 0
    ? process.argv[outputArg + 1]
    : path.join(
        os.homedir(),
        "firestore-backups",
        `firestore-${projectId}-${timestamp}`,
      ),
);

function encode(value) {
  if (value instanceof Timestamp)
    return {
      __firestoreType: "timestamp",
      seconds: value.seconds,
      nanoseconds: value.nanoseconds,
    };
  if (value instanceof GeoPoint)
    return {
      __firestoreType: "geopoint",
      latitude: value.latitude,
      longitude: value.longitude,
    };
  if (value instanceof DocumentReference)
    return { __firestoreType: "reference", path: value.path };
  if (Buffer.isBuffer(value) || value instanceof Uint8Array)
    return {
      __firestoreType: "bytes",
      base64: Buffer.from(value).toString("base64"),
    };
  if (Array.isArray(value)) return value.map(encode);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, encode(item)]),
    );
  return value;
}

await mkdir(path.dirname(outputDir), { recursive: true, mode: 0o700 });
await mkdir(outputDir, { recursive: false, mode: 0o700 });
initializeApp({ credential: applicationDefault(), projectId });
const firestore = getFirestore();
const manifest = {
  format: "timetable-firestore-json-v1",
  projectId,
  exportedAt: new Date().toISOString(),
  collections: [],
};
const visitedCollections = new Set();

async function exportCollection(collectionRef) {
  if (visitedCollections.has(collectionRef.path)) return;
  visitedCollections.add(collectionRef.path);

  const filename = `${encodeURIComponent(collectionRef.path)}.json`;
  const file = await open(path.join(outputDir, filename), "wx", 0o600);
  let count = 0;
  let first = true;
  let lastDocument;

  try {
    await file.write("[\n");
    while (true) {
      let query = collectionRef.orderBy(FieldPath.documentId()).limit(400);
      if (lastDocument) query = query.startAfter(lastDocument);
      const page = await query.get();
      if (page.empty) break;

      const records = page.docs.map((document) => ({
        id: document.id,
        path: document.ref.path,
        data: encode(document.data()),
      }));
      const serialized = records
        .map((record) => `  ${JSON.stringify(record)}`)
        .join(",\n");
      if (serialized) {
        await file.write(`${first ? "" : ",\n"}${serialized}`);
        first = false;
      }
      count += records.length;
      lastDocument = page.docs.at(-1);
      if (page.size < 400) break;
    }
    await file.write("\n]\n");
  } finally {
    await file.close();
  }

  manifest.collections.push({
    path: collectionRef.path,
    file: filename,
    documents: count,
  });
  console.log(`${collectionRef.path}: ${count} document(s) saved`);

  // Firestore's REST/client export cannot enumerate nested collections, but the
  // Admin SDK can. Walk them so members and any other subcollections are kept.
  for (const document of await collectionRef.listDocuments()) {
    const nested = await document.listCollections();
    for (const childCollection of nested)
      await exportCollection(childCollection);
  }
}

const rootCollections = (await firestore.listCollections()).sort((a, b) =>
  a.id.localeCompare(b.id),
);
for (const collectionRef of rootCollections)
  await exportCollection(collectionRef);

await writeFile(
  path.join(outputDir, "manifest.json"),
  `${JSON.stringify(manifest, null, 2)}\n`,
  { flag: "wx", mode: 0o600 },
);
console.log(`Read-only backup complete: ${outputDir}`);
console.log(
  "No Firestore documents were modified. Keep this folder private and outside Git.",
);
