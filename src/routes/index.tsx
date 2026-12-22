import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { AppShell } from "../components/AppShell";
import {
  PageHeader,
  Card,
  TextField,
  Button,
  Select,
} from "../components/ui-kit";
import { SlotTimingEditor } from "../components/SlotTimingEditor";
import { useCollection } from "../lib/useCollection";
import { useSingleDoc } from "../lib/useSingleDoc";
import { useTenant } from "../lib/tenantContext";
import type {
  Room,
  Batch,
  Subject,
  Faculty,
  Settings,
  ShiftTiming,
  Day,
  DayLectureLimit,
  LabReservationRule,
  TimingMode,
} from "../lib/types";
import {
  DAYS,
  DEFAULT_LAB_RESERVATION_RULES,
  DEFAULT_SETTINGS,
} from "../lib/types";
import {
  buildShiftSlots,
  DEFAULT_CUSTOM_SLOTS,
  normalizeSettings,
  sortCustomSlots,
  toHM,
  validateCustomSlots,
} from "../lib/scheduler";
import { isFirebaseConfigured } from "../lib/firebaseConfig";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Dashboard — College Timetable Manager" },
      {
        name: "description",
        content:
          "Configure shift timings, breaks and working days for automatic college timetable generation.",
      },
      {
        property: "og:title",
        content: "Dashboard — College Timetable Manager",
      },
      {
        property: "og:description",
        content:
          "Configure shift timings, breaks and working days for automatic college timetable generation.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Dashboard,
});

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <Card className="p-5">
      <div className="text-3xl font-bold text-indigo-600">{value}</div>
      <div className="text-sm text-slate-500 mt-1">{label}</div>
    </Card>
  );
}

function ShiftEditor({
  title,
  value,
  onChange,
}: {
  title: string;
  value: ShiftTiming;
  onChange: (v: ShiftTiming) => void;
}) {
  const slots = buildShiftSlots(value);
  return (
    <div className="border rounded-lg p-4 bg-slate-50">
      <h3 className="font-semibold mb-3">{title}</h3>
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <TextField
          label="Start time"
          type="time"
          value={value.startTime}
          onChange={(e) => onChange({ ...value, startTime: e.target.value })}
        />
        <TextField
          label="Lectures / day"
          type="number"
          min={0}
          max={14}
          value={value.lectures}
          onChange={(e) =>
            onChange({ ...value, lectures: Number(e.target.value) })
          }
        />
        <TextField
          label="Lecture duration (min)"
          type="number"
          min={20}
          max={180}
          value={value.lectureDuration}
          onChange={(e) =>
            onChange({ ...value, lectureDuration: Number(e.target.value) })
          }
        />
        <TextField
          label="Break start"
          type="time"
          value={value.breakStart}
          onChange={(e) => onChange({ ...value, breakStart: e.target.value })}
        />
        <TextField
          label="Break duration (min)"
          type="number"
          min={0}
          max={120}
          value={value.breakDuration}
          onChange={(e) =>
            onChange({ ...value, breakDuration: Number(e.target.value) })
          }
        />
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {slots.map((s, i) => (
          <span
            key={i}
            className="px-2 py-0.5 rounded bg-white border text-xs text-slate-600"
          >
            {toHM(s.start)}–{toHM(s.end)}
          </span>
        ))}
        {!slots.length && (
          <span className="text-xs text-slate-400">
            No lectures configured.
          </span>
        )}
      </div>
    </div>
  );
}

