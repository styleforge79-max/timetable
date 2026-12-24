import type {
  Batch,
  Day,
  Faculty,
  Room,
  Subject,
  TimetableEntry,
} from "./types";
import type { SlotDef } from "./scheduler";
import { toHM, toMin } from "./timeUtils";
import type { ExportMeta } from "./exporters";
import type { SpecialDayEntryMeta } from "./specialDayEngine";
import { UNSUPERVISED_FACULTY_ID } from "./manualEngine";

export type SpecialExportScope = "all" | "division" | "faculty" | "room";

export interface SpecialExportInput {
  entries: TimetableEntry[];
  entryMeta?: Record<string, SpecialDayEntryMeta>;
  morningSlots: SlotDef[];
  afternoonSlots: SlotDef[];
  gridSlots: SlotDef[];
  day: Day;
  date: string;
  subjects: Subject[];
  faculties: Faculty[];
  rooms: Room[];
  batches: Batch[];
  blockedRoomIds?: string[];
  classKeys?: string[];
  meta: ExportMeta;
}

interface MatrixTable {
  sheetName: string;
  title: string;
  subtitle: string;
  head: string[];
  rows: {
    isBreak?: boolean;
    cells: {
      text: string;
      kind?: "label" | "normal" | "split" | "free" | "break";
    }[];
  }[];
  firstColWidthPdf: number;
  firstColWidthExcel: number;
  otherColWidthExcel: number;
}

const byId = <T extends { id: string }>(list: T[]) =>
  new Map(list.map((i) => [i.id, i]));

