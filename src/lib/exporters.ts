import type {
  Batch,
  Day,
  Faculty,
  Room,
  Subject,
  TimetableEntry,
} from "./types";
import { toHM, toMin, type SlotDef } from "./scheduler";

export interface ExportMeta {
  collegeName: string;
  academicYear: string;
  timetableName: string;
}

export interface ExportContext {
  entries: TimetableEntry[];
  slots: SlotDef[];
  days: Day[];
  subjects: Subject[];
  faculties: Faculty[];
  rooms: Room[];
  batches: Batch[];
  meta: ExportMeta;
}

const byId = <T extends { id: string }>(list: T[]) =>
  new Map(list.map((i) => [i.id, i]));

/** Flat, exportable rows — one per session. */
export interface FlatRow {
  faculty: string;
  subject: string;
  year: string;
  division: string;
  room: string;
  day: string;
  time: string;
  type: string;
  temporary: string;
}

export function flatRows(
  ctx: ExportContext,
  filter?: (e: TimetableEntry) => boolean,
): FlatRow[] {
  const s = byId(ctx.subjects),
    f = byId(ctx.faculties),
    r = byId(ctx.rooms),
    b = byId(ctx.batches);
  const dayIdx = (d: string) => ctx.days.indexOf(d as Day);
  return ctx.entries
    .filter((e) => (filter ? filter(e) : true))
    .slice()
    .sort(
      (a, c) =>
        dayIdx(a.day) - dayIdx(c.day) || toMin(a.start) - toMin(c.start),
    )
    .map((e) => ({
      faculty: f.get(e.facultyId)?.name || "—",
      subject: s.get(e.subjectId)?.name || "—",
      year: b.get(e.batchId)?.name || "—",
      division: e.divisionName || "—",
      room: r.get(e.roomId)?.name || "—",
      day: e.day,
      time: `${e.start}–${e.end}`,
      type: e.isLab ? "Practical" : "Theory",
      temporary: e.temporaryRoom ? "Temporary Room" : "",
    }));
}

/** Grid: rows = slots, columns = days. Each cell is multi-line text. */
export function gridMatrix(
  ctx: ExportContext,
  filter: (e: TimetableEntry) => boolean,
  cell: (e: TimetableEntry) => string[],
): { head: string[]; body: string[][] } {
  const head = ["Time", ...ctx.days];
  const list = ctx.entries.filter(filter);
  const body = ctx.slots.map((slot) => {
    const time = `${toHM(slot.start)}–${toHM(slot.end)}`;
    const cells = ctx.days.map((day) => {
      const inSlot = list.filter(
        (e) =>
          e.day === day &&
          toMin(e.start) <= slot.start &&
          toMin(e.end) > slot.start,
      );
      return (
        inSlot
          .map((e) => cell(e).filter(Boolean).join("\n"))
          .join("\n────\n") || "—"
      );
    });
    return [time, ...cells];
  });
  return { head, body };
}

export function collegeCell(ctx: ExportContext) {
  const s = byId(ctx.subjects),
    f = byId(ctx.faculties),
    r = byId(ctx.rooms),
    b = byId(ctx.batches);
  return (e: TimetableEntry) => [
    `${s.get(e.subjectId)?.name || "—"}${e.isLab ? " (Lab)" : ""}`,
    f.get(e.facultyId)?.name || "",
    [b.get(e.batchId)?.name, e.divisionName, e.subGroup]
      .filter(Boolean)
      .join(" • "),
    `${r.get(e.roomId)?.name || "—"}${e.temporaryRoom ? " [Temporary Room]" : ""}`,
  ];
}

export function facultyCell(ctx: ExportContext) {
  const s = byId(ctx.subjects),
    r = byId(ctx.rooms),
    b = byId(ctx.batches);
  return (e: TimetableEntry) => [
    `${s.get(e.subjectId)?.name || "—"}${e.isLab ? " (Lab)" : ""}`,
    [b.get(e.batchId)?.name, e.divisionName].filter(Boolean).join(" • "),
    `${r.get(e.roomId)?.name || "—"}${e.temporaryRoom ? " [Temporary Room]" : ""}`,
  ];
}

const yieldToUI = () => new Promise<void>((res) => setTimeout(res, 0));

export interface PdfSection {
  title: string;
  subtitle?: string;
  head: string[];
  body: string[][];
}

/**
 * Async, chunked PDF export using jsPDF + autoTable (vector text, no
 * html2canvas — so no oklch parsing issues and no browser freeze).
 */
