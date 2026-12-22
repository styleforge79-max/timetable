import { useCallback, useMemo, useRef } from "react";
import { useCollection } from "./useCollection";
import { useTenant } from "./tenantContext";

// Generic helper for a "single document" collection — keeps the first item
// and exposes a `save(patch)` that creates if missing, otherwise updates.
// A ref-based lock prevents concurrent saves from creating duplicate docs
// before Firestore has acknowledged the initial create.
export function useSingleDoc<T extends { id: string }>(
  name: string,
  defaults: Omit<T, "id">,
) {
  const col = useCollection<T>(name);
  const { tenant } = useTenant();
  const tenantDefaults = useMemo(() => {
    const merged: Record<string, unknown> = { ...defaults };
    if (tenant && "institutionName" in merged) {
      merged["institutionName"] = tenant.name;
      merged["institutionType"] = tenant.institutionType;
      merged["academicYear"] = tenant.academicYear || "";
    }
    return merged as Omit<T, "id">;
  }, [defaults, tenant]);
  const doc =
    (col.items[0] as T | undefined) ?? ({ id: "", ...tenantDefaults } as T);
  const savingRef = useRef<Promise<void> | null>(null);

  const save = useCallback(
    async (patch: Partial<Omit<T, "id">>) => {
      if (savingRef.current) await savingRef.current;
      const run = (async () => {
        if (col.items[0])
          await col.update(col.items[0].id, patch as Partial<T>);
        else await col.add({ ...tenantDefaults, ...patch } as Omit<T, "id">);
      })();
      savingRef.current = run;
      try {
        await run;
      } finally {
        savingRef.current = null;
      }
    },
    [col, tenantDefaults],
  );

  return { doc, save, ready: col.ready, error: col.error };
}
