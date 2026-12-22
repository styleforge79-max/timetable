import {
  Link,
  Outlet,
  useNavigate,
  useRouterState,
} from "@tanstack/react-router";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useTenant } from "../lib/tenantContext";
import type { InstitutionType } from "../lib/types";

const NAV = [
  { to: "/", label: "Dashboard" },
  { to: "/rooms", label: "Rooms" },
  { to: "/batches", label: "Classes / Batches" },
  { to: "/subjects", label: "Subjects" },
  { to: "/faculties", label: "Teachers / Faculty" },
  { to: "/faculty", label: "My faculty workspace" },
  { to: "/leave", label: "Leave requests" },
  { to: "/proxy-review", label: "Proxy review" },
  { to: "/timetable", label: "Timetable" },
  { to: "/manual", label: "Manual Timetable" },
  { to: "/proxy", label: "Proxy Timetable" },
  { to: "/saved", label: "Saved Timetables" },
  { to: "/special-day", label: "Special Day" },
];

function WorkspaceAccess() {
  const workspace = useTenant();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [institutionType, setInstitutionType] =
    useState<InstitutionType>("college");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const [isRegistering, setIsRegistering] = useState(false);

  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get("invite");
    if (code?.trim()) {
      setInviteCode(code.trim());
      setIsRegistering(true);
    }
  }, []);

  const submitAuth = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setFormError("");
    try {
      if (isRegistering) await workspace.register(email.trim(), password);
      else await workspace.signIn(email.trim(), password);
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : "Authentication failed.",
      );
    } finally {
      setBusy(false);
    }
  };

  const resetPassword = async () => {
    setBusy(true);
    setFormError("");
    try {
      await workspace.sendPasswordReset(email.trim());
      setFormError("Password reset email sent. Check your inbox.");
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : "Could not send reset email.",
      );
    } finally {
      setBusy(false);
    }
  };

  const submitWorkspace = async (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceName.trim()) return;
    setBusy(true);
    setFormError("");
    try {
      await workspace.createWorkspace({
        name: workspaceName.trim(),
        institutionType,
      });
    } catch (error) {
      setFormError(
        error instanceof Error
          ? error.message
          : "Could not create your institution workspace.",
      );
    } finally {
      setBusy(false);
    }
  };

  const submitInvite = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setFormError("");
    try {
      await workspace.claimFacultyInvite(inviteCode);
      await navigate({ to: "/faculty" });
    } catch (cause) {
      setFormError(
        cause instanceof Error ? cause.message : "Could not claim this invite.",
      );
    } finally {
      setBusy(false);
    }
  };

  const error = formError || workspace.error;

  return (
    <main className="min-h-screen bg-slate-950 px-4 py-10 flex items-center justify-center">
      <section className="w-full max-w-md rounded-2xl bg-white p-7 shadow-2xl">
        <div className="mb-6">
          <div className="text-xs font-semibold uppercase tracking-[0.18em] text-indigo-600">
            Timetable workspace
          </div>
          <h1 className="mt-2 text-2xl font-bold text-slate-900">
            {workspace.status === "loading"
              ? "Connecting securely…"
              : workspace.status === "needs-workspace"
                ? "Set up your institution"
                : workspace.status === "select-workspace"
                  ? "Choose a college"
                  : workspace.status === "error"
                    ? "Workspace unavailable"
                    : isRegistering
                      ? inviteCode
                        ? "Create your faculty account"
                        : "Create your admin account"
                      : "Sign in to continue"}
          </h1>
          <p className="mt-2 text-sm text-slate-500">
            {inviteCode
              ? "Your administrator sent a faculty invite. Use the invited email address; set your own password below."
              : "Institution data is read and written inside its own workspace."}
          </p>
        </div>

        {workspace.status === "loading" ? (
          <div className="rounded-lg bg-slate-50 p-4 text-sm text-slate-600">
            Checking your sign-in and workspace access…
          </div>
        ) : workspace.status === "select-workspace" ? (
          <>
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                const tenantId = new FormData(event.currentTarget).get(
                  "tenantId",
                );
                if (typeof tenantId !== "string" || !tenantId) return;
                void workspace
                  .selectTenant(tenantId)
                  .catch((cause) =>
                    setFormError(
                      cause instanceof Error ? cause.message : String(cause),
                    ),
                  );
              }}
            >
              <p className="text-sm text-slate-600">
                Platform administrator access is active. Choose a college
                workspace to manage.
              </p>
              <select
                name="tenantId"
                required
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2"
                defaultValue=""
              >
                <option value="" disabled>
                  Choose a college
                </option>
                {workspace.platformTenants.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
              <button className="w-full rounded-md bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white">
                Open college workspace
              </button>
            </form>
            <div className="my-5 flex items-center gap-3 text-xs text-slate-400">
              <span className="h-px flex-1 bg-slate-200" />
              create a new college
              <span className="h-px flex-1 bg-slate-200" />
            </div>
            <form onSubmit={submitWorkspace} className="space-y-3">
              <input
                required
                value={workspaceName}
                onChange={(event) => setWorkspaceName(event.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-2"
                placeholder="College name"
              />
              <select
                value={institutionType}
                onChange={(event) =>
                  setInstitutionType(event.target.value as InstitutionType)
                }
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2"
              >
                <option value="college">College</option>
                <option value="school">School</option>
              </select>
              <button
                disabled={busy}
                className="w-full rounded-md border border-indigo-200 px-4 py-2 text-sm font-semibold text-indigo-700 disabled:opacity-50"
              >
                {busy ? "Creating college…" : "Create college workspace"}
              </button>
            </form>
          </>
        ) : workspace.status === "needs-workspace" ? (
          <div>
            {!workspace.user?.emailVerified && (
              <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                <p>
                  Verify {workspace.user?.email || "your email"} before creating
                  a workspace or claiming a faculty invitation. After verifying,
                  sign out and sign back in to refresh your session.
                </p>
                <button
                  type="button"
                  onClick={() =>
                    void workspace
                      .resendVerification()
                      .catch((cause) =>
                        setFormError(
                          cause instanceof Error
                            ? cause.message
                            : String(cause),
                        ),
                      )
                  }
                  className="mt-2 font-semibold underline"
                >
                  Resend verification email
                </button>
              </div>
            )}
            {!inviteCode && (
              <form onSubmit={submitWorkspace} className="space-y-4">
                <label className="flex flex-col gap-1 text-sm">
                  <span className="text-slate-600">Institution name</span>
                  <input
                    required
                    value={workspaceName}
                    onChange={(event) => setWorkspaceName(event.target.value)}
                    className="rounded-md border border-slate-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    placeholder="e.g. Green Valley School"
                  />
                </label>
                <label className="flex flex-col gap-1 text-sm">
                  <span className="text-slate-600">Institution type</span>
                  <select
                    value={institutionType}
                    onChange={(event) =>
                      setInstitutionType(event.target.value as InstitutionType)
                    }
                    className="rounded-md border border-slate-300 bg-white px-3 py-2 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="school">School</option>
                    <option value="college">College</option>
                  </select>
                </label>
                <button
                  disabled={busy}
                  className="w-full rounded-md bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {busy ? "Creating workspace…" : "Create workspace"}
                </button>
              </form>
            )}
            <div className="my-5 flex items-center gap-3 text-xs text-slate-400">
              <span className="h-px flex-1 bg-slate-200" />
              or accept a staff invite
              <span className="h-px flex-1 bg-slate-200" />
            </div>
            <form onSubmit={submitInvite} className="space-y-3">
              {inviteCode ? (
                <p className="rounded-md bg-indigo-50 p-3 text-sm text-indigo-900">
                  Faculty invite link detected for{" "}
                  {workspace.user?.email || "this account"}. Continue with the
                  invited email address.
                </p>
              ) : (
                <label className="flex flex-col gap-1 text-sm">
                  <span className="text-slate-600">Invitation code</span>
                  <input
                    required
                    value={inviteCode}
                    onChange={(event) => setInviteCode(event.target.value)}
                    className="rounded-md border border-slate-300 px-3 py-2 font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    placeholder="Paste the code from your administrator"
                  />
                </label>
              )}
              <button
                disabled={busy || !workspace.user?.emailVerified}
                className="w-full rounded-md border border-indigo-200 px-4 py-2.5 text-sm font-semibold text-indigo-700 hover:bg-indigo-50 disabled:opacity-50"
              >
                {busy ? "Accepting invite…" : "Join as faculty"}
              </button>
            </form>
          </div>
        ) : workspace.status === "signed-out" ? (
          <form onSubmit={submitAuth} className="space-y-4">
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-slate-600">Email</span>
              <input
                required
                type="email"
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                className="rounded-md border border-slate-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                placeholder="name@institution.edu"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-slate-600">Password</span>
              <input
                required
                minLength={6}
                type="password"
                autoComplete={
                  isRegistering ? "new-password" : "current-password"
                }
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className="rounded-md border border-slate-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                placeholder="At least 6 characters"
              />
            </label>
            <button
              disabled={busy}
              className="w-full rounded-md bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {busy
                ? "Please wait…"
                : isRegistering
                  ? inviteCode
                    ? "Create faculty account"
                    : "Create admin account"
                  : "Sign in"}
            </button>
            {!isRegistering && (
              <button
                type="button"
                onClick={resetPassword}
                disabled={busy || !email.trim()}
                className="w-full rounded-md px-4 py-2 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-50"
              >
                Forgot password?
              </button>
            )}
            <button
              type="button"
              onClick={() => setIsRegistering((value) => !value)}
              className="w-full rounded-md px-4 py-2 text-sm font-medium text-indigo-700 hover:bg-indigo-50"
            >
              {isRegistering
                ? inviteCode
                  ? "Already have an account? Sign in to accept invite"
                  : "Already registered? Sign in"
                : inviteCode
                  ? "New faculty? Create an account"
                  : "New institution? Create an admin account"}
            </button>
          </form>
        ) : (
          <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
            Check your Firebase connection and Firestore workspace rules, then
            refresh this page.
          </div>
        )}

        {error && (
          <div className="mt-4 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
            {error}
          </div>
        )}
        {workspace.user && workspace.status !== "loading" && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setFormError("");
              void workspace
                .signOut()
                .catch((cause) =>
                  setFormError(
                    cause instanceof Error
                      ? cause.message
                      : "Could not sign out.",
                  ),
                );
            }}
            className="mt-4 w-full rounded-md border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            Sign out and return to login
          </button>
        )}
        <p className="mt-6 border-t pt-4 text-xs leading-relaxed text-slate-500">
          Local development preview does not require an account and stores data
          in this browser only.
        </p>
      </section>
    </main>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const workspace = useTenant();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const [newCollegeName, setNewCollegeName] = useState("");
  const [newCollegeType, setNewCollegeType] =
    useState<InstitutionType>("college");
  const [platformCreateError, setPlatformCreateError] = useState("");
  const [creatingCollege, setCreatingCollege] = useState(false);
  const isPlatformDashboard =
    workspace.isPlatformAdmin && pathname === "/platform";
  const isTenantManager =
    workspace.tenant?.role === "admin" ||
    workspace.tenant?.canManageTimetable === true ||
    workspace.tenant?.canManageProxy === true;
  const navItems = workspace.isPlatformAdmin
    ? isPlatformDashboard
      ? [{ to: "/platform", label: "Platform dashboard" }]
      : [{ to: "/platform", label: "Platform dashboard" }, ...NAV]
    : NAV;
  const createCollege = async (event: FormEvent) => {
    event.preventDefault();
    if (!newCollegeName.trim()) return;
    setCreatingCollege(true);
    setPlatformCreateError("");
    try {
      await workspace.createWorkspace({
        name: newCollegeName.trim(),
        institutionType: newCollegeType,
      });
      setNewCollegeName("");
    } catch (cause) {
      setPlatformCreateError(
        cause instanceof Error ? cause.message : String(cause),
      );
    } finally {
      setCreatingCollege(false);
    }
  };
  if (workspace.mode === "cloud" && workspace.status !== "ready")
    return <WorkspaceAccess />;
  if (workspace.mode === "cloud" && !isTenantManager && pathname === "/leave")
    return <div className="min-h-screen bg-slate-50">{children}</div>;
  if (
    workspace.mode === "cloud" &&
    !isTenantManager &&
    workspace.tenant?.canManageProxy &&
    pathname === "/proxy-review"
  )
    return <div className="min-h-screen bg-slate-50">{children}</div>;
  if (workspace.mode === "cloud" && !isTenantManager && pathname === "/faculty")
    return <div className="min-h-screen bg-slate-50">{children}</div>;
  if (workspace.mode === "cloud" && !isTenantManager)
    return (
      <main className="min-h-screen bg-slate-50 p-6 flex items-center justify-center">
        <section className="max-w-lg rounded-xl border bg-white p-6 shadow-sm">
          <h1 className="text-xl font-bold">
            {workspace.tenant?.canManageProxy
              ? "Timetable committee portal"
              : "Staff portal setup pending"}
          </h1>
          <p className="mt-2 text-sm text-slate-600">
            This account has access only to its own timetable, profile and leave
            requests
            {workspace.tenant?.canManageProxy ? ", plus proxy-plan review" : ""}
            . Institution administration data is not available here.
          </p>
          <Link
            to="/faculty"
            className="mt-4 inline-flex rounded-md bg-indigo-600 px-4 py-2 text-sm text-white"
          >
            Open faculty panel
          </Link>
          {workspace.tenant?.canManageProxy && (
            <Link
              to="/proxy-review"
              className="ml-2 mt-4 inline-flex rounded-md bg-slate-900 px-4 py-2 text-sm text-white"
            >
              Review proxy plans
            </Link>
          )}
          <button
            type="button"
            onClick={() => void workspace.signOut()}
            className="mt-4 rounded-md bg-slate-900 px-4 py-2 text-sm text-white"
          >
            Sign out · Back to login
          </button>
        </section>
      </main>
    );

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <aside className="fixed inset-y-0 left-0 w-60 bg-slate-900 text-slate-100 p-4 flex flex-col gap-1 overflow-y-auto">
        <div className="text-lg font-semibold mb-4">Class Timetable</div>
        {workspace.isPlatformAdmin && !isPlatformDashboard && (
          <label className="mb-3 flex flex-col gap-1 text-xs text-slate-300">
            <span>Platform admin · switch college</span>
            <select
              value={workspace.tenant?.id || ""}
              onChange={(event) =>
                void workspace
                  .selectTenant(event.target.value)
                  .catch((cause) =>
                    console.error("Could not switch college workspace", cause),
                  )
              }
              className="rounded border border-slate-700 bg-slate-800 px-2 py-2 text-white"
            >
              {workspace.platformTenants.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {workspace.isPlatformAdmin && (
          <details className="mb-3 rounded border border-slate-700 p-2 text-xs">
            <summary className="cursor-pointer text-slate-200">
              Create college workspace
            </summary>
            <form onSubmit={createCollege} className="mt-2 space-y-2">
              <input
                required
                value={newCollegeName}
                onChange={(event) => setNewCollegeName(event.target.value)}
                placeholder="College name"
                className="w-full rounded border border-slate-700 bg-slate-800 px-2 py-1 text-white"
              />
              <select
                value={newCollegeType}
                onChange={(event) =>
                  setNewCollegeType(event.target.value as InstitutionType)
                }
                className="w-full rounded border border-slate-700 bg-slate-800 px-2 py-1 text-white"
              >
                <option value="college">College</option>
                <option value="school">School</option>
              </select>
              <button
                disabled={creatingCollege}
                className="w-full rounded bg-indigo-600 px-2 py-1 font-medium text-white disabled:opacity-50"
              >
                {creatingCollege ? "Creating…" : "Create"}
              </button>
              {platformCreateError && (
                <p className="text-rose-300">{platformCreateError}</p>
              )}
            </form>
          </details>
        )}
        {navItems.map((item) => (
          <Link
            key={item.to}
            to={item.to}
            className="px-3 py-2 rounded-md text-sm hover:bg-slate-700 transition"
            activeProps={{
              className:
                "px-3 py-2 rounded-md text-sm bg-indigo-600 text-white",
            }}
            activeOptions={{ exact: item.to === "/" }}
          >
            {item.label}
          </Link>
        ))}
        <div className="mt-auto text-xs text-slate-400 pt-4">
          <div>
            {isPlatformDashboard
              ? "All college workspaces"
              : workspace.mode === "local"
                ? "Local browser storage"
                : workspace.tenant?.name}
          </div>
          {!isPlatformDashboard &&
            workspace.mode === "cloud" &&
            workspace.tenant?.role === "admin" && (
              <div className="mt-1 break-all text-[10px] text-slate-500">
                Workspace ID: {workspace.tenant.id}
              </div>
            )}
          {workspace.mode === "cloud" && (
            <>
              <div className="mt-1 truncate">{workspace.user?.email}</div>
              <button
                type="button"
                onClick={() => void workspace.signOut()}
                className="mt-2 rounded border border-slate-600 px-2 py-1 hover:bg-slate-800"
              >
                Sign out · Back to login
              </button>
            </>
          )}
        </div>
      </aside>
      <main className="ml-60 p-8">{children}</main>
    </div>
  );
}

export function Layout() {
  return (
    <AppShell>
      <Outlet />
    </AppShell>
  );
}
