import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  type User,
} from "firebase/auth";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  updateDoc,
  writeBatch,
} from "firebase/firestore";
import { db, getFirebaseApp, isFirebaseConfigured } from "./firebase";
import type { InstitutionType } from "./types";
import {
  TenantContext,
  type TenantContextValue,
  type TenantProfile,
} from "./tenantContext";

export function TenantProvider({ children }: { children: ReactNode }) {
  const cloudEnabled = isFirebaseConfigured();
  const [status, setStatus] = useState<TenantContextValue["status"]>(
    cloudEnabled ? "loading" : "ready",
  );
  const [user, setUser] = useState<User | null>(null);
  const [tenant, setTenant] = useState<TenantProfile | null>(
    cloudEnabled
      ? null
      : {
          id: "local-workspace",
          name: "College Timetable",
          institutionType: "college",
          role: "admin",
        },
  );
  const [error, setError] = useState("");
  const [isPlatformAdmin, setIsPlatformAdmin] = useState(false);
  const [platformTenants, setPlatformTenants] = useState<TenantProfile[]>([]);

  useEffect(() => {
    if (!cloudEnabled) return;
    let active = true;
    let unsubscribeMember = () => {};
    const firestore = db();
    const auth = getAuth(getFirebaseApp());
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      unsubscribeMember();
      unsubscribeMember = () => {};
      if (!active) return;
      setUser(nextUser);
      setError("");
      setTenant(null);
      setIsPlatformAdmin(false);
      setPlatformTenants([]);
      if (!nextUser) {
        setStatus("signed-out");
        return;
      }
      try {
        const [profileSnap, platformAdminSnap] = await Promise.all([
          getDoc(doc(firestore, "userProfiles", nextUser.uid)),
          getDoc(doc(firestore, "platformAdmins", nextUser.uid)),
        ]);
        if (!active) return;
        const isSuperAdmin = platformAdminSnap.exists();
        setIsPlatformAdmin(isSuperAdmin);
        let availableTenants: TenantProfile[] = [];
        if (isSuperAdmin) {
          const tenantSnap = await getDocs(
            query(collection(firestore, "tenants"), orderBy("name")),
          );
          if (!active) return;
          availableTenants = tenantSnap.docs.map((item) => {
            const data = item.data();
            return {
              id: item.id,
              name: String(data.name || "Institution"),
              institutionType:
                data.institutionType === "school" ? "school" : "college",
              academicYear: String(data.academicYear || ""),
              role: "admin",
              allowFacultyAssignmentRequests:
                data.allowFacultyAssignmentRequests === true,
            };
          });
          setPlatformTenants(availableTenants);
        }
        const profile = profileSnap.data();
        const rememberedTenantId = isSuperAdmin
          ? window.localStorage.getItem(`platformWorkspace:${nextUser.uid}`)
          : null;
        const activeTenantId =
          rememberedTenantId &&
          availableTenants.some((item) => item.id === rememberedTenantId)
            ? rememberedTenantId
            : profile?.tenantId;
        if (!activeTenantId) {
          setTenant(null);
          setStatus(isSuperAdmin ? "select-workspace" : "needs-workspace");
          return;
        }
        const selectedTenant = availableTenants.find(
          (item) => item.id === activeTenantId,
        );
        const tenantSnap = selectedTenant
          ? null
          : await getDoc(doc(firestore, "tenants", activeTenantId));
        if (!active) return;
        const tenantData = selectedTenant
          ? {
              name: selectedTenant.name,
              institutionType: selectedTenant.institutionType,
              academicYear: selectedTenant.academicYear,
              allowFacultyAssignmentRequests:
                selectedTenant.allowFacultyAssignmentRequests === true,
            }
          : tenantSnap?.data();
        if (!tenantData || (tenantSnap && !tenantSnap.exists())) {
          setTenant(null);
          setStatus(isSuperAdmin ? "select-workspace" : "needs-workspace");
          return;
        }
        const memberRef = doc(
          firestore,
          "tenants",
          activeTenantId,
          "members",
          nextUser.uid,
        );
        const memberSnap = isSuperAdmin ? null : await getDoc(memberRef);
        if (!active) return;
        const member = memberSnap?.data();
        if (!isSuperAdmin && !memberSnap?.exists()) {
          setTenant(null);
          setStatus("needs-workspace");
          return;
        }
        if (!isSuperAdmin) {
          unsubscribeMember = onSnapshot(memberRef, (snapshot) => {
            const memberData = snapshot.data();
            const canManageProxy = memberData?.canManageProxy === true;
            const canManageTimetable =
              memberData?.canManageTimetable === true || canManageProxy;
            setTenant((current) =>
              current && current.id === activeTenantId
                ? {
                    ...current,
                    role: memberData?.role === "admin" ? "admin" : "faculty",
                    facultyId:
                      typeof memberData?.facultyId === "string"
                        ? memberData.facultyId
                        : undefined,
                    canManageProxy,
                    canManageTimetable,
                  }
                : current,
            );
          });
        }
        setTenant({
          id: activeTenantId,
          name: String(tenantData.name || "Institution"),
          institutionType:
            tenantData.institutionType === "school" ? "school" : "college",
          academicYear: String(tenantData.academicYear || ""),
          role: isSuperAdmin || member?.role === "admin" ? "admin" : "faculty",
          facultyId: isSuperAdmin
            ? undefined
            : typeof member?.facultyId === "string"
              ? member.facultyId
              : typeof profile?.facultyId === "string"
                ? profile.facultyId
                : undefined,
          canManageProxy: member?.canManageProxy === true,
          canManageTimetable:
            member?.canManageTimetable === true ||
            member?.canManageProxy === true,
          allowFacultyAssignmentRequests:
            tenantData.allowFacultyAssignmentRequests === true,
        });
        setStatus("ready");
      } catch (cause) {
        if (!active) return;
        setError(
          cause instanceof Error
            ? cause.message
            : "Could not load your institution workspace.",
        );
        setTenant(null);
        setStatus("error");
      }
    });
    return () => {
      active = false;
      unsubscribeMember();
      unsubscribe();
    };
  }, [cloudEnabled]);

  const signIn = useCallback(async (email: string, password: string) => {
    setError("");
    await signInWithEmailAndPassword(
      getAuth(getFirebaseApp()),
      email,
      password,
    );
  }, []);

  const register = useCallback(async (email: string, password: string) => {
    setError("");
    const credential = await createUserWithEmailAndPassword(
      getAuth(getFirebaseApp()),
      email,
      password,
    );
    await sendEmailVerification(credential.user);
  }, []);

  const resendVerification = useCallback(async () => {
    if (!user) throw new Error("Sign in before requesting verification.");
    await sendEmailVerification(user);
  }, [user]);

  const sendPasswordReset = useCallback(async (email: string) => {
    if (!email.trim()) throw new Error("Enter your email address first.");
    await sendPasswordResetEmail(getAuth(getFirebaseApp()), email.trim());
  }, []);

  const createWorkspace = useCallback(
    async (input: { name: string; institutionType: InstitutionType }) => {
      if (!user) throw new Error("Sign in before creating a workspace.");
      if (!user.emailVerified)
        throw new Error("Verify your email, then sign out and sign in again.");
      const firestore = db();
      const workspaceRef = doc(firestore, "tenants", crypto.randomUUID());
      const profileRef = doc(firestore, "userProfiles", user.uid);
      const memberRef = doc(
        firestore,
        "tenants",
        workspaceRef.id,
        "members",
        user.uid,
      );
      const batch = writeBatch(firestore);
      batch.set(workspaceRef, {
        name: input.name.trim(),
        institutionType: input.institutionType,
        ownerUid: user.uid,
        allowFacultyAssignmentRequests: false,
        createdAt: new Date().toISOString(),
      });
      batch.set(memberRef, {
        uid: user.uid,
        email: user.email || "",
        role: "admin",
        createdAt: new Date().toISOString(),
      });
      if (!isPlatformAdmin)
        batch.set(profileRef, {
          tenantId: workspaceRef.id,
          role: "admin",
          email: user.email || "",
        });
      await batch.commit();
      const createdTenant: TenantProfile = {
        id: workspaceRef.id,
        name: input.name.trim(),
        institutionType: input.institutionType,
        role: "admin",
      };
      if (isPlatformAdmin) {
        setPlatformTenants((current) => [...current, createdTenant]);
        window.localStorage.setItem(
          `platformWorkspace:${user.uid}`,
          workspaceRef.id,
        );
      }
      setTenant(createdTenant);
      setStatus("ready");
      setError("");
    },
    [user, isPlatformAdmin],
  );

  const claimFacultyInvite = useCallback(
    async (code: string) => {
      if (!user?.email)
        throw new Error("Sign in with the invited email first.");
      if (!user.emailVerified)
        throw new Error(
          "Verify the invited email address before accepting the invite.",
        );
      const inviteCode = code.trim();
      if (!inviteCode) throw new Error("Enter the faculty invitation code.");
      const firestore = db();
      const inviteRef = doc(firestore, "facultyInvites", inviteCode);
      const inviteSnap = await getDoc(inviteRef);
      if (!inviteSnap.exists())
        throw new Error("Invitation code was not found.");
      const invite = inviteSnap.data();
      if (invite.status !== "pending")
        throw new Error("This invitation has already been claimed or revoked.");
      if (String(invite.email || "").toLowerCase() !== user.email.toLowerCase())
        throw new Error(
          "Sign in with the email address this invite was sent to.",
        );
      if (invite.role !== "faculty" || !invite.tenantId || !invite.facultyId)
        throw new Error(
          "This invitation is incomplete. Ask the administrator to reissue it.",
        );

      const tenantId = String(invite.tenantId);
      const facultyId = String(invite.facultyId);
      const memberRef = doc(
        firestore,
        "tenants",
        tenantId,
        "members",
        user.uid,
      );
      const profileRef = doc(firestore, "userProfiles", user.uid);
      const batch = writeBatch(firestore);
      batch.set(memberRef, {
        uid: user.uid,
        email: user.email,
        role: "faculty",
        facultyId,
        inviteCode,
        createdAt: new Date().toISOString(),
      });
      batch.set(profileRef, {
        tenantId,
        role: "faculty",
        facultyId,
        email: user.email,
      });
      batch.update(inviteRef, {
        status: "accepted",
        claimedBy: user.uid,
        acceptedAt: new Date().toISOString(),
      });
      await batch.commit();
      setTenant({
        id: tenantId,
        name: String(invite.institutionName || "Institution"),
        institutionType:
          invite.institutionType === "school" ? "school" : "college",
        role: "faculty",
        facultyId,
      });
      setStatus("ready");
      setError("");
    },
    [user],
  );

  const selectTenant = useCallback(
    async (tenantId: string) => {
      if (!isPlatformAdmin)
        throw new Error("Only the platform administrator can switch colleges.");
      const selected = platformTenants.find((item) => item.id === tenantId);
      if (!selected) throw new Error("College workspace was not found.");
      if (user?.uid)
        window.localStorage.setItem(`platformWorkspace:${user.uid}`, tenantId);
      setTenant({ ...selected, role: "admin" });
      setStatus("ready");
      setError("");
    },
    [isPlatformAdmin, platformTenants, user?.uid],
  );

  const updateWorkspace = useCallback(
    async (input: {
      name: string;
      institutionType: InstitutionType;
      academicYear?: string;
      allowFacultyAssignmentRequests?: boolean;
    }) => {
      if (!tenant || (tenant.role !== "admin" && !tenant.canManageTimetable))
        throw new Error(
          "Only an institution administrator or timetable committee can edit its profile.",
        );
      const updated = {
        ...tenant,
        name: input.name.trim(),
        institutionType: input.institutionType,
        academicYear: input.academicYear || "",
        allowFacultyAssignmentRequests:
          input.allowFacultyAssignmentRequests ??
          tenant.allowFacultyAssignmentRequests ??
          false,
      };
      if (cloudEnabled)
        await updateDoc(doc(db(), "tenants", tenant.id), {
          name: updated.name,
          institutionType: updated.institutionType,
          academicYear: updated.academicYear,
          allowFacultyAssignmentRequests:
            updated.allowFacultyAssignmentRequests,
        });
      setTenant(updated);
    },
    [cloudEnabled, tenant],
  );

  const signOut = useCallback(async () => {
    if (cloudEnabled) await firebaseSignOut(getAuth(getFirebaseApp()));
  }, [cloudEnabled]);

  const value = useMemo<TenantContextValue>(
    () => ({
      mode: cloudEnabled ? "cloud" : "local",
      status,
      user,
      tenant,
      isPlatformAdmin,
      platformTenants,
      error,
      signIn,
      register,
      resendVerification,
      sendPasswordReset,
      createWorkspace,
      claimFacultyInvite,
      selectTenant,
      updateWorkspace,
      signOut,
    }),
    [
      cloudEnabled,
      status,
      user,
      tenant,
      isPlatformAdmin,
      platformTenants,
      error,
      signIn,
      register,
      resendVerification,
      sendPasswordReset,
      createWorkspace,
      claimFacultyInvite,
      selectTenant,
      updateWorkspace,
      signOut,
    ],
  );

  return (
    <TenantContext.Provider value={value}>{children}</TenantContext.Provider>
  );
}