function buildSpecialDayTables(
  input: SpecialExportInput,
  scope: SpecialExportScope,
): MatrixTable[] {
  const {
    entries,
    entryMeta = {},
    morningSlots,
    afternoonSlots,
    gridSlots,
    day,
    date,
    subjects,
    faculties,
    rooms,
    batches,
    blockedRoomIds = [],
    classKeys = [],
  } = input;

  const subjMap = byId(subjects);
  const facMap = byId(faculties);
  const roomMap = byId(rooms);
  const batchMap = byId(batches);
  const blockedSet = new Set(blockedRoomIds);

  const subjName = (id: string) => subjMap.get(id)?.name || "—";
  const facName = (id: string) =>
    id === UNSUPERVISED_FACULTY_ID
      ? "Unsupervised Lab / Self-study"
      : facMap.get(id)?.name || "—";
  const roomName = (id: string) => roomMap.get(id)?.name || "—";
  const classLabel = (e: TimetableEntry) =>
    [batchMap.get(e.batchId)?.name, e.divisionName, e.subGroup]
      .filter(Boolean)
      .join(" • ");

  const slotLabel = (s: SlotDef) => `${toHM(s.start)}–${toHM(s.end)}`;
  const inSlot = (e: TimetableEntry, s: SlotDef) =>
    toMin(e.start) < s.end && toMin(e.end) > s.start;

  const tables: MatrixTable[] = [];

  // -------------------------------------------------------------------------
  // 1. DIVISION-WISE (Time × Division, split cleanly into Morning & Afternoon)
  // -------------------------------------------------------------------------
  if (scope === "all" || scope === "division") {
    interface DivCol {
      key: string;
      batchId: string;
      divisionName: string;
      label: string;
      shift: "Morning" | "Afternoon";
    }

    const allDivCols: DivCol[] = batches.flatMap((b) => {
      if (!b.divisions?.length) {
        return [
          {
            key: `${b.id}::`,
            batchId: b.id,
            divisionName: "",
            label: b.name,
            shift: "Morning" as const,
          },
        ];
      }
      return b.divisions.map((d) => ({
        key: `${b.id}::${d.name}`,
        batchId: b.id,
        divisionName: d.name,
        label: `${b.name} • ${d.name}`,
        shift:
          d.shift === "Afternoon"
            ? ("Afternoon" as const)
            : ("Morning" as const),
      }));
    });

    const usedDivKeys = new Set(
      entries.map((e) => `${e.batchId}::${e.divisionName || ""}`),
    );
    const activeCols = classKeys.length
      ? allDivCols.filter((c) => classKeys.includes(c.key))
      : allDivCols.filter((c) => usedDivKeys.has(c.key));

    const morningCols = activeCols.filter((c) => c.shift === "Morning");
    const afternoonCols = activeCols.filter((c) => c.shift === "Afternoon");

    const buildDivisionTable = (
      label: string,
      sheetName: string,
      cols: DivCol[],
      slots: SlotDef[],
    ) => {
      if (!cols.length || !slots.length) return;
      const rows: MatrixTable["rows"] = [];

      slots.forEach((slot, idx) => {
        const prev = idx > 0 ? slots[idx - 1] : null;
        if (prev && slot.start > prev.end) {
          rows.push({
            isBreak: true,
            cells: [
              { text: `${toHM(prev.end)}–${toHM(slot.start)}`, kind: "break" },
              ...cols.map(() => ({
                text: `RECESS / BREAK (${slot.start - prev.end} min)`,
                kind: "break" as const,
              })),
            ],
          });
        }

        const cells: MatrixTable["rows"][number]["cells"] = [
          { text: slotLabel(slot), kind: "label" },
        ];
        for (const c of cols) {
          const cellEntries = entries.filter(
            (e) =>
              e.batchId === c.batchId &&
              (e.divisionName || "") === c.divisionName &&
              inSlot(e, slot),
          );
          if (!cellEntries.length) {
            cells.push({ text: "—", kind: "free" });
            continue;
          }
          const text = cellEntries
            .map((e) => {
              const metadata = entryMeta[e.id];
              const tagText =
                metadata && (metadata.tag !== "Regular" || metadata.note)
                  ? ` (${metadata.tag}${metadata.note ? ` · ${metadata.note}` : ""})`
                  : "";
              const lines = [
                e.subGroup ? `[${e.subGroup}]` : "",
                `${subjName(e.subjectId)}${e.isLab ? " (Lab)" : ""}`,
                `${facName(e.facultyId)}${tagText}`,
                `Room: ${roomName(e.roomId)}${e.temporaryRoom ? " [Temp]" : ""}`,
              ].filter(Boolean);
              return lines.join("\n");
            })
            .join("\n──────────\n");

          cells.push({
            text,
            kind: cellEntries.length > 1 ? "split" : "normal",
          });
        }
        rows.push({ cells });
      });

      tables.push({
        sheetName,
        title: `Division-wise Timetable — ${label}`,
        subtitle: `${date} (${day})`,
        head: ["Time", ...cols.map((c) => c.label)],
        rows,
        firstColWidthPdf: 24,
        firstColWidthExcel: 16,
        otherColWidthExcel: 30,
      });
    };

    const mSlotsToUse = morningSlots.length ? morningSlots : gridSlots;
    const aSlotsToUse = afternoonSlots.length ? afternoonSlots : gridSlots;

    if (morningCols.length && afternoonCols.length) {
      buildDivisionTable(
        "Morning Session",
        "Division - Morning",
        morningCols,
        mSlotsToUse,
      );
      buildDivisionTable(
        "Afternoon Session",
        "Division - Afternoon",
        afternoonCols,
        aSlotsToUse,
      );
    } else if (morningCols.length) {
      buildDivisionTable(
        "Morning Session",
        "Division-wise",
        morningCols,
        mSlotsToUse,
      );
    } else if (afternoonCols.length) {
      buildDivisionTable(
        "Afternoon Session",
        "Division-wise",
        afternoonCols,
        aSlotsToUse,
      );
    }
  }

  // -------------------------------------------------------------------------
  // 2. FACULTY-WISE (Rows = Faculty, Columns = Time Slots)
  // -------------------------------------------------------------------------
  if (scope === "all" || scope === "faculty") {
    const usedFacIds = new Set(entries.map((e) => e.facultyId));
    const activeFacs: Array<{ id: string; name: string }> = faculties
      .filter((f) => usedFacIds.has(f.id))
      .map(({ id, name }) => ({ id, name }));
    if (usedFacIds.has(UNSUPERVISED_FACULTY_ID))
      activeFacs.push({
        id: UNSUPERVISED_FACULTY_ID,
        name: "Unsupervised Lab / Self-study",
      });
    activeFacs.sort((a, b) => a.name.localeCompare(b.name));

    const slots = gridSlots;
    if (activeFacs.length && slots.length) {
      const rows: MatrixTable["rows"] = activeFacs.map((f) => {
        const facEntries = entries.filter((e) => e.facultyId === f.id);
        const cells: MatrixTable["rows"][number]["cells"] = [
          { text: `${f.name}\n(${facEntries.length} lec)`, kind: "label" },
        ];
        for (const slot of slots) {
          const hit = facEntries.filter((e) => inSlot(e, slot));
          if (!hit.length) {
            cells.push({ text: "FREE", kind: "free" });
            continue;
          }
          const text = hit
            .map((e) =>
              [
                classLabel(e),
                `${subjName(e.subjectId)}${e.isLab ? " (Lab)" : ""}`,
                `Room: ${roomName(e.roomId)}`,
              ].join("\n"),
            )
            .join("\n──────\n");
          cells.push({ text, kind: "normal" });
        }
        return { cells };
      });

      tables.push({
        sheetName: "Faculty-wise",
        title: "Faculty-wise Schedule",
        subtitle: `${date} (${day})  •  ${activeFacs.length} Faculty Active`,
        head: ["Faculty", ...slots.map(slotLabel)],
        rows,
        firstColWidthPdf: 34,
        firstColWidthExcel: 24,
        otherColWidthExcel: 24,
      });
    }
  }

  // -------------------------------------------------------------------------
  // 3. ROOM-WISE (Rows = Room/Lab, Columns = Time Slots, FREE highlighted)
  // -------------------------------------------------------------------------
  if (scope === "all" || scope === "room") {
    const usedRoomIds = new Set(entries.map((e) => e.roomId));
    const activeRooms = rooms
      .filter((r) => !blockedSet.has(r.id) || usedRoomIds.has(r.id))
      .sort((a, b) => {
        const tDiff =
          (a.type === "Computer Lab" ? 1 : 0) -
          (b.type === "Computer Lab" ? 1 : 0);
        if (tDiff !== 0) return tDiff;
        return a.name.localeCompare(b.name, undefined, { numeric: true });
      });

    const slots = gridSlots;
    if (activeRooms.length && slots.length) {
      const rows: MatrixTable["rows"] = activeRooms.map((r) => {
        const roomEntries = entries.filter((e) => e.roomId === r.id);
        const cells: MatrixTable["rows"][number]["cells"] = [
          {
            text: `${r.name}\n(${r.type === "Computer Lab" ? "Lab" : "Room"})`,
            kind: "label",
          },
        ];
        for (const slot of slots) {
          const hit = roomEntries.filter((e) => inSlot(e, slot));
          if (!hit.length) {
            cells.push({ text: "FREE", kind: "free" });
            continue;
          }
          const text = hit
            .map((e) =>
              [
                classLabel(e),
                `${subjName(e.subjectId)}${e.isLab ? " (Lab)" : ""}`,
                facName(e.facultyId),
              ].join("\n"),
            )
            .join("\n──────\n");
          cells.push({ text, kind: "normal" });
        }
        return { cells };
      });

      tables.push({
        sheetName: "Room-wise",
        title: "Room-wise Allocation",
        subtitle: `${date} (${day})  •  FREE marks an unoccupied room`,
        head: ["Room / Lab", ...slots.map(slotLabel)],
        rows,
        firstColWidthPdf: 26,
        firstColWidthExcel: 18,
        otherColWidthExcel: 24,
      });
    }
  }

  return tables;
}

