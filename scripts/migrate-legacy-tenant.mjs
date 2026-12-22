import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

const collections = [
  "batches",
  "faculties",
  "manualTimetables",
  "proxyTimetables",
  "rooms",
  "settings",
  "specialTimetables",
  "subjects",
  "timetables",
];
const args = new Set(process.argv.slice(2));
const tenantIndex = process.argv.indexOf("--tenant-id");
const tenantId = tenantIndex >= 0 ? process.argv[tenantIndex + 1] : "";
const apply = args.has("--apply");

if (!tenantId || tenantId.startsWith("--")) {
  console.error(
    "Usage: FIREBASE_PROJECT_ID=... npm run migrate:tenant -- --tenant-id <workspace-id> [--apply]",
  );
  process.exit(1);
}

const projectId = process.env.FIREBASE_PROJECT_ID;
if (!projectId) {
  console.error("Set FIREBASE_PROJECT_ID before running this migration.");
  process.exit(1);
}
if (apply && process.env.CONFIRM_FIRESTORE_MIGRATION !== tenantId) {
  console.error(
    "Refusing to apply without confirmation. Set CONFIRM_FIRESTORE_MIGRATION to the exact tenant ID.",
  );
  process.exit(1);
}

initializeApp({ credential: applicationDefault(), projectId });
const firestore = getFirestore();
let totalToMigrate = 0;
let totalAlreadyScoped = 0;
let totalOtherTenant = 0;

for (const collectionName of collections) {
  const snapshot = await firestore.collection(collectionName).get();
  const toMigrate = [];
  let alreadyScoped = 0;
  let otherTenant = 0;

  for (const record of snapshot.docs) {
    const existingTenantId = record.get("tenantId");
    if (existingTenantId === undefined) toMigrate.push(record.ref);
    else if (existingTenantId === tenantId) alreadyScoped++;
    else otherTenant++;
  }

  console.log(
    `${collectionName}: ${toMigrate.length} unscoped, ${alreadyScoped} already in target workspace, ${otherTenant} assigned elsewhere`,
  );
  totalToMigrate += toMigrate.length;
  totalAlreadyScoped += alreadyScoped;
  totalOtherTenant += otherTenant;

  if (apply) {
    for (let offset = 0; offset < toMigrate.length; offset += 400) {
      const batch = firestore.batch();
      for (const ref of toMigrate.slice(offset, offset + 400))
        batch.update(ref, { tenantId });
      await batch.commit();
    }
  }
}

console.log(
  `${apply ? "Applied" : "Dry run"}: ${totalToMigrate} records ${apply ? "assigned" : "would be assigned"} to ${tenantId}; ${totalAlreadyScoped} already scoped; ${totalOtherTenant} records belonging to other workspaces were left untouched.`,
);
if (!apply)
  console.log(
    "No writes were made. Back up Firestore, review this output, then rerun with --apply and CONFIRM_FIRESTORE_MIGRATION=<exact-tenant-id>.",
  );
