export type ShiftType = "Morning" | "Afternoon";

export interface CustomSlot {
  id: string;
  start: string; // "HH:MM" (24-hr)
  end: string; // "HH:MM" (24-hr)
  shifts: ShiftType[];
}

export const DEFAULT_CUSTOM_SLOTS: CustomSlot[] = [
  { id: "slot-1", start: "08:00", end: "09:00", shifts: ["Morning"] },
  { id: "slot-2", start: "09:00", end: "10:00", shifts: ["Morning"] },
  {
    id: "slot-3",
    start: "10:30",
    end: "11:25",
    shifts: ["Morning", "Afternoon"],
  },
  {
    id: "slot-4",
    start: "11:25",
    end: "12:20",
    shifts: ["Morning", "Afternoon"],
  },
  {
    id: "slot-5",
    start: "12:20",
    end: "13:15",
    shifts: ["Morning", "Afternoon"],
  },
  { id: "slot-6", start: "13:45", end: "14:40", shifts: ["Afternoon"] },
  { id: "slot-7", start: "14:40", end: "15:25", shifts: ["Afternoon"] },
];

export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

export function formatSlotLabel(
  slot: Pick<CustomSlot, "start" | "end">,
): string {
  return `${slot.start}–${slot.end}`;
}

export function getSlotDuration(
  slot: Pick<CustomSlot, "start" | "end">,
): number {
  return toMinutes(slot.end) - toMinutes(slot.start);
}

/** Validate before saving to Firebase / state */
export function validateCustomSlots(slots: CustomSlot[]): string | null {
  if (!slots.length) return "Kam se kam 1 lecture slot hovo joiye.";

  const sorted = [...slots].sort(
    (a, b) => toMinutes(a.start) - toMinutes(b.start),
  );

  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i];
    const dur = getSlotDuration(s);
    if (dur < 20)
      return `Slot ${i + 1} (${s.start}–${s.end}) nu duration kam se kam 20 min hovu joiye.`;
    if (!s.shifts.length)
      return `Slot ${i + 1} (${s.start}–${s.end}) ma Morning ya Afternoon select karo.`;
    if (i > 0 && toMinutes(s.start) < toMinutes(sorted[i - 1].end)) {
      return `Slot overlap thay che: ${sorted[i - 1].start}–${sorted[i - 1].end} ane ${s.start}–${s.end}.`;
    }
  }
  return null;
}

/** Use this in scheduler.ts instead of fixed lectureDuration loop */
export function getShiftSlots(
  customSlots: CustomSlot[] | undefined,
  shift: ShiftType,
): CustomSlot[] {
  const source = customSlots?.length ? customSlots : DEFAULT_CUSTOM_SLOTS;
  return [...source]
    .filter((s) => s.shifts.includes(shift))
    .sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
}

/** All unique sorted slots for Timetable / Proxy / PDF grid rows */
export function getAllSortedSlots(customSlots?: CustomSlot[]): CustomSlot[] {
  const source = customSlots?.length ? customSlots : DEFAULT_CUSTOM_SLOTS;
  return [...source].sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
}