const yieldToUI = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Clean Landscape A4 PDF export for Special Day (Division / Faculty / Room / All). */
export async function exportSpecialDayPdf(
  input: SpecialExportInput,
  scope: SpecialExportScope,
  filename: string,
  onProgress?: (pct: number, label: string) => void,
) {
  const tables = buildSpecialDayTables(input, scope);
  if (!tables.length) return;

  onProgress?.(5, "Loading PDF engine…");
  const [{ jsPDF }, autoTableMod] = await Promise.all([
    import("jspdf"),
    import("jspdf-autotable"),
  ]);
  const autoTable = autoTableMod.default;
  await yieldToUI();

  const doc = new jsPDF({ unit: "mm", format: "a4", orientation: "landscape" });
  const pageW = doc.internal.pageSize.getWidth();

  for (let tIdx = 0; tIdx < tables.length; tIdx++) {
    const tbl = tables[tIdx];
    if (tIdx > 0) doc.addPage();

    doc.setFontSize(14);
    doc.setTextColor(15, 23, 42);
    doc.text(input.meta.collegeName || "College Timetable", pageW / 2, 12, {
      align: "center",
    });

    doc.setFontSize(9.5);
    doc.setTextColor(71, 85, 105);
    doc.text(input.meta.timetableName, pageW / 2, 17.5, { align: "center" });

    doc.setFontSize(11.5);
    doc.setTextColor(30, 41, 59);
    doc.text(`${tbl.title}  (${tbl.subtitle})`, pageW / 2, 23.5, {
      align: "center",
    });

    const body = tbl.rows.map((r) => r.cells.map((c) => c.text));
    const colCount = tbl.head.length;
    const fontSize = colCount > 7 ? 6.8 : colCount > 5 ? 7.5 : 8.2;

    autoTable(doc, {
      head: [tbl.head],
      body,
      startY: 27,
      theme: "grid",
      styles: {
        fontSize,
        cellPadding: 1.8,
        valign: "top",
        lineColor: [203, 213, 225],
        lineWidth: 0.25,
        overflow: "linebreak",
        textColor: [15, 23, 42],
      },
      headStyles: {
        fillColor: [30, 41, 59],
        textColor: [255, 255, 255],
        fontStyle: "bold",
        halign: "center",
        valign: "middle",
        lineColor: [30, 41, 59],
      },
      columnStyles: {
        0: {
          cellWidth: tbl.firstColWidthPdf,
          halign: "center",
          valign: "middle",
          fontStyle: "bold",
          fillColor: [241, 245, 249],
        },
      },
      margin: { left: 8, right: 8, top: 10, bottom: 10 },
      didParseCell: (data) => {
        if (data.section !== "body") return;
        const rowDef = tbl.rows[data.row.index];
        const cellDef = rowDef?.cells[data.column.index];
        if (!cellDef) return;

        if (cellDef.kind === "break") {
          data.cell.styles.fillColor = [254, 243, 199];
          data.cell.styles.textColor = [146, 64, 14];
          data.cell.styles.fontStyle = "bold";
          data.cell.styles.halign = "center";
          data.cell.styles.valign = "middle";
        } else if (cellDef.kind === "free") {
          data.cell.styles.fillColor = [240, 253, 244];
          data.cell.styles.textColor = [21, 128, 61];
          data.cell.styles.halign = "center";
          data.cell.styles.valign = "middle";
          data.cell.styles.fontStyle = "italic";
        } else if (cellDef.kind === "split") {
          data.cell.styles.fillColor = [238, 242, 255];
        } else if (cellDef.kind === "normal") {
          data.cell.styles.fillColor =
            data.row.index % 2 === 0 ? [255, 255, 255] : [248, 250, 252];
        }
      },
    });

    onProgress?.(
      10 + Math.round(((tIdx + 1) / tables.length) * 80),
      `Rendering ${tbl.title}…`,
    );
    await yieldToUI();
  }

  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `Page ${p} of ${pages}`,
      pageW - 10,
      doc.internal.pageSize.getHeight() - 5,
      { align: "right" },
    );
  }

  onProgress?.(95, "Saving PDF…");
  await yieldToUI();
  doc.save(filename);
  onProgress?.(100, "Done");
}

