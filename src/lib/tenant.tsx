import { lazy, Suspense, type ReactNode } from "react";
import { isFirebaseConfigured } from "./firebaseConfig";
import { TenantContext, type TenantContextValue } from "./tenantContext";

const CloudTenantProvider = lazy(() =>
  import("./tenantCloud").then(({ TenantProvider: Provider }) => ({
    default: Provider,
  })),
);

const localOnly = async (): Promise<void> => {
  throw new Error("Firebase cloud mode is not enabled in this preview.");
};

const localContext: TenantContextValue = {
  mode: "local",
  status: "ready",
  user: null,
  isPlatformAdmin: false,
  platformTenants: [],
  tenant: {
    id: "local-workspace",
    name: "College Timetable",
    institutionType: "college",
    role: "admin",
  },
  error: "",
  signIn: async () => localOnly(),
  register: async () => localOnly(),
  resendVerification: async () => localOnly(),
  sendPasswordReset: async () => localOnly(),
  createWorkspace: async () => localOnly(),
  claimFacultyInvite: async () => localOnly(),
  selectTenant: async () => localOnly(),
  updateWorkspace: async () => localOnly(),
  signOut: async () => {},
};

export function TenantProvider({ children }: { children: ReactNode }) {
  if (isFirebaseConfigured()) {
    return (
      <Suspense fallback={null}>
        <CloudTenantProvider>{children}</CloudTenantProvider>
      </Suspense>
    );
  }

  return (
    <TenantContext.Provider value={localContext}>
      {children}
    </TenantContext.Provider>
  );
}
