import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AppShell } from "../components/AppShell";
import {
  PageHeader,
  Card,
  Button,
  Select,
  TextField,
  Modal,
} from "../components/ui-kit";
import { TimetableGrid } from "../components/TimetableGrid";
import { useCollection } from "../lib/useCollection";
import { useSingleDoc } from "../lib/useSingleDoc";
import {
  downloadProxyNoticeImage,
  type ProxyNoticeRow,
} from "../lib/proxyNoticeImage";
import type {
  Batch,
  Day,
  Faculty,
  ManualTimetable,
  ProxyTimetable,
  Room,
  SavedTimetable,
  Settings,
  Subject,
  TimetableEntry,
} from "../lib/types";
import { DAYS, DEFAULT_SETTINGS } from "../lib/types";
import { allSlots, normalizeSettings, toHM, toMin } from "../lib/scheduler";
import {
  dot,
  eligibleRooms,
  freeEligibleLabs,
  generateProxy,
  isUnsupervised,
  isValid,
  moveWithChain,
  substituteOptions,
  swapEntries,
  UNSUPERVISED_FACULTY_ID,
  validateDraft,
  type Draft,
  type ProxyChange,
  type ProxyStrategy,
  type SlotRef,
} from "../lib/manualEngine";
import {
  buildScopedViews,
  divisionOptionsOf,
  type ExportScope,
} from "../lib/exportViews";
import {
  exportGridViewsToExcel,
  exportGridViewsToPdf,
} from "../lib/gridExport";

