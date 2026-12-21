import { useEffect, useState, useCallback } from "react";
import { isFirebaseConfigured } from "./firebase";
import { subscribe, createDoc, updateDocById, deleteDocById } from "./firestore";
import { localList, localCreate, localUpdate, localDelete, localSubscribe } from "./localStore";

export function useCollection<T extends { id: string }>(name: string) {
  const [items, setItems] = useState<T[]>([]);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (isFirebaseConfigured()) {
      const unsub = subscribe<T>(name, (its) => { setItems(its); setReady(true); });
      return () => unsub();
    } else {
      const load = () => { setItems(localList<T>(name)); setReady(true); };
      load();
      const unsub = localSubscribe(name, load);
      return unsub;
    }
  }, [name]);

  const add = useCallback(async (data: Omit<T, "id">) => {
    if (isFirebaseConfigured()) await createDoc(name, data as object);
    else localCreate(name, data as T);
  }, [name]);

  const update = useCallback(async (id: string, patch: Partial<T>) => {
    if (isFirebaseConfigured()) await updateDocById(name, id, patch as Record<string, unknown>);
    else localUpdate<T>(name, id, patch);
  }, [name]);

  const remove = useCallback(async (id: string) => {
    if (isFirebaseConfigured()) await deleteDocById(name, id);
    else localDelete(name, id);
  }, [name]);

  return { items, ready, add, update, remove };
}