function Dashboard() {
  const rooms = useCollection<Room>("rooms");
  const batches = useCollection<Batch>("batches");
  const subjects = useCollection<Subject>("subjects");
  const faculties = useCollection<Faculty>("faculties");

  const settings = useSingleDoc<Settings>("settings", DEFAULT_SETTINGS);
  const workspace = useTenant();
  const [draft, setDraft] = useState<Omit<Settings, "id">>(DEFAULT_SETTINGS);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const seededRef = useRef(false);

  useEffect(() => {
    if (!settings.ready || seededRef.current) return;
    const n = normalizeSettings(settings.doc as Partial<Settings>);
    const { id: _id, ...rest } = n;
    setDraft(rest);
    seededRef.current = true;
  }, [settings.ready, settings.doc]);

  const toggleDay = (d: Day) =>
    setDraft((p) => ({
      ...p,
      workingDays: p.workingDays.includes(d)
        ? p.workingDays.filter((x) => x !== d)
        : [...p.workingDays, d],
    }));

  const updateLabRule = (index: number, patch: Partial<LabReservationRule>) =>
    setDraft((p) => ({
      ...p,
      labReservationRules: (p.labReservationRules || []).map((rule, i) =>
        i === index ? { ...rule, ...patch } : rule,
      ),
    }));

  const addLabRule = () =>
    setDraft((p) => ({
      ...p,
      labReservationRules: [
        ...(p.labReservationRules || []),
        {
          id: `lab-rule-${Date.now()}`,
          batchPrefixes: [],
          groupKeywords: [],
          roomNameIncludes: "",
          mode: "only",
        },
      ],
    }));

  const dayLimit = (d: Day): DayLectureLimit =>
    draft.dayLimits?.[d] || { min: 0, max: 0 };
  const setDayLimit = (d: Day, patch: Partial<DayLectureLimit>) =>
    setDraft((p) => ({
      ...p,
      dayLimits: {
        ...(p.dayLimits || {}),
        [d]: { ...(p.dayLimits?.[d] || { min: 0, max: 0 }), ...patch },
      },
    }));
  const applyLimitsToAll = () =>
    setDraft((p) => {
      const first = p.dayLimits?.[DAYS[0]] || { min: 0, max: 0 };
      return {
        ...p,
        dayLimits: Object.fromEntries(DAYS.map((d) => [d, { ...first }])),
      };
    });

  const switchMode = (mode: TimingMode) => {
    setSaveError(null);
    setDraft((p) => ({
      ...p,
      timingMode: mode,
      customSlots:
        mode === "manual" && !(p.customSlots && p.customSlots.length)
          ? DEFAULT_CUSTOM_SLOTS.map((s) => ({ ...s, shifts: [...s.shifts] }))
          : p.customSlots || [],
    }));
  };

  const saveSettings = async () => {
    setSaveError(null);
    let payload: Omit<Settings, "id"> = { ...draft };
    const invalidRule = (payload.labReservationRules || []).find(
      (rule) =>
        !rule.batchPrefixes.length ||
        !rule.roomNameIncludes.trim() ||
        (rule.mode !== "only" && rule.mode !== "exclude"),
    );
    if (invalidRule) {
      setSaveError(
        "Each lab rule needs at least one batch prefix, a reserved room name, and a valid action.",
      );
      return;
    }

    if (payload.timingMode === "manual") {
      const err = validateCustomSlots(payload.customSlots || []);
      if (err) {
        setSaveError(err);
        return;
      }
      payload = {
        ...payload,
        customSlots: sortCustomSlots(payload.customSlots || []),
      };
    }

    setSaving(true);
    try {
      await settings.save(payload);
      if (workspace.tenant) {
        await workspace.updateWorkspace({
          name: payload.institutionName || "Institution",
          institutionType: payload.institutionType || "college",
          academicYear: payload.academicYear,
        });
      }
      setDraft(payload);
      setSaved(true);
      setTimeout(() => setSaved(false), 1800);
    } catch (error) {
      setSaveError(
        error instanceof Error
          ? error.message
          : "Save fail thayu — console check karo.",
      );
    } finally {
      setSaving(false);
    }
  };

  const mode: TimingMode = draft.timingMode === "manual" ? "manual" : "auto";

  return (
    <AppShell>
      <PageHeader
        title="Admin Dashboard"
        subtitle="Shift timings, breaks and working days drive the whole scheduling engine."
      />
      {!isFirebaseConfigured() && (
        <div className="mb-6 p-4 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-sm">
          {import.meta.env.DEV
            ? "Local preview mode is active. Your changes are stored in this browser only and are not sent to the configured Firestore project."
            : "Firebase is not configured. The app is running on local storage as a fallback."}
        </div>
      )}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
        <Stat label="Rooms" value={rooms.items.length} />
        <Stat label="Batches" value={batches.items.length} />
        <Stat label="Subjects" value={subjects.items.length} />
        <Stat label="Faculties" value={faculties.items.length} />
      </div>

      <Card className="p-5 mb-6">
        <h2 className="font-semibold mb-3">Institution Profile</h2>
        <div className="grid gap-3 md:grid-cols-3 items-end">
          <TextField
            label="School / college name"
            value={draft.institutionName || ""}
            onChange={(e) =>
              setDraft({ ...draft, institutionName: e.target.value })
            }
            placeholder="Enter institution name"
          />
          <Select
            label="Institution type"
            value={draft.institutionType || "college"}
            onChange={(e) =>
              setDraft({
                ...draft,
                institutionType: e.target.value as Settings["institutionType"],
              })
            }
          >
            <option value="college">College</option>
            <option value="school">School</option>
          </Select>
          <TextField
            label="Academic year (optional)"
            value={draft.academicYear || ""}
            onChange={(e) =>
              setDraft({ ...draft, academicYear: e.target.value })
            }
            placeholder="e.g. 2026–27"
          />
        </div>
        <div className="mt-4 flex items-center gap-3">
          <Button onClick={saveSettings} disabled={saving}>
            {saving ? "Saving..." : "Save Profile"}
          </Button>
          {saved && <span className="text-xs text-emerald-700">Saved ✓</span>}
        </div>
      </Card>

      <Card className="p-5 mb-6">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div>
            <h2 className="font-semibold">Shift & Timing Configuration</h2>
            <p className="text-xs text-slate-500">
              Auto (fixed duration) athva Manual (har lecture no alag time) — je
              vaparvu hoy e select karine niche Save dabavo.
            </p>
          </div>

          <div className="inline-flex rounded-lg border bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => switchMode("auto")}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition ${
                mode === "auto"
                  ? "bg-indigo-600 text-white shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Auto Shift Timing
            </button>
            <button
              type="button"
              onClick={() => switchMode("manual")}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition ${
                mode === "manual"
                  ? "bg-indigo-600 text-white shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Manual Lecture Timings
            </button>
          </div>
        </div>

        {mode === "auto" ? (
          <div className="grid gap-4">
            <ShiftEditor
              title="Morning Shift"
              value={draft.morning}
              onChange={(v) => setDraft({ ...draft, morning: v })}
            />
            <ShiftEditor
              title="Afternoon Shift"
              value={draft.afternoon}
              onChange={(v) => setDraft({ ...draft, afternoon: v })}
            />
          </div>
        ) : (
          <div className="border rounded-lg p-4 bg-slate-50">
            <SlotTimingEditor
              slots={draft.customSlots || []}
              onChange={(customSlots) => {
                setSaveError(null);
                setDraft((p) => ({ ...p, customSlots }));
              }}
            />
          </div>
        )}

        <div className="grid md:grid-cols-3 gap-4 mt-5">
          <div>
            <div className="text-sm text-slate-600 mb-2">Working days</div>
            <div className="flex flex-wrap gap-2">
              {DAYS.map((d) => (
                <label
                  key={d}
                  className={`px-2.5 py-1.5 rounded border text-sm cursor-pointer ${draft.workingDays.includes(d) ? "bg-indigo-600 text-white border-indigo-600" : "bg-white text-slate-600"}`}
                >
                  <input
                    type="checkbox"
                    className="hidden"
                    checked={draft.workingDays.includes(d)}
                    onChange={() => toggleDay(d)}
                  />
                  {d}
                </label>
              ))}
            </div>
          </div>
          <div className="flex gap-3 items-end">
            <TextField
              label="Global recess start"
              type="time"
              value={draft.recessStart}
              onChange={(e) =>
                setDraft({ ...draft, recessStart: e.target.value })
              }
            />
            <TextField
              label="Global recess end"
              type="time"
              value={draft.recessEnd}
              onChange={(e) =>
                setDraft({ ...draft, recessEnd: e.target.value })
              }
            />
          </div>
          <div className="flex gap-3 items-end">
            <Select
              label="Saturday"
              value={draft.saturdayEnd ? "half" : "full"}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  saturdayEnd:
                    e.target.value === "half"
                      ? draft.saturdayEnd || "12:00"
                      : "",
                })
              }
            >
              <option value="half">Half day</option>
              <option value="full">Full day</option>
            </Select>
            {draft.saturdayEnd && (
              <TextField
                label="Saturday cut-off"
                type="time"
                value={draft.saturdayEnd}
                onChange={(e) =>
                  setDraft({ ...draft, saturdayEnd: e.target.value })
                }
              />
            )}
          </div>
        </div>

        {saveError && (
          <div className="mt-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {saveError}
          </div>
        )}

        <div className="mt-5 flex items-center gap-3">
          <Button onClick={saveSettings} disabled={saving}>
            {saving ? "Saving..." : "Save Configuration"}
          </Button>
          {saved && <span className="text-xs text-emerald-700">Saved ✓</span>}
        </div>
      </Card>

      <Card className="p-5 mb-6">
        <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
          <div>
            <h2 className="font-semibold">Practical Lab Reservation Rules</h2>
            <p className="text-xs text-slate-500 mt-1">
              Optional lab constraints per batch prefix and group keyword. Leave
              the list empty to disable reservations. Existing BCA defaults are
              prefilled.
            </p>
          </div>
          <div className="flex gap-2">
            <Button
              variant="secondary"
              onClick={() =>
                setDraft((p) => ({
                  ...p,
                  labReservationRules: DEFAULT_LAB_RESERVATION_RULES.map(
                    (rule) => ({
                      ...rule,
                      batchPrefixes: [...rule.batchPrefixes],
                      groupKeywords: [...rule.groupKeywords],
                    }),
                  ),
                }))
              }
            >
              Restore BCA defaults
            </Button>
            <Button variant="secondary" onClick={addLabRule}>
              Add rule
            </Button>
          </div>
        </div>
        <div className="space-y-3">
          {(draft.labReservationRules || []).map((rule, index) => (
            <div
              key={rule.id}
              className="grid gap-3 md:grid-cols-5 items-end rounded-lg border p-3"
            >
              <TextField
                label="Batch name starts with (comma-separated)"
                value={rule.batchPrefixes.join(", ")}
                onChange={(e) =>
                  updateLabRule(index, {
                    batchPrefixes: e.target.value
                      .split(",")
                      .map((value) => value.trim())
                      .filter(Boolean),
                  })
                }
                placeholder="e.g. SYBCA, TYBCA"
              />
              <TextField
                label="Group contains (comma-separated; blank = any)"
                value={rule.groupKeywords.join(", ")}
                onChange={(e) =>
                  updateLabRule(index, {
                    groupKeywords: e.target.value
                      .split(",")
                      .map((value) => value.trim())
                      .filter(Boolean),
                  })
                }
                placeholder="e.g. AI, CS"
              />
              <TextField
                label="Reserved lab name contains"
                value={rule.roomNameIncludes}
                onChange={(e) =>
                  updateLabRule(index, { roomNameIncludes: e.target.value })
                }
                placeholder="e.g. Lab-3"
              />
              <Select
                label="Rule action"
                value={rule.mode}
                onChange={(e) =>
                  updateLabRule(index, {
                    mode: e.target.value as LabReservationRule["mode"],
                  })
                }
              >
                <option value="only">Only this lab is allowed</option>
                <option value="exclude">Do not use this lab</option>
              </Select>
              <Button
                variant="secondary"
                onClick={() =>
                  setDraft((p) => ({
                    ...p,
                    labReservationRules: (p.labReservationRules || []).filter(
                      (_, i) => i !== index,
                    ),
                  }))
                }
              >
                Remove
              </Button>
            </div>
          ))}
          {!(draft.labReservationRules || []).length && (
            <p className="text-sm text-slate-500">No lab reservation rules.</p>
          )}
        </div>
        <div className="mt-4 flex items-center gap-3">
          <Button onClick={saveSettings} disabled={saving}>
            {saving ? "Saving..." : "Save Configuration"}
          </Button>
          {saved && <span className="text-xs text-emerald-700">Saved ✓</span>}
        </div>
      </Card>

      <Card className="p-5 mb-6">
        <h2 className="font-semibold mb-1">
          Day-wise Student Lectures (Min / Max)
        </h2>
        <p className="text-xs text-slate-500 mb-4">
          Target number of lectures a class/division should get on each day. 0
          means “no limit”.
        </p>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {DAYS.map((d) => (
            <div key={d} className="border rounded-lg p-3 bg-slate-50">
              <div className="text-sm font-semibold mb-2">{d}</div>
              <div className="flex gap-3">
                <TextField
                  label="Min"
                  type="number"
                  min={0}
                  max={14}
                  value={dayLimit(d).min}
                  onChange={(e) =>
                    setDayLimit(d, {
                      min: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                />
                <TextField
                  label="Max"
                  type="number"
                  min={0}
                  max={14}
                  value={dayLimit(d).max}
                  onChange={(e) =>
                    setDayLimit(d, {
                      max: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                />
              </div>
            </div>
          ))}
        </div>
        <div className="mt-4 flex items-center gap-3">
          <Button variant="secondary" onClick={applyLimitsToAll}>
            Apply Monday’s values to all days
          </Button>
          <Button onClick={saveSettings} disabled={saving}>
            {saving ? "Saving..." : "Save Configuration"}
          </Button>
          {saved && <span className="text-xs text-emerald-700">Saved ✓</span>}
        </div>
      </Card>

      <Card className="p-5">
        <h2 className="font-semibold mb-2">Quick start</h2>
        <ol className="list-decimal pl-5 text-sm text-slate-700 space-y-1">
          <li>
            Choose Auto Shift Timing or Manual Lecture Timings above and click
            Save.
          </li>
          <li>Add Rooms — set lab eligibility rules where needed.</li>
          <li>Create Batches and their Divisions (shift + fixed room).</li>
          <li>Add Faculties — shift, credit caps and availability windows.</li>
          <li>
            Define Subjects with T/P counts and the per-faculty lecture split.
          </li>
          <li>
            Open <b>Timetable</b> to generate, analyse conflicts and export.
          </li>
        </ol>
      </Card>
    </AppShell>
  );
}
