import { useEffect, useState, useCallback } from "react";
import {
  localList,
  localCreate,
  localUpdate,
  localDelete,
  localSubscribe,
} from "./localStore";
import { useTenant } from "./tenantContext";

export function useCollection<T extends { id: string }>(name: string) {
  const [items, setItems] = useState<T[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { mode, status, tenant } = useTenant();
  const tenantId = tenant?.id;
  const facultyId = tenant?.role === "faculty" ? tenant.facultyId : undefined;
  const canRead =
    tenant?.role === "admin" ||
    (tenant?.role === "faculty" &&
      !!facultyId &&
      [
        "faculties",
        "facultySchedules",
        "facultyLeaveRequests",
        "facultyProxySchedules",
      ].includes(name)) ||
    (!!tenant?.canManageProxy &&
      [
        "proxyDayPlans",
        "facultyProxySchedules",
        "timetablePublications",
        "faculties",
        "subjects",
        "batches",
        "rooms",
        "settings",
      ].includes(name));
  const queryFacultyId =
    name === "faculties" && tenant?.canManageProxy ? undefined : facultyId;

  useEffect(() => {
    setReady(false);
    setError(null);
    if (mode === "cloud") {
      if (status !== "ready" || !tenantId || !canRead) {
        setItems([]);
        setReady(true);
        return;
      }
      let cancelled = false;
      let unsubscribe = () => {};
      void import("./firestore")
        .then(({ subscribe }) => {
          if (cancelled) return;
          unsubscribe = subscribe<T>(
            name,
            tenantId,
            (nextItems) => {
              setItems(nextItems);
              setReady(true);
            },
            (cause) => {
              console.error(`Failed to subscribe to ${name}`, cause);
              setItems([]);
              setError(cause.message || "Could not load workspace data.");
              setReady(true);
            },
            queryFacultyId,
          );
        })
        .catch((cause: unknown) => {
          if (cancelled) return;
          console.error(`Failed to initialize ${name} subscription`, cause);
          setItems([]);
          setError(
            cause instanceof Error
              ? cause.message
              : "Could not load workspace data.",
          );
          setReady(true);
        });
      return () => {
        cancelled = true;
        unsubscribe();
      };
    }

    const load = () => {
      setItems(localList<T>(name));
      setReady(true);
    };
    load();
    return localSubscribe(name, load);
  }, [name, mode, status, tenantId, canRead, queryFacultyId]);

  const add = useCallback(
    async (data: Omit<T, "id">, id?: string): Promise<string> => {
      if (mode === "cloud") {
        const facultyMayCreateRequest =
          name === "facultyLeaveRequests" &&
          (tenant?.role === "faculty" ||
            (tenant?.role === "admin" && !!tenant.facultyId));
        const committeeMayPublishSchedule =
          tenant?.canManageProxy && name === "facultyProxySchedules";
        if (
          status !== "ready" ||
          !tenantId ||
          (tenant?.role !== "admin" &&
            !facultyMayCreateRequest &&
            !committeeMayPublishSchedule)
        )
          throw new Error(
            "This account cannot create that institution record.",
          );
        const { createDoc } = await import("./firestore");
        return createDoc(name, tenantId, data as object, id);
      }
      if (id && localList<T>(name).some((record) => record.id === id)) {
        localUpdate<T>(name, id, data as Partial<T>);
        return id;
      }
      return localCreate(name, { ...data, ...(id ? { id } : {}) } as T);
    },
    [name, mode, status, tenantId, tenant?.role, tenant?.canManageProxy],
  );

  const update = useCallback(
    async (id: string, patch: Partial<T>) => {
      if (mode === "cloud") {
        if (status !== "ready" || !tenantId)
          throw new Error("Sign in to an institution workspace before saving.");
        if (
          tenant?.role === "admin" ||
          (tenant?.canManageProxy && name === "proxyDayPlans")
        ) {
          const { updateDocById } = await import("./firestore");
          await updateDocById(
            name,
            tenantId,
            id,
            patch as Record<string, unknown>,
          );
          return;
        }
        if (
          tenant?.role === "faculty" &&
          name === "faculties" &&
          id === facultyId
        ) {
          const { updateDocById } = await import("./firestore");
          await updateDocById(
            name,
            tenantId,
            id,
            patch as Record<string, unknown>,
          );
          return;
        }
        throw new Error("This account cannot update that institution record.");
      }
      localUpdate<T>(name, id, patch);
    },
    [
      name,
      mode,
      status,
      tenantId,
      tenant?.role,
      tenant?.canManageProxy,
      facultyId,
    ],
  );

  const remove = useCallback(
    async (id: string) => {
      if (mode === "cloud") {
        if (status !== "ready" || !tenantId || tenant?.role !== "admin")
          throw new Error(
            "Only institution administrators can delete records.",
          );
        const { deleteDocById } = await import("./firestore");
        await deleteDocById(name, tenantId, id);
      } else {
        localDelete(name, id);
      }
    },
    [name, mode, status, tenantId, tenant?.role],
  );

  return { items, ready, error, add, update, remove };
}