export async function exportSectionsToPdf(
  sections: PdfSection[],
  meta: ExportMeta,
  filename: string,
  onProgress?: (pct: number, label: string) => void,
) {
  onProgress?.(5, "Loading PDF engine…");
  const [{ jsPDF }, autoTableMod] = await Promise.all([
    import("jspdf"),
    import("jspdf-autotable"),
  ]);
  const autoTable = autoTableMod.default;
  await yieldToUI();

  const doc = new jsPDF({ unit: "mm", format: "a4", orientation: "landscape" });
  const pageW = doc.internal.pageSize.getWidth();

  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    if (i > 0) doc.addPage();
    doc.setFontSize(15);
    doc.text(meta.collegeName || "College Timetable", pageW / 2, 13, {
      align: "center",
    });
    doc.setFontSize(10);
    doc.text(
      [
        meta.timetableName,
        meta.academicYear ? `Academic Year: ${meta.academicYear}` : "",
      ]
        .filter(Boolean)
        .join("  |  "),
      pageW / 2,
      19,
      { align: "center" },
    );
    doc.setFontSize(11);
    doc.text(sec.title, pageW / 2, 26, { align: "center" });
    if (sec.subtitle) {
      doc.setFontSize(9);
      doc.text(sec.subtitle, pageW / 2, 31, { align: "center" });
    }

    autoTable(doc, {
      head: [sec.head],
      body: sec.body,
      startY: sec.subtitle ? 35 : 30,
      styles: {
        fontSize: 7,
        cellPadding: 1.5,
        valign: "top",
        lineColor: [180, 190, 200],
        lineWidth: 0.2,
      },
      headStyles: {
        fillColor: [79, 70, 229],
        textColor: 255,
        fontStyle: "bold",
        halign: "center",
      },
      alternateRowStyles: { fillColor: [248, 250, 252] },
      columnStyles: {
        0: { cellWidth: 22, halign: "center", fontStyle: "bold" },
      },
      margin: { left: 8, right: 8, top: 12, bottom: 10 },
    });

    onProgress?.(
      10 + Math.round(((i + 1) / sections.length) * 80),
      `Rendering ${sec.title}…`,
    );
    await yieldToUI();
  }

  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setFontSize(8);
    doc.text(
      `Page ${p} of ${pages}`,
      pageW - 10,
      doc.internal.pageSize.getHeight() - 5,
      { align: "right" },
    );
  }

  onProgress?.(95, "Saving file…");
  await yieldToUI();
  doc.save(filename);
  onProgress?.(100, "Done");
}

export interface ExcelSheet {
  name: string;
  rows: (string | number)[][];
  merges?: { s: { r: number; c: number }; e: { r: number; c: number } }[];
  widths?: number[];
}

export async function exportSheetsToExcel(
  sheets: ExcelSheet[],
  filename: string,
) {
  const XLSX = await import("xlsx");
  const wb = XLSX.utils.book_new();
  for (const sheet of sheets) {
    const ws = XLSX.utils.aoa_to_sheet(sheet.rows);
    if (sheet.merges?.length) ws["!merges"] = sheet.merges;
    const colCount = sheet.rows.reduce((m, r) => Math.max(m, r.length), 0);
    ws["!cols"] = Array.from({ length: colCount }, (_, c) => ({
      wch:
        sheet.widths?.[c] ??
        Math.min(
          42,
          Math.max(
            12,
            ...sheet.rows.map((r) =>
              String(r[c] ?? "")
                .split("\n")
                .reduce((m, l) => Math.max(m, l.length), 0),
            ),
          ),
        ),
    }));
    XLSX.utils.book_append_sheet(wb, ws, sheet.name.slice(0, 31));
  }
  XLSX.writeFile(wb, filename);
}

/** Metadata header rows shared by every worksheet. */
export function metaRows(meta: ExportMeta, title: string, colCount: number) {
  const rows: string[][] = [
    [meta.collegeName || "College Timetable"],
    [
      [
        meta.timetableName,
        meta.academicYear ? `Academic Year: ${meta.academicYear}` : "",
      ]
        .filter(Boolean)
        .join("  |  "),
    ],
    [title],
    [`Generated: ${new Date().toLocaleString()}`],
    [],
  ];
  const merges = rows.slice(0, 4).map((_, r) => ({
    s: { r, c: 0 },
    e: { r, c: Math.max(0, colCount - 1) },
  }));
  return { rows, merges };
}
