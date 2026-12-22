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
  doc,
  getDoc,
  onSnapshot,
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

  useEffect(() => {
    if (!cloudEnabled) return;
    let active = true;
    let unsubscribeMember = () => {};
    const auth = getAuth(getFirebaseApp());
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      unsubscribeMember();
      unsubscribeMember = () => {};
      if (!active) return;
      setUser(nextUser);
      setError("");
      if (!nextUser) {
        setTenant(null);
        setStatus("signed-out");
        return;
      }
      try {
        const profileSnap = await getDoc(
          doc(db(), "userProfiles", nextUser.uid),
        );
        if (!active) return;
        const profile = profileSnap.data();
        if (!profile?.tenantId) {
          setTenant(null);
          setStatus("needs-workspace");
          return;
        }
        const tenantSnap = await getDoc(doc(db(), "tenants", profile.tenantId));
        if (!active) return;
        if (!tenantSnap.exists()) {
          setTenant(null);
          setStatus("needs-workspace");
          return;
        }
        const tenantData = tenantSnap.data();
        const memberRef = doc(
          db(),
          "tenants",
          profile.tenantId,
          "members",
          nextUser.uid,
        );
        const memberSnap = await getDoc(memberRef);
        if (!active) return;
        const member = memberSnap.data();
        unsubscribeMember = onSnapshot(memberRef, (snapshot) => {
          const canManageProxy = snapshot.data()?.canManageProxy === true;
          setTenant((current) =>
            current && current.id === profile.tenantId
              ? { ...current, canManageProxy }
              : current,
          );
        });
        setTenant({
          id: tenantSnap.id,
          name: String(tenantData.name || "Institution"),
          institutionType:
            tenantData.institutionType === "school" ? "school" : "college",
          academicYear: String(tenantData.academicYear || ""),
          role: profile.role === "faculty" ? "faculty" : "admin",
          facultyId:
            typeof profile.facultyId === "string"
              ? profile.facultyId
              : undefined,
          canManageProxy: member?.canManageProxy === true,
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
        createdAt: new Date().toISOString(),
      });
      batch.set(memberRef, {
        uid: user.uid,
        email: user.email || "",
        role: "admin",
        createdAt: new Date().toISOString(),
      });
      batch.set(profileRef, {
        tenantId: workspaceRef.id,
        role: "admin",
        email: user.email || "",
      });
      await batch.commit();
      setTenant({
        id: workspaceRef.id,
        name: input.name.trim(),
        institutionType: input.institutionType,
        role: "admin",
      });
      setStatus("ready");
      setError("");
    },
    [user],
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

  const updateWorkspace = useCallback(
    async (input: {
      name: string;
      institutionType: InstitutionType;
      academicYear?: string;
    }) => {
      if (!tenant || tenant.role !== "admin")
        throw new Error(
          "Only an institution administrator can edit its profile.",
        );
      const updated = {
        ...tenant,
        name: input.name.trim(),
        institutionType: input.institutionType,
        academicYear: input.academicYear || "",
      };
      if (cloudEnabled)
        await updateDoc(doc(db(), "tenants", tenant.id), {
          name: updated.name,
          institutionType: updated.institutionType,
          academicYear: updated.academicYear,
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
      error,
      signIn,
      register,
      resendVerification,
      sendPasswordReset,
      createWorkspace,
      claimFacultyInvite,
      updateWorkspace,
      signOut,
    }),
    [
      cloudEnabled,
      status,
      user,
      tenant,
      error,
      signIn,
      register,
      resendVerification,
      sendPasswordReset,
      createWorkspace,
      claimFacultyInvite,
      updateWorkspace,
      signOut,
    ],
  );

  return (
    <TenantContext.Provider value={value}>{children}</TenantContext.Provider>
  );
}
