import { useEffect, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { doc, getDoc, getDocs, query, setDoc, where } from "firebase/firestore";
import { AppShell } from "../components/AppShell";
import { Button, Card, PageHeader } from "../components/ui-kit";
import { db } from "../lib/firebase";
import { useTenant } from "../lib/tenantContext";
import type { TenantProfile } from "../lib/tenantContext";
import { colRef } from "../lib/firestore";

export const Route = createFileRoute("/platform")({
  head: () => ({
    meta: [{ title: "Platform dashboard — Timetable Workspace" }],
  }),
  component: PlatformDashboard,
});

type SubscriptionPlan = "free" | "standard" | "premium";
type SubscriptionStatus = "trial" | "active" | "paused" | "expired";

interface PlatformSubscription {
  plan: SubscriptionPlan;
  status: SubscriptionStatus;
  expiresAt?: string;
  notes?: string;
  updatedAt?: string;
  updatedBy?: string;
}

interface CollegeSummary {
  tenant: TenantProfile;
  facultyCount: number;
  pendingLeaveCount: number;
  pendingProxyCount: number;
  hasPublishedTimetable: boolean;
  subscription: PlatformSubscription | null;
}

function PlatformDashboard() {
  const workspace = useTenant();
  const navigate = useNavigate();
  const [colleges, setColleges] = useState<CollegeSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [savingId, setSavingId] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!workspace.isPlatformAdmin) {
      setColleges([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError("");
    void Promise.all(
      workspace.platformTenants.map(async (tenant): Promise<CollegeSummary> => {
        const [
          facultySnap,
          leaveSnap,
          proxySnap,
          publicationSnap,
          subscriptionSnap,
        ] = await Promise.all([
          getDocs(
            query(colRef("faculties"), where("tenantId", "==", tenant.id)),
          ),
          getDocs(
            query(
              colRef("facultyLeaveRequests"),
              where("tenantId", "==", tenant.id),
            ),
          ),
          getDocs(
            query(colRef("proxyDayPlans"), where("tenantId", "==", tenant.id)),
          ),
          getDocs(
            query(
              colRef("timetablePublications"),
              where("tenantId", "==", tenant.id),
            ),
          ),
          getDoc(doc(db(), "platformSubscriptions", tenant.id)),
        ]);
        const subscriptionData = subscriptionSnap.data();
        const subscription = subscriptionSnap.exists()
          ? {
              plan: subscriptionData?.plan as SubscriptionPlan,
              status: subscriptionData?.status as SubscriptionStatus,
              expiresAt: String(subscriptionData?.expiresAt || ""),
              notes: String(subscriptionData?.notes || ""),
              updatedAt: String(subscriptionData?.updatedAt || ""),
              updatedBy: String(subscriptionData?.updatedBy || ""),
            }
          : null;
        return {
          tenant,
          facultyCount: facultySnap.size,
          pendingLeaveCount: leaveSnap.docs.filter(
            (item) => item.data().status === "pending",
          ).length,
          pendingProxyCount: proxySnap.docs.filter(
            (item) => item.data().status === "pendingReview",
          ).length,
          hasPublishedTimetable: !publicationSnap.empty,
          subscription,
        };
      }),
    )
      .then((result) => {
        if (!cancelled) setColleges(result);
      })
      .catch((cause: unknown) => {
        if (!cancelled)
          setLoadError(
            cause instanceof Error
              ? cause.message
              : "Could not load the platform dashboard.",
          );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspace.isPlatformAdmin, workspace.platformTenants]);

  const saveSubscription = async (
    college: CollegeSummary,
    form: HTMLFormElement,
  ) => {
    const values = new FormData(form);
    const plan = String(values.get("plan")) as SubscriptionPlan;
    const status = String(values.get("status")) as SubscriptionStatus;
    const expiresAt = String(values.get("expiresAt") || "");
    const notes = String(values.get("notes") || "").trim();
    setSavingId(college.tenant.id);
    setMessage("");
    try {
      const subscription: PlatformSubscription = {
        plan,
        status,
        expiresAt,
        notes,
        updatedAt: new Date().toISOString(),
        updatedBy: workspace.user?.uid || "",
      };
      await setDoc(doc(db(), "platformSubscriptions", college.tenant.id), {
        tenantId: college.tenant.id,
        ...subscription,
      });
      setColleges((current) =>
        current.map((item) =>
          item.tenant.id === college.tenant.id
            ? { ...item, subscription }
            : item,
        ),
      );
      setMessage(`Subscription saved for ${college.tenant.name}.`);
    } catch (cause) {
      setMessage(
        cause instanceof Error
          ? `Could not save subscription: ${cause.message}`
          : "Could not save subscription.",
      );
    } finally {
      setSavingId("");
    }
  };

  const openCollege = async (tenantId: string) => {
    await workspace.selectTenant(tenantId);
    await navigate({ to: "/" });
  };

  if (!workspace.isPlatformAdmin)
    return (
      <AppShell>
        <Card className="p-5 text-sm text-rose-700">
          This page is only available to the platform administrator.
        </Card>
      </AppShell>
    );

  const activeCount = colleges.filter(
    (item) => item.subscription?.status === "active",
  ).length;
  const trialCount = colleges.filter(
    (item) => item.subscription?.status === "trial",
  ).length;
  const totalPending = colleges.reduce(
    (sum, item) => sum + item.pendingLeaveCount + item.pendingProxyCount,
    0,
  );

  return (
    <AppShell>
      <PageHeader
        title="Platform dashboard"
        subtitle="Manage all college workspaces and manually track subscriptions. No online payments or Firebase billing are used."
      />
      {loadError && (
        <Card className="mb-4 border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          {loadError}
        </Card>
      )}
      {message && (
        <Card className="mb-4 border-indigo-200 bg-indigo-50 p-4 text-sm text-indigo-900">
          {message}
        </Card>
      )}
      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card className="p-4">
          <div className="text-2xl font-bold">{colleges.length}</div>
          <div className="text-sm text-slate-500">College workspaces</div>
        </Card>
        <Card className="p-4">
          <div className="text-2xl font-bold">{activeCount}</div>
          <div className="text-sm text-slate-500">Active subscriptions</div>
        </Card>
        <Card className="p-4">
          <div className="text-2xl font-bold">{trialCount}</div>
          <div className="text-sm text-slate-500">Trial subscriptions</div>
        </Card>
        <Card className="p-4">
          <div className="text-2xl font-bold">{totalPending}</div>
          <div className="text-sm text-slate-500">
            Pending leave / proxy reviews
          </div>
        </Card>
      </div>

      <div className="space-y-5">
        {loading && (
          <Card className="p-5 text-sm text-slate-500">
            Loading college workspaces…
          </Card>
        )}
        {!loading && !colleges.length && (
          <Card className="p-5 text-sm text-slate-600">
            No college workspaces yet. Use “Create college workspace” in the
            left sidebar.
          </Card>
        )}
        {colleges.map((college) => (
          <Card key={college.tenant.id} className="p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">{college.tenant.name}</h2>
                <p className="text-sm text-slate-500">
                  {college.tenant.institutionType === "school"
                    ? "School"
                    : "College"}
                  {college.tenant.academicYear
                    ? ` · Academic year ${college.tenant.academicYear}`
                    : ""}
                </p>
              </div>
              <Button onClick={() => void openCollege(college.tenant.id)}>
                Open full college workspace
              </Button>
            </div>
            <div className="my-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-md bg-slate-50 p-3 text-sm">
                <b>{college.facultyCount}</b> faculty profiles
              </div>
              <div className="rounded-md bg-slate-50 p-3 text-sm">
                <b>{college.hasPublishedTimetable ? "Yes" : "No"}</b> published
                timetable
              </div>
              <div className="rounded-md bg-slate-50 p-3 text-sm">
                <b>{college.pendingLeaveCount}</b> pending leave requests
              </div>
              <div className="rounded-md bg-slate-50 p-3 text-sm">
                <b>{college.pendingProxyCount}</b> proxy plans awaiting review
              </div>
            </div>

            <form
              className="grid gap-3 rounded-lg border border-indigo-100 bg-indigo-50/50 p-4 md:grid-cols-2 xl:grid-cols-5 xl:items-end"
              onSubmit={(event) => {
                event.preventDefault();
                void saveSubscription(college, event.currentTarget);
              }}
            >
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-slate-600">Plan</span>
                <select
                  name="plan"
                  defaultValue={college.subscription?.plan || "free"}
                  className="rounded-md border border-slate-300 bg-white px-3 py-2"
                >
                  <option value="free">Free</option>
                  <option value="standard">Standard</option>
                  <option value="premium">Premium</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-slate-600">Subscription status</span>
                <select
                  name="status"
                  defaultValue={college.subscription?.status || "trial"}
                  className="rounded-md border border-slate-300 bg-white px-3 py-2"
                >
                  <option value="trial">Trial</option>
                  <option value="active">Active</option>
                  <option value="paused">Paused</option>
                  <option value="expired">Expired</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-slate-600">Expiry date (optional)</span>
                <input
                  name="expiresAt"
                  type="date"
                  defaultValue={college.subscription?.expiresAt || ""}
                  className="rounded-md border border-slate-300 bg-white px-3 py-2"
                />
              </label>
              <label className="flex flex-col gap-1 text-sm xl:col-span-1">
                <span className="text-slate-600">Internal note</span>
                <input
                  name="notes"
                  defaultValue={college.subscription?.notes || ""}
                  className="rounded-md border border-slate-300 bg-white px-3 py-2"
                  placeholder="Optional"
                />
              </label>
              <Button type="submit" disabled={savingId === college.tenant.id}>
                {savingId === college.tenant.id
                  ? "Saving…"
                  : "Save subscription"}
              </Button>
            </form>
            <p className="mt-2 text-xs text-slate-500">
              Manual status only. This does not charge a college, renew a plan,
              or enable Firebase billing.
              {college.subscription?.updatedAt
                ? ` Last updated ${new Date(college.subscription.updatedAt).toLocaleString()}.`
                : " No subscription record saved yet."}
            </p>
          </Card>
        ))}
      </div>
    </AppShell>
  );
}
