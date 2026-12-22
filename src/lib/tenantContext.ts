import { createContext, useContext } from "react";
import type { User } from "firebase/auth";
import type { InstitutionType } from "./types";

export interface TenantProfile {
  id: string;
  name: string;
  institutionType: InstitutionType;
  academicYear?: string;
  role: "admin" | "faculty";
  facultyId?: string;
  canManageProxy?: boolean;
  canManageTimetable?: boolean;
  allowFacultyAssignmentRequests?: boolean;
}

export interface TenantContextValue {
  mode: "local" | "cloud";
  status:
    | "ready"
    | "loading"
    | "signed-out"
    | "needs-workspace"
    | "select-workspace"
    | "error";
  user: User | null;
  tenant: TenantProfile | null;
  isPlatformAdmin: boolean;
  platformTenants: TenantProfile[];
  error: string;
  signIn: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string) => Promise<void>;
  resendVerification: () => Promise<void>;
  sendPasswordReset: (email: string) => Promise<void>;
  createWorkspace: (input: {
    name: string;
    institutionType: InstitutionType;
  }) => Promise<void>;
  claimFacultyInvite: (code: string) => Promise<void>;
  selectTenant: (tenantId: string) => Promise<void>;
  updateWorkspace: (input: {
    name: string;
    institutionType: InstitutionType;
    academicYear?: string;
    allowFacultyAssignmentRequests?: boolean;
  }) => Promise<void>;
  signOut: () => Promise<void>;
}

export const TenantContext = createContext<TenantContextValue | null>(null);

export function useTenant() {
  const value = useContext(TenantContext);
  if (!value) throw new Error("useTenant must be used inside TenantProvider");
  return value;
}