const getColLetter = (n: number): string => {
  let s = "";
  let num = n;
  while (num > 0) {
    const r = (num - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    num = Math.floor((num - 1) / 26);
  }
  return s;
};

/** Clean formatted Excel export with separate tabs for Division / Faculty / Room. */
export async function exportSpecialDayExcel(
  input: SpecialExportInput,
  scope: SpecialExportScope,
  filename: string,
) {
  const tables = buildSpecialDayTables(input, scope);
  if (!tables.length) return;

  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = input.meta.collegeName || "College Timetable";

  const usedNames = new Set<string>();
  const uniqueName = (raw: string) => {
    const base =
      raw
        .replace(/[\\/*?:[\]]/g, "-")
        .trim()
        .slice(0, 31) || "Sheet";
    if (!usedNames.has(base)) {
      usedNames.add(base);
      return base;
    }
    let i = 2;
    while (true) {
      const suf = ` (${i})`;
      const cand = base.slice(0, 31 - suf.length) + suf;
      if (!usedNames.has(cand)) {
        usedNames.add(cand);
        return cand;
      }
      i++;
    }
  };

  for (const tbl of tables) {
    const ws = wb.addWorksheet(uniqueName(tbl.sheetName), {
      pageSetup: {
        orientation: "landscape",
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
        margins: {
          left: 0.3,
          right: 0.3,
          top: 0.4,
          bottom: 0.4,
          header: 0.2,
          footer: 0.2,
        },
        printTitlesRow: "4:4",
      },
    });

    const cols = tbl.head.length;
    const lastCol = getColLetter(cols);

    // Header rows (1..3)
    const headers = [
      {
        text: input.meta.collegeName || "College Timetable",
        size: 15,
        bold: true,
      },
      { text: input.meta.timetableName, size: 10, bold: false },
      { text: `${tbl.title}  —  ${tbl.subtitle}`, size: 11, bold: true },
    ];
    headers.forEach((h, i) => {
      const r = ws.getRow(i + 1);
      r.getCell(1).value = h.text;
      r.getCell(1).font = {
        size: h.size,
        bold: h.bold,
        color: { argb: "FF0F172A" },
      };
      r.getCell(1).alignment = { horizontal: "center", vertical: "middle" };
      ws.mergeCells(`A${i + 1}:${lastCol}${i + 1}`);
      r.height = h.size + 8;
    });

    // Table header (row 4)
    const headRow = ws.getRow(4);
    tbl.head.forEach((label, i) => {
      const cell = headRow.getCell(i + 1);
      cell.value = label;
      cell.font = { bold: true, size: 10, color: { argb: "FFFFFFFF" } };
      cell.alignment = {
        horizontal: "center",
        vertical: "middle",
        wrapText: true,
      };
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FF1E293B" },
      };
      cell.border = {
        top: { style: "thin", color: { argb: "FF1E293B" } },
        left: { style: "thin", color: { argb: "FF475569" } },
        bottom: { style: "thin", color: { argb: "FF1E293B" } },
        right: { style: "thin", color: { argb: "FF475569" } },
      };
    });
    headRow.height = 24;

    // Body rows
    tbl.rows.forEach((rowDef, ri) => {
      const xr = ws.getRow(5 + ri);
      let maxLines = 1;

      if (rowDef.isBreak && cols > 2) {
        ws.mergeCells(`B${5 + ri}:${lastCol}${5 + ri}`);
      }

      rowDef.cells.forEach((c, ci) => {
        if (rowDef.isBreak && ci > 1) return;
        const xc = xr.getCell(ci + 1);
        xc.value = c.text;
        maxLines = Math.max(maxLines, c.text.split("\n").length);

        if (c.kind === "break") {
          xc.font = { bold: true, size: 9.5, color: { argb: "FF92400E" } };
          xc.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: "FFFEF3C7" },
          };
          xc.alignment = { horizontal: "center", vertical: "middle" };
        } else if (c.kind === "label") {
          xc.font = { bold: true, size: 9.5, color: { argb: "FF0F172A" } };
          xc.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: "FFF1F5F9" },
          };
          xc.alignment = {
            horizontal: "center",
            vertical: "middle",
            wrapText: true,
          };
        } else if (c.kind === "free") {
          xc.font = { italic: true, size: 9, color: { argb: "FF15803D" } };
          xc.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: "FFF0FDF4" },
          };
          xc.alignment = { horizontal: "center", vertical: "middle" };
        } else if (c.kind === "split") {
          xc.font = { size: 9, color: { argb: "FF1E1B4B" } };
          xc.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: "FFEEF2FF" },
          };
          xc.alignment = {
            horizontal: "left",
            vertical: "top",
            wrapText: true,
          };
        } else {
          xc.font = { size: 9, color: { argb: "FF0F172A" } };
          xc.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: ri % 2 === 0 ? "FFFFFFFF" : "FFF8FAFC" },
          };
          xc.alignment = {
            horizontal: "left",
            vertical: "top",
            wrapText: true,
          };
        }
      });

      for (let c = 1; c <= cols; c++) {
        xr.getCell(c).border = {
          top: { style: "thin", color: { argb: "FFCBD5E1" } },
          left: { style: "thin", color: { argb: "FFCBD5E1" } },
          bottom: { style: "thin", color: { argb: "FFCBD5E1" } },
          right: { style: "thin", color: { argb: "FFCBD5E1" } },
        };
      }
      xr.height = rowDef.isBreak ? 22 : Math.max(32, maxLines * 13);
    });

    ws.getColumn(1).width = tbl.firstColWidthExcel;
    for (let c = 2; c <= cols; c++) {
      ws.getColumn(c).width = tbl.otherColWidthExcel;
    }
    ws.pageSetup.printArea = `A1:${lastCol}${4 + tbl.rows.length}`;
  }

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
