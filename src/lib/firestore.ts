import {
  collection,
  doc,
  addDoc,
  updateDoc,
  deleteDoc,
  getDocs,
  getDoc,
  onSnapshot,
  query,
  where,
  documentId,
  orderBy,
  setDoc,
  type QuerySnapshot,
  type DocumentData,
} from "firebase/firestore";
import { db } from "./firebase";

export function colRef(name: string) {
  return collection(db(), name);
}

export async function listAll<T>(name: string, tenantId: string): Promise<T[]> {
  const snap = await getDocs(
    query(colRef(name), where("tenantId", "==", tenantId)),
  );
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as object) }) as T);
}

export function subscribe<T>(
  name: string,
  tenantId: string,
  cb: (items: T[]) => void,
  onError?: (error: Error) => void,
  facultyId?: string,
) {
  const filters = [where("tenantId", "==", tenantId)];
  if (facultyId && name === "faculties")
    filters.push(where(documentId(), "==", facultyId));
  if (
    facultyId &&
    [
      "facultySchedules",
      "facultyLeaveRequests",
      "facultyProxySchedules",
      "facultyAssignmentPreferences",
    ].includes(name)
  )
    filters.push(where("facultyId", "==", facultyId));
  if (facultyId && name === "facultyProxySchedules")
    filters.push(where("published", "==", true));
  const tenantQuery = query(colRef(name), ...filters);
  return onSnapshot(
    tenantQuery,
    (snap: QuerySnapshot<DocumentData>) => {
      cb(snap.docs.map((d) => ({ id: d.id, ...(d.data() as object) }) as T));
    },
    onError,
  );
}

/** Firestore rejects `undefined` field values — strip them recursively. */
export function stripUndefined<T>(value: T): T {
  if (Array.isArray(value))
    return value.map((v) => stripUndefined(v)) as unknown as T;
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      out[k] = stripUndefined(v);
    }
    return out as T;
  }
  return value;
}

export async function createDoc<T extends object>(
  name: string,
  tenantId: string,
  data: T,
  id?: string,
) {
  const record = stripUndefined({ ...data, tenantId }) as object;
  if (id) {
    await setDoc(doc(db(), name, id), record);
    return id;
  }
  const ref = await addDoc(colRef(name), record);
  return ref.id;
}

export async function updateDocById(
  name: string,
  tenantId: string,
  id: string,
  data: Partial<Record<string, unknown>>,
) {
  await updateDoc(doc(db(), name, id), stripUndefined({ ...data, tenantId }));
}

export async function deleteDocById(
  name: string,
  tenantId: string,
  id: string,
) {
  const ref = doc(db(), name, id);
  const existing = await getDoc(ref);
  if (!existing.exists() || existing.data().tenantId !== tenantId)
    throw new Error("Record not found in this institution workspace.");
  await deleteDoc(ref);
}

export async function upsertDoc(
  name: string,
  tenantId: string,
  id: string,
  data: Record<string, unknown>,
) {
  await setDoc(doc(db(), name, id), stripUndefined({ ...data, tenantId }), {
    merge: true,
  });
}

export { orderBy, query };
