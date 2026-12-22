import { useCallback, useEffect, useState } from "react";
import {
  collection,
  deleteField,
  doc,
  onSnapshot,
  updateDoc,
} from "firebase/firestore";
import { db } from "./firebase";
import { useTenant } from "./tenantContext";

export interface TenantMember {
  uid: string;
  email?: string;
  role: "admin" | "faculty";
  facultyId?: string;
  canManageProxy?: boolean;
  canManageTimetable?: boolean;
}

export function useTenantMembers() {
  const { mode, status, tenant, user } = useTenant();
  const [members, setMembers] = useState<TenantMember[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (
      mode !== "cloud" ||
      status !== "ready" ||
      (tenant?.role !== "admin" && !tenant?.canManageTimetable)
    ) {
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
  }, [mode, status, tenant?.id, tenant?.role, tenant?.canManageTimetable]);

  const setMemberRole = useCallback(
    async (uid: string, role: TenantMember["role"]) => {
      if (
        mode !== "cloud" ||
        (tenant?.role !== "admin" && !tenant?.canManageTimetable)
      )
        throw new Error(
          "Only college admins or the timetable committee can assign account roles.",
        );
      if (uid === user?.uid && role !== "admin")
        throw new Error(
          "You cannot remove your own college administrator role.",
        );
      const current = members.find((member) => member.uid === uid);
      if (!current) throw new Error("Faculty account was not found.");
      if (current.role === role) return;
      await updateDoc(doc(db(), "tenants", tenant.id, "members", uid), {
        role,
        ...(role === "admin"
          ? { canManageProxy: false, canManageTimetable: false }
          : {}),
      });
    },
    [
      mode,
      tenant?.id,
      tenant?.role,
      tenant?.canManageTimetable,
      members,
      user?.uid,
    ],
  );

  const setFacultyProfile = useCallback(
    async (uid: string, facultyId: string) => {
      if (
        mode !== "cloud" ||
        (tenant?.role !== "admin" && !tenant?.canManageTimetable)
      )
        throw new Error(
          "Only college admins or the timetable committee can link faculty profiles.",
        );
      const current = members.find((member) => member.uid === uid);
      if (!current) throw new Error("Workspace member was not found.");
      if (
        facultyId &&
        members.some(
          (member) => member.uid !== uid && member.facultyId === facultyId,
        )
      )
        throw new Error(
          "That faculty profile is already linked to another account.",
        );
      await updateDoc(doc(db(), "tenants", tenant.id, "members", uid), {
        facultyId: facultyId || deleteField(),
      });
    },
    [mode, tenant?.id, tenant?.role, tenant?.canManageTimetable, members],
  );

  const setProxyCommittee = useCallback(
    async (uid: string, enabled: boolean) => {
      if (
        mode !== "cloud" ||
        (tenant?.role !== "admin" && !tenant?.canManageTimetable)
      )
        throw new Error(
          "Only college admins or the timetable committee can assign committee access.",
        );
      const current = members.find((member) => member.uid === uid);
      if (!current || current.role !== "faculty" || !current.facultyId)
        throw new Error("Choose an invited faculty account first.");
      const assignedCount = members.filter(
        (member) =>
          member.canManageTimetable === true || member.canManageProxy === true,
      ).length;
      const alreadyAssigned =
        current.canManageTimetable === true || current.canManageProxy === true;
      if (enabled && !alreadyAssigned && assignedCount >= 3)
        throw new Error("The timetable committee can have at most 3 faculty.");
      await updateDoc(doc(db(), "tenants", tenant.id, "members", uid), {
        canManageProxy: enabled,
        canManageTimetable: enabled,
      });
    },
    [mode, tenant?.id, tenant?.role, tenant?.canManageTimetable, members],
  );

  return {
    members,
    ready,
    error,
    setMemberRole,
    setFacultyProfile,
    setProxyCommittee,
  };
}
