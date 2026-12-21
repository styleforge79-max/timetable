import { Link, Outlet } from "@tanstack/react-router";
import type { ReactNode } from "react";

const NAV = [
  { to: "/", label: "Dashboard" },
  { to: "/rooms", label: "Rooms" },
  { to: "/batches", label: "Batches" },
  { to: "/subjects", label: "Subjects" },
  { to: "/faculties", label: "Faculties" },
  { to: "/timetable", label: "Timetable" },
  { to: "/manual", label: "Manual Timetable" },
  { to: "/proxy", label: "Proxy Timetable" },
  { to: "/saved", label: "Saved Timetables" },
  
  { to: "/special-day", label: "Special Day" },



];

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <aside className="fixed inset-y-0 left-0 w-60 bg-slate-900 text-slate-100 p-4 flex flex-col gap-1">
        <div className="text-lg font-semibold mb-4">CollegeTT</div>
        {NAV.map((n) => (
          <Link
            key={n.to}
            to={n.to}
            className="px-3 py-2 rounded-md text-sm hover:bg-slate-700 transition"
            activeProps={{ className: "px-3 py-2 rounded-md text-sm bg-indigo-600 text-white" }}
            activeOptions={{ exact: n.to === "/" }}
          >
            {n.label}
          </Link>
        ))}
        <div className="mt-auto text-xs text-slate-400 pt-4">
          Firebase: configure <code>src/lib/firebase.ts</code>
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
