import { useCallback, useRef } from "react";
import { useCollection } from "./useCollection";

// Generic helper for a "single document" collection — keeps the first item
// and exposes a `save(patch)` that creates if missing, otherwise updates.
// A ref-based lock prevents concurrent saves from creating duplicate docs
// before Firestore has acknowledged the initial create.
export function useSingleDoc<T extends { id: string }>(name: string, defaults: Omit<T, "id">) {
  const col = useCollection<T>(name);
  const doc = (col.items[0] as T | undefined) ?? ({ id: "", ...defaults } as T);
  const savingRef = useRef<Promise<void> | null>(null);

  const save = useCallback(async (patch: Partial<Omit<T, "id">>) => {
    if (savingRef.current) await savingRef.current;
    const run = (async () => {
      if (col.items[0]) await col.update(col.items[0].id, patch as Partial<T>);
      else await col.add({ ...defaults, ...patch } as Omit<T, "id">);
    })();
    savingRef.current = run;
    try { await run; } finally { savingRef.current = null; }
  }, [col, defaults]);

  return { doc, save, ready: col.ready };
}
