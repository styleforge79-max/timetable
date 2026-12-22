import { useCallback, useEffect, useState } from "react";
import { collection, doc, onSnapshot, updateDoc } from "firebase/firestore";
import { db } from "./firebase";
import { useTenant } from "./tenantContext";

export interface TenantMember {
  uid: string;
  email?: string;
  role: "admin" | "faculty";
  facultyId?: string;
  canManageProxy?: boolean;
}

export function useTenantMembers() {
  const { mode, status, tenant } = useTenant();
  const [members, setMembers] = useState<TenantMember[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (mode !== "cloud" || status !== "ready" || tenant?.role !== "admin") {
      setMembers([]);
      setReady(true);
      return;
    }
    setReady(false);
    const unsubscribe = onSnapshot(
      collection(db(), "tenants", tenant.id, "members"),
      (snapshot) => {
        setMembers(
          snapshot.docs.map((item) => ({
            uid: item.id,
            ...(item.data() as Omit<TenantMember, "uid">),
          })),
        );
        setError("");
        setReady(true);
      },
      (cause) => {
        setError(cause.message || "Could not load workspace members.");
        setReady(true);
      },
    );
    return unsubscribe;
  }, [mode, status, tenant?.id, tenant?.role]);

  const setProxyCommittee = useCallback(
    async (uid: string, enabled: boolean) => {
      if (mode !== "cloud" || tenant?.role !== "admin")
        throw new Error("Only the administrator can assign committee access.");
      const current = members.find((member) => member.uid === uid);
      if (!current || current.role !== "faculty" || !current.facultyId)
        throw new Error("Choose an invited faculty account first.");
      const assignedCount = members.filter(
        (member) => member.canManageProxy === true,
      ).length;
      if (enabled && !current.canManageProxy && assignedCount >= 3)
        throw new Error("The timetable committee can have at most 3 faculty.");
      await updateDoc(doc(db(), "tenants", tenant.id, "members", uid), {
        canManageProxy: enabled,
      });
    },
    [mode, tenant?.id, tenant?.role, members],
  );

  return { members, ready, error, setProxyCommittee };
}