export const Route = createFileRoute("/proxy")({
  head: () => ({
    meta: [
      { title: "Proxy / Substitute Timetable — College Timetable" },
      {
        name: "description",
        content:
          "Generate substitute timetables from a manual timetable when faculty are absent, with eligible-substitute suggestions and exact unresolved reasons.",
      },
      {
        property: "og:title",
        content: "Proxy / Substitute Timetable — College Timetable",
      },
      {
        property: "og:description",
        content:
          "Create multiple proxy versions from any manual timetable without ever changing the original.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: ProxyPage,
});

const DAY_INDEX = Object.fromEntries(DAYS.map((d, i) => [d, i])) as Record<
  Day,
  number
>;
const EMPTY_ENTRIES: TimetableEntry[] = [];
const EMPTY_PROXY_CHANGES: ProxyChange[] = [];

function ProxyPage() {
  const subjects = useCollection<Subject>("subjects");
  const faculties = useCollection<Faculty>("faculties");
  const rooms = useCollection<Room>("rooms");
  const batches = useCollection<Batch>("batches");
  const manuals = useCollection<ManualTimetable>("manualTimetables");
  const autoSaved = useCollection<SavedTimetable>("timetables");
  const proxies = useCollection<ProxyTimetable>("proxyTimetables");
  const settingsDoc = useSingleDoc<Settings>("settings", DEFAULT_SETTINGS);
  const cfg = useMemo(
    () => normalizeSettings(settingsDoc.doc as Partial<Settings>),
    [settingsDoc.doc],
  );

  const data = useMemo(
    () => ({
      subjects: subjects.items,
      faculties: faculties.items,
      rooms: rooms.items,
      batches: batches.items,
      labReservationRules: cfg.labReservationRules,
    }),
    [
      subjects.items,
      faculties.items,
      rooms.items,
      batches.items,
      cfg.labReservationRules,
    ],
  );
  const facultiesForDisplay = useMemo<Faculty[]>(
    () => [
      ...faculties.items,
      {
        id: UNSUPERVISED_FACULTY_ID,
        name: "Unsupervised Lab (No Faculty)",
        shift: "Morning",
      } as Faculty,
    ],
    [faculties.items],
  );
  const slots = useMemo(() => allSlots(cfg), [cfg]);
  const days = useMemo(
    () => DAYS.filter((d) => cfg.workingDays.includes(d)),
    [cfg],
  );

  const [manualId, setManualId] = useState("");
  const [scopeDay, setScopeDay] = useState<Day | "">("");
  const [proxyStrategy, setProxyStrategy] =
    useState<ProxyStrategy>("least-load");
  const [excludeVisiting, setExcludeVisiting] = useState(true);
  const [presentIds, setPresentIds] = useState<string[]>([]);
  const [touchedFaculty, setTouchedFaculty] = useState(false);
  const [proxyName, setProxyName] = useState("Proxy Version 1");
  const [current, setCurrent] = useState<ProxyTimetable | null>(null);
  const [entries, setEntries] = useState<TimetableEntry[]>([]);
  const [status, setStatus] = useState("");

  // On-screen view & filters
  const [tab, setTab] = useState<"compare" | "proxy" | "original" | "room">(
    "compare",
  );
  const [onlyChanged, setOnlyChanged] = useState(true);
  const [filterMode, setFilterMode] = useState<
    "all" | "division" | "batch" | "faculty"
  >("all");
  const [filterVal, setFilterVal] = useState("");
  const [viewRoomId, setViewRoomId] = useState("");

  const [editMode, setEditMode] = useState(false);
  const [moveId, setMoveId] = useState("");
  const [modal, setModal] = useState<{
    slot: SlotRef;
    entry: TimetableEntry;
  } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [exportScope, setExportScope] = useState<ExportScope>("all");
  const [exportTarget, setExportTarget] = useState("");
  const [exporting, setExporting] = useState("");

  /** Proxies can be built from a manual timetable OR a saved main (generated) one. */
  const manual = useMemo(() => {
    const m = manuals.items.find((x) => x.id === manualId);
    if (m)
      return {
        id: m.id,
        name: m.name,
        entries: m.entries || [],
        collegeName: m.collegeName,
        academicYear: m.academicYear,
      };
    const a = autoSaved.items.find((x) => x.id === manualId);
    return a
      ? {
          id: a.id,
          name: `${a.name} (Main)`,
          entries: a.entries || [],
          collegeName: a.collegeName,
          academicYear: a.academicYear,
        }
      : null;
  }, [manualId, manuals.items, autoSaved.items]);
  const source = manual?.entries ?? EMPTY_ENTRIES;

  /** Faculties actually used by the selected timetable. */
  const usedFaculties = useMemo(() => {
    const ids = new Set(
      source.map((e) => e.facultyId).filter((id) => !isUnsupervised(id)),
    );
    return faculties.items.filter((f) => ids.has(f.id));
  }, [source, faculties.items]);

  useEffect(() => {
    if (touchedFaculty) return;
    setPresentIds(usedFaculties.map((f) => f.id));
  }, [usedFaculties, touchedFaculty]);

  const absentIds = usedFaculties
    .filter((f) => !presentIds.includes(f.id))
    .map((f) => f.id);

  const togglePresent = (id: string) => {
    setTouchedFaculty(true);
    setPresentIds((p) =>
      p.includes(id) ? p.filter((x) => x !== id) : [...p, id],
    );
  };

  const facName = (id?: string) =>
    isUnsupervised(id)
      ? "Unsupervised Lab (No Faculty)"
      : faculties.items.find((f) => f.id === id)?.name || "—";
  const subjName = (id: string) =>
    subjects.items.find((s) => s.id === id)?.name || "—";
  const roomName = (id: string) =>
    rooms.items.find((r) => r.id === id)?.name || "—";
  const batchName = useCallback(
    (id: string) => batches.items.find((b) => b.id === id)?.name || "—",
    [batches.items],
  );

  const onScreenDivisions = useMemo(
    () =>
      batches.items.flatMap((b) => {
        if (!b.divisions?.length) return [{ value: `${b.id}|`, label: b.name }];
        return b.divisions.map((d) => ({
          value: `${b.id}|${d.name}`,
          label: `${b.name} • ${d.name}`,
        }));
      }),
    [batches.items],
  );

  const generate = () => {
    if (!manual) {
      setStatus("Select a source timetable first.");
      return;
    }
    if (!absentIds.length) {
      setStatus("Uncheck at least one faculty to mark them absent.");
      return;
    }
    const out = generateProxy(data, source, absentIds, scopeDay, {
      strategy: proxyStrategy,
      excludeVisiting,
    });
    const proxy: ProxyTimetable = {
      id: "",
      name: proxyName || "Proxy",
      manualId: manual.id,
      manualName: manual.name,
      day: scopeDay,
      absentFacultyIds: absentIds,
      entries: out.entries,
      changes: out.changes as ProxyTimetable["changes"],
    };
    setCurrent(proxy);
    setEntries(out.entries);
    setOnlyChanged(true);
    setTab("compare");
    const mergedCount = out.changes.filter((c) => c.status === "Merged").length;
    const stratLabel =
      proxyStrategy === "least-load" ? "Least Daily Load" : "Same-Class First";
    setStatus(
      mergedCount
        ? `Proxy generated [${stratLabel}] (${mergedCount} split group(s) auto-merged). Original timetable is untouched.`
        : `Proxy generated [${stratLabel}]. Original timetable is untouched.`,
    );
  };

  const loadProxy = (p: ProxyTimetable) => {
    setCurrent(p);
    setEntries(p.entries || []);
    setManualId(p.manualId);
    setProxyName(p.name);
    setScopeDay((p.day as Day) || "");
    setTouchedFaculty(true);
    const ids = new Set(p.absentFacultyIds || []);
    setPresentIds(
      faculties.items.filter((f) => !ids.has(f.id)).map((f) => f.id),
    );
    setOnlyChanged(true);
    setTab("compare");
    setStatus(`Loaded ${p.name}.`);
  };

  const saveProxy = async () => {
    if (!current) return;
    const payload = {
      name: proxyName || current.name,
      manualId: current.manualId,
      manualName: current.manualName,
      day: (current.day || "") as Day | "",
      absentFacultyIds: current.absentFacultyIds,
      entries,
      changes: current.changes,
      updatedAt: new Date().toISOString(),
    };
    if (current.id) await proxies.update(current.id, payload);
    else
      await proxies.add({
        ...payload,
        createdAt: new Date().toISOString(),
      } as Omit<ProxyTimetable, "id">);
    setStatus("Proxy version saved as a separate timetable.");
  };

  const changes =
    (current?.changes as ProxyChange[] | undefined) ?? EMPTY_PROXY_CHANGES;
  const changeById = useMemo(
    () => new Map(changes.map((c) => [c.entryId, c])),
    [changes],
  );
  const substituted = changes.filter((c) => c.status === "Substituted");
  const mergedChanges = changes.filter((c) => c.status === "Merged");
  const unsupervisedCount = substituted.filter((c) =>
    isUnsupervised(c.substituteFacultyId),
  ).length;
  const unresolved = changes.filter((c) => c.status === "Unresolved");

  const isAffected = useCallback(
    (id: string) => {
      const status = changeById.get(id)?.status;
      return (
        status === "Substituted" ||
        status === "Unresolved" ||
        status === "Merged"
      );
    },
    [changeById],
  );

  // ---- proxy editing (never touches the original timetable) ----
  const openEdit = (entry: TimetableEntry) => {
    if (!editMode) return;
    if (moveId && moveId !== entry.id) {
      const res = swapEntries(data, entries, moveId, entry.id, toHM);
      setStatus(res.ok ? "Lectures swapped." : res.reason || "Swap failed.");
      if (res.ok) setEntries(res.entries);
      setMoveId("");
      return;
    }
    setDraft({
      subjectId: entry.subjectId,
      facultyId: entry.facultyId,
      batchId: entry.batchId,
      divisionName: entry.divisionName || "",
      subGroup: entry.subGroup || "",
      roomId: entry.roomId,
      isLab: entry.isLab,
    });
    setModal({
      slot: {
        day: entry.day,
        start: toMin(entry.start),
        end: toMin(entry.end),
      },
      entry,
    });
  };

  const handleCellClick = (slot: SlotRef) => {
    if (!moveId) return;
    const res = moveWithChain(data, entries, moveId, slot, slots, days, toHM);
    setStatus(res.ok ? res.steps.join(" → ") : res.reason || "Move failed.");
    if (res.ok) setEntries(res.entries);
    setMoveId("");
  };

  const modalChecks =
    modal && draft
      ? validateDraft(data, entries, draft, modal.slot, modal.entry.id)
      : [];
  const modalRooms =
    modal && draft ? eligibleRooms(data, draft, modal.slot) : [];
  const modalFreeLabs = modal
    ? freeEligibleLabs(data, entries, modal.entry)
    : [];
  const options = modal
    ? substituteOptions(data, entries, modal.entry, absentIds, source, {
        strategy: proxyStrategy,
        excludeVisiting,
      })
    : [];

  const applyEdit = () => {
    if (!modal || !draft) return;
    setEntries((list) =>
      list.map((e) => (e.id === modal.entry.id ? { ...e, ...draft } : e)),
    );
    setCurrent(
      (c) =>
        c && {
          ...c,
          changes: c.changes.map((ch) => {
            if (ch.entryId !== modal.entry.id) return ch;
            const changed = draft.facultyId !== ch.originalFacultyId;
            return changed
              ? {
                  ...ch,
                  status: "Substituted" as const,
                  substituteFacultyId: draft.facultyId,
                  reasons: undefined,
                }
              : {
                  ...ch,
                  status: "Unchanged" as const,
                  substituteFacultyId: undefined,
                };
          }),
        },
    );
    setModal(null);
    setStatus("Proxy lecture updated.");
  };

  const removeLecture = () => {
    if (!modal) return;
    setEntries((list) => list.filter((e) => e.id !== modal.entry.id));
    setModal(null);
    setStatus("Lecture removed from this proxy only.");
  };

  const activeScopeDay = (current?.day || scopeDay) as Day | "";
  const visibleDays = useMemo(
    () => (activeScopeDay ? days.filter((d) => d === activeScopeDay) : days),
    [activeScopeDay, days],
  );

  const applyCommonFilters = useCallback(
    (list: TimetableEntry[], allowOnlyChanged: boolean) => {
      let out = list;
      if (activeScopeDay) out = out.filter((e) => e.day === activeScopeDay);
      if (allowOnlyChanged && onlyChanged)
        out = out.filter((e) => isAffected(e.id));
      if (filterMode === "division" && filterVal) {
        const [bId, dName] = filterVal.split("|");
        out = out.filter(
          (e) => e.batchId === bId && (e.divisionName || "") === dName,
        );
      } else if (filterMode === "batch" && filterVal) {
        out = out.filter((e) => e.batchId === filterVal);
      } else if (filterMode === "faculty" && filterVal) {
        out = out.filter((e) => e.facultyId === filterVal);
      }
      return out;
    },
    [activeScopeDay, onlyChanged, filterMode, filterVal, isAffected],
  );

  const compareEntries = useMemo(() => {
    const mergedEntries = mergedChanges
      .map((c) => source.find((s) => s.id === c.entryId))
      .filter((x): x is TimetableEntry => !!x);
    const combined = [...entries, ...mergedEntries];
    const list = applyCommonFilters(combined, true);
    return [...list].sort(
      (a, b) =>
        (DAY_INDEX[a.day] ?? 9) - (DAY_INDEX[b.day] ?? 9) ||
        toMin(a.start) - toMin(b.start) ||
        batchName(a.batchId).localeCompare(batchName(b.batchId)) ||
        (a.divisionName || "").localeCompare(b.divisionName || "") ||
        (a.subGroup || "").localeCompare(b.subGroup || ""),
    );
  }, [entries, mergedChanges, source, applyCommonFilters, batchName]);

  const viewEntries = useMemo(() => {
    if (tab === "original") return applyCommonFilters(source, false);
    if (tab === "room") {
      let list = activeScopeDay
        ? entries.filter((e) => e.day === activeScopeDay)
        : entries;
      if (viewRoomId) list = list.filter((e) => e.roomId === viewRoomId);
      return list;
    }
    return applyCommonFilters(entries, true);
  }, [tab, source, entries, activeScopeDay, viewRoomId, applyCommonFilters]);

  const copyWhatsAppNotice = async () => {
    const affected = entries
      .filter(
        (e) =>
          isAffected(e.id) && (!activeScopeDay || e.day === activeScopeDay),
      )
      .sort(
        (a, b) =>
          (DAY_INDEX[a.day] ?? 9) - (DAY_INDEX[b.day] ?? 9) ||
          toMin(a.start) - toMin(b.start),
      );

    if (!affected.length) {
      setStatus("No proxy changes to copy.");
      return;
    }

    const header = `*Proxy Notice — ${proxyName}${activeScopeDay ? ` (${activeScopeDay})` : ""}*`;
    const absentLine = `Absent: ${absentIds.map((id) => facName(id)).join(", ")}`;
    const lines = affected.map((e) => {
      const ch = changeById.get(e.id);
      const cls = [batchName(e.batchId), e.divisionName, e.subGroup || ch?.note]
        .filter(Boolean)
        .join(" ");
      const sub = `${subjName(e.subjectId)}${e.isLab ? " (Lab)" : ""}`;
      const assigned =
        ch?.status === "Unresolved"
          ? "⚠ UNRESOLVED"
          : isUnsupervised(e.facultyId)
            ? `Unsupervised Lab (${roomName(e.roomId)})`
            : `${facName(e.facultyId)} (Room ${roomName(e.roomId)})`;
      return `• ${activeScopeDay ? "" : `${e.day} `}${e.start}–${e.end} | *${cls}* | ${sub} → *${assigned}*`;
    });
    const text = [header, absentLine, "", ...lines].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setStatus("WhatsApp Proxy Notice copied to clipboard.");
    } catch {
      setStatus(
        "Clipboard copy blocked by browser — please copy from the Compare table.",
      );
    }
  };

  const downloadWhatsAppImage = () => {
    const affected = entries
      .filter(
        (e) =>
          isAffected(e.id) && (!activeScopeDay || e.day === activeScopeDay),
      )
      .sort(
        (a, b) =>
          (DAY_INDEX[a.day] ?? 9) - (DAY_INDEX[b.day] ?? 9) ||
          toMin(a.start) - toMin(b.start),
      );

    if (!affected.length) {
      setStatus("No proxy changes to export as image.");
      return;
    }

    const rows: ProxyNoticeRow[] = affected.map((e) => {
      const ch = changeById.get(e.id);
      const unsup = isUnsupervised(e.facultyId);
      return {
        day: e.day,
        time: `${e.start}–${e.end}`,
        classLabel: [
          batchName(e.batchId),
          e.divisionName,
          e.subGroup || ch?.note,
        ]
          .filter(Boolean)
          .join(" • "),
        subject: `${subjName(e.subjectId)}${e.isLab ? " (Lab)" : ""}`,
        originalFaculty: facName(ch?.originalFacultyId || e.facultyId),
        proxyFaculty: facName(e.facultyId),
        room: roomName(e.roomId),
        status: unsup
          ? "Unsupervised Lab"
          : ch?.status === "Unresolved"
            ? "Unresolved"
            : "Substituted",
      };
    });

    downloadProxyNoticeImage({
      collegeName: manual?.collegeName || "College Timetable",
      title: proxyName || "Proxy Notice",
      dayLabel: activeScopeDay || "Weekly",
      absentNames: absentIds.map((id) => facName(id)),
      rows,
      filename: `proxy-notice-${(activeScopeDay || "week").toLowerCase()}.png`,
    });
    setStatus("WhatsApp Proxy Notice image downloaded.");
  };

  const runExport = async (kind: "pdf" | "excel") => {
    setExporting(kind);
    try {
      const exportList = activeScopeDay
        ? entries.filter((e) => e.day === activeScopeDay)
        : entries;
      const views = buildScopedViews(
        {
          entries: exportList,
          slots,
          days: visibleDays,
          subjects: subjects.items,
          faculties: facultiesForDisplay,
          rooms: rooms.items,
          batches: batches.items,
          recess: { start: cfg.recessStart, end: cfg.recessEnd },
          subtitle: `${proxyName} (Proxy of ${current?.manualName || ""})`,
        },
        exportScope,
        exportTarget,
      );
      const meta = {
        collegeName: manual?.collegeName || "College Timetable",
        academicYear: manual?.academicYear || "",
        timetableName: `${proxyName} (Proxy)`,
      };
      if (kind === "pdf")
        await exportGridViewsToPdf(
          views,
          meta,
          `proxy-timetable-${exportScope}.pdf`,
        );
      else
        await exportGridViewsToExcel(
          views,
          meta,
          `proxy-timetable-${exportScope}.xlsx`,
        );
    } finally {
      setExporting("");
    }
  };

  const divisionOptions = useMemo(
    () => divisionOptionsOf(batches.items),
    [batches.items],
  );
  const targetOptions = () => {
    if (exportScope === "division") return divisionOptions;
    if (exportScope === "batch")
      return batches.items.map((b) => ({ value: b.id, label: b.name }));
    if (exportScope === "faculty")
      return faculties.items.map((f) => ({ value: f.id, label: f.name }));
    if (exportScope === "room")
      return rooms.items.map((r) => ({ value: r.id, label: r.name }));
    return [];
  };

  return (
    <AppShell>
      <div className="no-print">
        <PageHeader
          title="Proxy / Substitute Timetable"
          subtitle="Generate substitute versions from any manual or main timetable. The original is never modified."
          actions={
            <Button onClick={saveProxy} disabled={!current}>
              Save Proxy Version
            </Button>
          }
        />
      </div>

      <Card className="no-print p-5 mb-6">
        <div className="grid md:grid-cols-4 gap-3">
          <Select
            label="Source timetable"
            value={manualId}
            onChange={(e) => {
              setManualId(e.target.value);
              setTouchedFaculty(false);
              setCurrent(null);
              setEntries([]);
            }}
          >
            <option value="">Select</option>
            {!!manuals.items.length && (
              <optgroup label="Manual timetables">
                {manuals.items.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </optgroup>
            )}
            {!!autoSaved.items.length && (
              <optgroup label="Main (generated) timetables">
                {autoSaved.items.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </optgroup>
            )}
          </Select>
          <Select
            label="Absence applies to"
            value={scopeDay}
            onChange={(e) => setScopeDay(e.target.value as Day | "")}
          >
            <option value="">Whole week</option>
            {DAYS.map((d) => (
              <option key={d} value={d}>
                {d} only
              </option>
            ))}
          </Select>
          <TextField
            label="Proxy version name"
            value={proxyName}
            onChange={(e) => setProxyName(e.target.value)}
          />
          <Select
            label="Load existing proxy"
            value={current?.id || ""}
            onChange={(e) => {
              const p = proxies.items.find((x) => x.id === e.target.value);
              if (p) loadProxy(p);
            }}
          >
            <option value="">—</option>
            {proxies.items.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {p.manualName}
              </option>
            ))}
          </Select>
        </div>

        <div className="mt-3 grid md:grid-cols-2 gap-3 items-end">
          <Select
            label="Proxy assignment strategy"
            value={proxyStrategy}
            onChange={(e) => setProxyStrategy(e.target.value as ProxyStrategy)}
          >
            <option value="least-load">
              Least Daily Load (Free faculty with fewest lectures today)
            </option>
            <option value="same-class">
              Same-Class First (P1 → P2 → P3 → P4 Lab)
            </option>
          </Select>
          <label className="flex items-center gap-2 text-sm pb-2 cursor-pointer">
            <input
              type="checkbox"
              className="accent-indigo-600"
              checked={excludeVisiting}
              onChange={(e) => setExcludeVisiting(e.target.checked)}
            />
            Exclude Visiting faculty from auto-proxy
          </label>
        </div>

        {!!usedFaculties.length && (
          <div className="mt-4">
            <div className="flex items-center gap-3 mb-2">
              <div className="text-sm font-semibold">
                Faculty in this timetable
              </div>
              <Button
                variant="secondary"
                onClick={() => {
                  setTouchedFaculty(true);
                  setPresentIds(usedFaculties.map((f) => f.id));
                }}
              >
                All available
              </Button>
              <span className="text-xs text-slate-500">
                Unchecked = absent for this proxy
                {scopeDay ? ` on ${scopeDay}` : ""}.
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {usedFaculties.map((f) => (
                <label
                  key={f.id}
                  className={`px-2.5 py-1.5 rounded border text-sm cursor-pointer ${presentIds.includes(f.id) ? "bg-white text-slate-700" : "bg-red-50 border-red-300 text-red-700"}`}
                >
                  <input
                    type="checkbox"
                    className="mr-2"
                    checked={presentIds.includes(f.id)}
                    onChange={() => togglePresent(f.id)}
                  />
                  {f.name}
                </label>
              ))}
            </div>
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button onClick={generate} disabled={!manual}>
            Create Proxy Timetable
          </Button>
          <Button
            variant={editMode ? "primary" : "secondary"}
            onClick={() => {
              setEditMode(!editMode);
              setMoveId("");
            }}
            disabled={!current}
          >
            {editMode ? "Edit proxy: ON" : "Edit Proxy Timetable"}
          </Button>
          <Button
            variant="secondary"
            onClick={copyWhatsAppNotice}
            disabled={!current}
          >
            Copy WhatsApp Notice
          </Button>
          <Button
            variant="secondary"
            onClick={downloadWhatsAppImage}
            disabled={!current}
          >
            Download Image (WhatsApp)
          </Button>
          <Button
            variant="secondary"
            onClick={() => window.print()}
            disabled={!current}
          >
            Print
          </Button>
          {status && <span className="text-xs text-slate-600">{status}</span>}
        </div>
      </Card>

      {current && (
        <Card className="no-print p-5 mb-6">
          <div className="grid grid-cols-2 md:grid-cols-5 gap-4 text-center">
            <div>
              <div className="text-2xl font-bold text-red-600">
                {current.absentFacultyIds.length}
              </div>
              <div className="text-xs text-slate-500">Absent faculty</div>
            </div>
            <div>
              <div className="text-2xl font-bold text-slate-800">
                {substituted.length + mergedChanges.length + unresolved.length}
              </div>
              <div className="text-xs text-slate-500">Affected lectures</div>
            </div>
            <div>
              <div className="text-2xl font-bold text-emerald-600">
                {substituted.length - unsupervisedCount}
                {mergedChanges.length
                  ? ` (+${mergedChanges.length} merged)`
                  : ""}
              </div>
              <div className="text-xs text-slate-500">Faculty substituted</div>
            </div>
            <div>
              <div className="text-2xl font-bold text-indigo-600">
                {unsupervisedCount}
              </div>
              <div className="text-xs text-slate-500">Unsupervised Lab</div>
            </div>
            <div>
              <div className="text-2xl font-bold text-amber-600">
                {unresolved.length}
              </div>
              <div className="text-xs text-slate-500">Unresolved</div>
            </div>
          </div>
        </Card>
      )}

      {!!unresolved.length && (
        <Card className="no-print p-5 mb-6 border-amber-300">
          <h2 className="font-semibold mb-3 text-amber-800">
            Unresolved lectures — nothing was deleted
          </h2>
          <div className="space-y-3">
            {unresolved.map((c) => {
              const e = entries.find((x) => x.id === c.entryId);
              if (!e) return null;
              return (
                <div
                  key={c.entryId}
                  className="border rounded-lg p-3 bg-amber-50 text-sm"
                >
                  <div className="font-semibold">
                    {subjName(e.subjectId)}
                    {e.isLab ? " (Lab)" : ""} · {batchName(e.batchId)}{" "}
                    {e.divisionName} {e.subGroup} · {e.day} {e.start}–{e.end} ·{" "}
                    {roomName(e.roomId)}
                  </div>
                  <div className="text-xs text-slate-600 mt-1">
                    Original faculty: {facName(c.originalFacultyId)}
                  </div>
                  <div className="mt-2 text-xs">
                    <b>Why no substitute was found:</b>
                    <ul className="list-disc pl-5">
                      {(c.reasons || []).map((r, i) => (
                        <li key={i}>{r}</li>
                      ))}
                    </ul>
                  </div>
                  <div className="mt-2 text-xs">
                    <b>Possible solutions:</b>
                    <ul className="list-disc pl-5">
                      {(c.suggestions || []).map((r, i) => (
                        <li key={i}>{r}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      <Card className="print-area p-5 mb-6">
        <div className="no-print flex flex-wrap gap-3 items-end mb-4">
          <div className="flex flex-wrap gap-1">
            <Button
              variant={tab === "compare" ? "primary" : "secondary"}
              onClick={() => setTab("compare")}
            >
              Proxy List (Clean)
            </Button>
            <Button
              variant={tab === "proxy" ? "primary" : "secondary"}
              onClick={() => setTab("proxy")}
            >
              Grid View
            </Button>
            <Button
              variant={tab === "original" ? "primary" : "secondary"}
              onClick={() => setTab("original")}
            >
              Original
            </Button>
            <Button
              variant={tab === "room" ? "primary" : "secondary"}
              onClick={() => setTab("room")}
            >
              Room-wise
            </Button>
          </div>

          {tab !== "room" && (
            <>
              <Select
                label="Filter by"
                value={filterMode}
                onChange={(e) => {
                  setFilterMode(e.target.value as typeof filterMode);
                  setFilterVal("");
                }}
              >
                <option value="all">All classes</option>
                <option value="division">Division-wise</option>
                <option value="batch">Class / Batch-wise</option>
                <option value="faculty">Faculty-wise</option>
              </Select>
              {filterMode === "division" && (
                <Select
                  label="Division"
                  value={filterVal}
                  onChange={(e) => setFilterVal(e.target.value)}
                >
                  <option value="">All divisions</option>
                  {onScreenDivisions.map((d) => (
                    <option key={d.value} value={d.value}>
                      {d.label}
                    </option>
                  ))}
                </Select>
              )}
              {filterMode === "batch" && (
                <Select
                  label="Class / Batch"
                  value={filterVal}
                  onChange={(e) => setFilterVal(e.target.value)}
                >
                  <option value="">All batches</option>
                  {batches.items.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </Select>
              )}
              {filterMode === "faculty" && (
                <Select
                  label="Faculty"
                  value={filterVal}
                  onChange={(e) => setFilterVal(e.target.value)}
                >
                  <option value="">All faculties</option>
                  {facultiesForDisplay.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </Select>
              )}
            </>
          )}

          {(tab === "compare" || tab === "proxy") && (
            <label className="flex items-center gap-2 text-xs font-medium pb-2 cursor-pointer">
              <input
                type="checkbox"
                className="accent-indigo-600"
                checked={onlyChanged}
                onChange={(e) => setOnlyChanged(e.target.checked)}
              />
              Show only proxy / changed lectures
            </label>
          )}

          {tab === "room" && (
            <Select
              label="Room"
              value={viewRoomId}
              onChange={(e) => setViewRoomId(e.target.value)}
            >
              <option value="">All rooms</option>
              {rooms.items.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
          )}
        </div>

        {tab === "compare" ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="bg-slate-100 text-left">
                  {[
                    "Day",
                    "Time",
                    "Class",
                    "Division",
                    "Group",
                    "Subject",
                    "Original faculty",
                    "Proxy faculty",
                    "Room",
                    "Status",
                    ...(editMode ? ["Action"] : []),
                  ].map((h) => (
                    <th key={h} className="border px-2 py-1.5">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {compareEntries.map((e) => {
                  const ch = changeById.get(e.id);
                  const isMerged = ch?.status === "Merged";
                  const hostEntry =
                    isMerged && ch?.mergedWithEntryId
                      ? entries.find((x) => x.id === ch.mergedWithEntryId)
                      : undefined;
                  const displaySubjectId = hostEntry
                    ? hostEntry.subjectId
                    : e.subjectId;
                  const displayFacultyId = isMerged
                    ? ch?.substituteFacultyId ||
                      hostEntry?.facultyId ||
                      e.facultyId
                    : e.facultyId;
                  const displayRoomId = hostEntry ? hostEntry.roomId : e.roomId;
                  const unsup = isUnsupervised(displayFacultyId);

                  return (
                    <tr
                      key={e.id}
                      className={
                        isMerged
                          ? "bg-purple-50"
                          : unsup
                            ? "bg-indigo-50"
                            : ch?.status === "Substituted"
                              ? "bg-emerald-50"
                              : ch?.status === "Unresolved"
                                ? "bg-amber-50"
                                : ""
                      }
                    >
                      <td className="border px-2 py-1 font-medium">{e.day}</td>
                      <td className="border px-2 py-1 whitespace-nowrap">
                        {e.start}–{e.end}
                      </td>
                      <td className="border px-2 py-1">
                        {batchName(e.batchId)}
                      </td>
                      <td className="border px-2 py-1">
                        {e.divisionName || "—"}
                      </td>
                      <td className="border px-2 py-1">
                        {e.subGroup || ch?.note || "Entire Division"}
                      </td>
                      <td className="border px-2 py-1">
                        {subjName(displaySubjectId)}
                        {e.isLab && !isMerged ? " (Lab)" : ""}
                      </td>
                      <td className="border px-2 py-1 text-red-700">
                        {facName(ch?.originalFacultyId || e.facultyId)}
                      </td>
                      <td className="border px-2 py-1 font-semibold">
                        {facName(displayFacultyId)}
                      </td>
                      <td className="border px-2 py-1 font-medium">
                        {roomName(displayRoomId)}
                      </td>
                      <td className="border px-2 py-1">
                        {isMerged
                          ? "🔗 Merged (Common Lecture)"
                          : unsup
                            ? "🧪 Unsupervised Lab"
                            : ch?.status === "Substituted"
                              ? `🔄 Substituted${ch.note ? ` · ${ch.note}` : ""}`
                              : ch?.status === "Unresolved"
                                ? "⚠ Unresolved"
                                : "Unchanged"}
                      </td>
                      {editMode && (
                        <td className="border px-2 py-1 no-print">
                          {!isMerged && (
                            <Button
                              variant="secondary"
                              onClick={() => openEdit(e)}
                            >
                              Edit
                            </Button>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
                {!compareEntries.length && (
                  <tr>
                    <td
                      className="px-2 py-4 text-slate-500 text-center"
                      colSpan={editMode ? 11 : 10}
                    >
                      {entries.length
                        ? "No proxy changes match this filter. Uncheck 'Show only proxy / changed lectures' to view full timetable."
                        : "Generate a proxy to see the substitute list."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <TimetableGrid
            entries={viewEntries}
            slots={slots}
            days={visibleDays}
            subjects={subjects.items}
            faculties={facultiesForDisplay}
            rooms={rooms.items}
            batches={batches.items}
            recess={{ start: cfg.recessStart, end: cfg.recessEnd }}
            freeLabel={tab === "room" && viewRoomId ? "FREE" : undefined}
            hideRoom={tab === "room" && !!viewRoomId}
            selectedId={moveId}
            onCellClick={
              editMode && tab !== "original" ? handleCellClick : undefined
            }
            onEntryClick={editMode && tab !== "original" ? openEdit : undefined}
            badge={
              tab === "original"
                ? undefined
                : (e) => {
                    if (isUnsupervised(e.facultyId))
                      return (
                        <span className="mt-0.5 inline-block px-1 rounded bg-indigo-600 text-white text-[10px]">
                          🧪 UNSUPERVISED LAB
                        </span>
                      );
                    const ch = changeById.get(e.id);
                    if (ch?.status === "Substituted") {
                      return (
                        <span className="mt-0.5 inline-block px-1 rounded bg-emerald-600 text-white text-[10px]">
                          {ch.note
                            ? `🔗 ${ch.note.toUpperCase()}`
                            : "🔄 SUBSTITUTE"}
                        </span>
                      );
                    }
                    if (ch?.status === "Unresolved")
                      return (
                        <span className="mt-0.5 inline-block px-1 rounded bg-amber-500 text-white text-[10px]">
                          ⚠ UNRESOLVED
                        </span>
                      );
                    return null;
                  }
            }
          />
        )}
      </Card>

      <Card className="no-print p-5">
        <h2 className="font-semibold mb-3">Download / Export</h2>
        <div className="flex flex-wrap gap-3 items-end">
          <Select
            label="Scope"
            value={exportScope}
            onChange={(e) => {
              setExportScope(e.target.value as ExportScope);
              setExportTarget("");
            }}
          >
            <option value="all">All timetables</option>
            <option value="division">Division-wise</option>
            <option value="batch">Class / Batch-wise</option>
            <option value="faculty">Faculty-wise</option>
            <option value="room">Room-wise</option>
          </Select>
          {exportScope !== "all" && (
            <Select
              label="Target"
              value={exportTarget}
              onChange={(e) => setExportTarget(e.target.value)}
            >
              <option value="">All</option>
              {targetOptions().map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          )}
          <Button
            onClick={() => runExport("pdf")}
            disabled={!!exporting || !entries.length}
          >
            {exporting === "pdf" ? "Building PDF…" : "Download PDF"}
          </Button>
          <Button
            variant="secondary"
            onClick={() => runExport("excel")}
            disabled={!!exporting || !entries.length}
          >
            {exporting === "excel" ? "Building Excel…" : "Download Excel"}
          </Button>
        </div>
      </Card>

      <Modal
        open={!!modal}
        onClose={() => setModal(null)}
        title="Edit proxy lecture"
        footer={
          <div className="flex justify-between w-full gap-2">
            <div className="flex gap-2">
              <Button variant="danger" onClick={removeLecture}>
                Remove
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  if (modal) {
                    setMoveId(modal.entry.id);
                    setModal(null);
                    setStatus("Pick a target slot or another lecture.");
                  }
                }}
              >
                Move / Swap
              </Button>
            </div>
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => setModal(null)}>
                Cancel
              </Button>
              <Button onClick={applyEdit} disabled={!isValid(modalChecks)}>
                Apply
              </Button>
            </div>
          </div>
        }
      >
        {modal && draft && (
          <div className="space-y-3">
            <div className="text-sm text-slate-600">
              {subjName(modal.entry.subjectId)}
              {draft.isLab ? " (Lab)" : ""} · {batchName(modal.entry.batchId)}{" "}
              {modal.entry.divisionName} · {modal.slot.day}{" "}
              {toHM(modal.slot.start)}–{toHM(modal.slot.end)}
            </div>

            {!!modalFreeLabs.length && (
              <div className="border rounded-lg p-2.5 bg-indigo-50 border-indigo-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-indigo-900 font-medium">
                  Free eligible lab available:{" "}
                  {modalFreeLabs.map((l) => l.name).join(", ")}
                </span>
                <div className="flex gap-1.5">
                  {modalFreeLabs.map((lab) => (
                    <Button
                      key={lab.id}
                      variant="secondary"
                      onClick={() =>
                        setDraft({ ...draft, isLab: true, roomId: lab.id })
                      }
                    >
                      Use {lab.name}
                    </Button>
                  ))}
                  {draft.isLab && !modal.entry.isLab && (
                    <Button
                      variant="secondary"
                      onClick={() =>
                        setDraft({
                          ...draft,
                          isLab: false,
                          roomId: modal.entry.roomId,
                          facultyId: isUnsupervised(draft.facultyId)
                            ? modal.entry.facultyId
                            : draft.facultyId,
                        })
                      }
                    >
                      Back to Theory Room
                    </Button>
                  )}
                </div>
              </div>
            )}

            <div className="border rounded-lg p-3 bg-slate-50">
              <div className="text-xs font-semibold text-slate-600 mb-2">
                {proxyStrategy === "least-load"
                  ? "Possible substitutes (Sorted by: Fewest lectures today → No back-to-back → Same-class)"
                  : "Possible substitutes (Priority: P1 → P2 → P3 → P4 Lab)"}
              </div>
              <ul className="space-y-1 text-sm max-h-48 overflow-auto">
                {options.map((o) => (
                  <li key={o.facultyId}>
                    <button
                      type="button"
                      disabled={o.state !== "ok"}
                      onClick={() => {
                        if (o.isUnsupervised && o.labRoomId) {
                          setDraft({
                            ...draft,
                            facultyId: UNSUPERVISED_FACULTY_ID,
                            roomId: o.labRoomId,
                            isLab: true,
                          });
                        } else {
                          setDraft({ ...draft, facultyId: o.facultyId });
                        }
                      }}
                      className={`text-left w-full px-1 rounded ${o.state === "ok" ? "hover:bg-emerald-50" : "opacity-70 cursor-not-allowed"} ${draft.facultyId === o.facultyId ? "bg-emerald-100" : ""}`}
                    >
                      {dot(o.state)} {o.name} — {o.message}
                    </button>
                  </li>
                ))}
                {!options.length && (
                  <li className="text-slate-500">
                    No other faculty configured.
                  </li>
                )}
              </ul>
            </div>

            <div className="grid sm:grid-cols-2 gap-3">
              <Select
                label="Faculty"
                value={draft.facultyId}
                onChange={(e) => {
                  const nextFac = e.target.value;
                  if (isUnsupervised(nextFac) && modalFreeLabs.length) {
                    setDraft({
                      ...draft,
                      facultyId: nextFac,
                      isLab: true,
                      roomId: modalFreeLabs[0].id,
                    });
                  } else {
                    setDraft({ ...draft, facultyId: nextFac });
                  }
                }}
              >
                {faculties.items.map((f) => {
                  const dayCount = entries.filter(
                    (e) =>
                      e.id !== modal.entry.id &&
                      e.facultyId === f.id &&
                      e.day === modal.slot.day,
                  ).length;
                  const isAbsent = absentIds.includes(f.id);
                  return (
                    <option key={f.id} value={f.id}>
                      {f.name} ({dayCount} lec today
                      {isAbsent ? " · Absent" : ""})
                    </option>
                  );
                })}
                <option value={UNSUPERVISED_FACULTY_ID}>
                  Unsupervised Lab (No Faculty)
                </option>
              </Select>
              <Select
                label="Room"
                value={draft.roomId}
                onChange={(e) => setDraft({ ...draft, roomId: e.target.value })}
              >
                <option value="">Select</option>
                {modalRooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </Select>
            </div>

            <div className="border rounded-lg p-3 bg-slate-50">
              <div className="text-xs font-semibold text-slate-600 mb-2">
                Live availability
              </div>
              <ul className="space-y-1 text-sm">
                {modalChecks.map((c) => (
                  <li key={c.label}>
                    {dot(c.state)} <b>{c.label}:</b> {c.message}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </Modal>
    </AppShell>
  );
}
