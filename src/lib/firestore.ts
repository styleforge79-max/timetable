import {
  collection, doc, addDoc, updateDoc, deleteDoc, getDocs, onSnapshot,
  query, orderBy, setDoc, type QuerySnapshot, type DocumentData,
} from "firebase/firestore";
import { db } from "./firebase";

export function colRef(name: string) {
  return collection(db(), name);
}

export async function listAll<T>(name: string): Promise<T[]> {
  const snap = await getDocs(colRef(name));
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as object) }) as T);
}

export function subscribe<T>(name: string, cb: (items: T[]) => void) {
  return onSnapshot(colRef(name), (snap: QuerySnapshot<DocumentData>) => {
    cb(snap.docs.map((d) => ({ id: d.id, ...(d.data() as object) }) as T));
  });
}

/** Firestore rejects `undefined` field values — strip them recursively. */
export function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => stripUndefined(v)) as unknown as T;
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

export async function createDoc<T extends object>(name: string, data: T) {
  const ref = await addDoc(colRef(name), stripUndefined(data) as object);
  return ref.id;
}

export async function updateDocById(name: string, id: string, data: Partial<Record<string, unknown>>) {
  await updateDoc(doc(db(), name, id), stripUndefined(data));
}

export async function deleteDocById(name: string, id: string) {
  await deleteDoc(doc(db(), name, id));
}

export async function upsertDoc(name: string, id: string, data: Record<string, unknown>) {
  await setDoc(doc(db(), name, id), stripUndefined(data), { merge: true });
}


export { orderBy, query };
