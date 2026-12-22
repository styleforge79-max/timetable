import type { CSSProperties } from "react";
/**
 * Faculty colour system.
 *
 * Every faculty has a stable timetable colour. Admins may pick one manually
 * (persisted on the faculty record as `color`); otherwise a deterministic
 * colour is derived from the faculty id — never random, so it stays stable
 * across reloads and across every timetable view / export.
 */

export const FACULTY_PALETTE = [
  "#6366f1",
  "#10b981",
  "#f59e0b",
  "#f43f5e",
  "#0ea5e9",
  "#8b5cf6",
  "#14b8a6",
  "#f97316",
  "#84cc16",
  "#ec4899",
  "#0891b2",
  "#a855f7",
];

export const DEFAULT_FACULTY_COLOR = "#6366f1";

function hashCode(str: string) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h << 5) - h + str.charCodeAt(i);
  return Math.abs(h);
}

/** Resolves the colour for a faculty (manual choice wins, else stable default). */
export function facultyColor(
  fac?: { id?: string; color?: string } | null,
  fallbackId = "",
): string {
  if (fac?.color && /^#[0-9a-fA-F]{6}$/.test(fac.color)) return fac.color;
  const key = fac?.id || fallbackId;
  if (!key) return DEFAULT_FACULTY_COLOR;
  return FACULTY_PALETTE[hashCode(key) % FACULTY_PALETTE.length];
}

export function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
const toHex = (rgb: [number, number, number]) =>
  `#${rgb.map((c) => clamp(c).toString(16).padStart(2, "0")).join("")}`;

/** Mixes the colour towards white. amount 0 = original, 1 = white. */
export function tint(hex: string, amount: number): string {
  const [r, g, b] = hexToRgb(hex);
  return toHex([
    r + (255 - r) * amount,
    g + (255 - g) * amount,
    b + (255 - b) * amount,
  ]);
}

/** Mixes the colour towards black. */
export function shade(hex: string, amount: number): string {
  const [r, g, b] = hexToRgb(hex);
  return toHex([r * (1 - amount), g * (1 - amount), b * (1 - amount)]);
}

/** Card styling used by every timetable grid (browser + print). */
export function lectureCardStyle(hex: string): CSSProperties {
  return {
    backgroundColor: tint(hex, 0.86),
    borderColor: tint(hex, 0.45),
    color: shade(hex, 0.45),
  };
}
