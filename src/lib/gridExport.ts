import type { Batch, Day, Faculty, Room, Subject, TimetableEntry } from "./types";
import type { SlotDef } from "./scheduler";
import { toHM, toMin } from "./timeUtils";
import { facultyColor, shade, tint } from "./facultyColors";
import type { ExportMeta } from "./exporters";

/** One lecture block inside a grid cell — mirrors the on-screen lecture card. */
export interface GridBlock {
  lines: string[];
  color: string;
  temporary?: boolean;
}

export interface GridCell {
  recess?: boolean;
  blocks: GridBlock[];
}

/** A complete, UI-shaped timetable view. */
export interface GridView {
  title: string;
  subtitle?: string;
  days: Day[];
  times: string[];
  rows: GridCell[][];
  freeLabel?: string;
}

export interface GridSource {
  entries: TimetableEntry[];
  slots: SlotDef[];
  days: Day[];
  subjects: Subject[];
  faculties: Faculty[];
  rooms: Room[];
  batches: Batch[];
  recess?: {
    start: string;
    end: string;
  };
}

const map = <T extends { id: string }>(l: T[]) =>
  new Map(l.map((i) => [i.id, i]));

/** Builds a grid view identical in content to the on-screen timetable. */
export function buildGridView(
  src: GridSource,
  opts: {
    title: string;
    subtitle?: string;
    filter?: (e: TimetableEntry) => boolean;
    hideFaculty?: boolean;
    hideRoom?: boolean;
    freeLabel?: string;
  },
): GridView {
  const s = map(src.subjects);
  const f = map(src.faculties);
  const r = map(src.rooms);
  const b = map(src.batches);

  const list = src.entries.filter((e) =>
    opts.filter ? opts.filter(e) : true,
  );

  const rs = src.recess?.start ? toMin(src.recess.start) : -1;
  const re = src.recess?.end ? toMin(src.recess.end) : -1;

  const times: string[] = [];
  const rows: GridCell[][] = [];

  for (const slot of src.slots) {
    times.push(`${toHM(slot.start)}–${toHM(slot.end)}`);

    const recess =
      rs >= 0 &&
      re >= 0 &&
      !(slot.end <= rs || slot.start >= re);

    rows.push(
      src.days.map((day) => {
        if (recess) {
          return {
            recess: true,
            blocks: [],
          };
        }

        const cell = list.filter(
          (e) =>
            e.day === day &&
            toMin(e.start) <= slot.start &&
            toMin(e.end) > slot.start,
        );

        return {
          blocks: cell.map((e) => {
            const fac = f.get(e.facultyId);

            const lines = [
              `${s.get(e.subjectId)?.name || "—"}${
                e.isLab ? " (Lab)" : ""
              }`,

              ...(opts.hideFaculty
                ? []
                : [fac?.name || "—"]),

              [
                b.get(e.batchId)?.name,
                e.divisionName,
                e.subGroup,
              ]
                .filter(Boolean)
                .join(" • "),

              ...(opts.hideRoom
                ? []
                : [
                    `${r.get(e.roomId)?.name || "—"}${
                      e.temporaryRoom
                        ? "  [Temporary Room]"
                        : ""
                    }`,
                  ]),
            ].filter(Boolean);

            return {
              lines,
              color: facultyColor(fac, e.facultyId),
              temporary: !!e.temporaryRoom,
            };
          }),
        };
      }),
    );
  }

  return {
    title: opts.title,
    subtitle: opts.subtitle,
    days: src.days,
    times,
    rows,
    freeLabel: opts.freeLabel,
  };
}

const yieldToUI = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Renders grid views to a landscape PDF.
 */
export async function exportGridViewsToPdf(
  views: GridView[],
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

  const doc = new jsPDF({
    unit: "mm",
    format: "a4",
    orientation: "landscape",
  });

  const pageW = doc.internal.pageSize.getWidth();

  const rgb = (
    hex: string,
  ): [number, number, number] => {
    const h = hex.replace("#", "");

    return [
      parseInt(h.slice(0, 2), 16),
      parseInt(h.slice(2, 4), 16),
      parseInt(h.slice(4, 6), 16),
    ];
  };

  for (let v = 0; v < views.length; v++) {
    const view = views[v];

    if (v > 0) {
      doc.addPage();
    }

    doc.setFontSize(15);

    doc.text(
      meta.collegeName || "College Timetable",
      pageW / 2,
      13,
      {
        align: "center",
      },
    );

    doc.setFontSize(9);

    doc.text(
      [
        meta.timetableName,
        meta.academicYear
          ? `Academic Year: ${meta.academicYear}`
          : "",
      ]
        .filter(Boolean)
        .join("  |  "),
      pageW / 2,
      18.5,
      {
        align: "center",
      },
    );

    doc.setFontSize(12);

    doc.text(
      view.title,
      pageW / 2,
      25,
      {
        align: "center",
      },
    );

    if (view.subtitle) {
      doc.setFontSize(9);

      doc.text(
        view.subtitle,
        pageW / 2,
        30,
        {
          align: "center",
        },
      );
    }

    const fills = new Map<
      string,
      {
        fill: [number, number, number];
        text: [number, number, number];
      }
    >();

    const body = view.rows.map((row, ri) => {
      const cells = row.map((cell, ci) => {
        if (cell.recess) {
          fills.set(`${ri}:${ci + 1}`, {
            fill: rgb("#fef3c7"),
            text: rgb("#92400e"),
          });

          return "Recess";
        }

        if (!cell.blocks.length) {
          if (view.freeLabel) {
            fills.set(`${ri}:${ci + 1}`, {
              fill: rgb("#f0fdf4"),
              text: rgb("#15803d"),
            });
          }

          return view.freeLabel ?? "";
        }

        const first = cell.blocks[0].color;

        fills.set(`${ri}:${ci + 1}`, {
          fill: rgb(tint(first, 0.86)),
          text: rgb(shade(first, 0.5)),
        });

        return cell.blocks
          .map((bl) => bl.lines.join("\n"))
          .join("\n──────\n");
      });

      return [
        view.times[ri],
        ...cells,
      ];
    });

    autoTable(doc, {
      head: [["Time", ...view.days]],
      body,

      startY: view.subtitle ? 34 : 29,

      theme: "grid",

      styles: {
        fontSize: 6.8,
        cellPadding: 1.4,
        valign: "top",
        lineColor: [203, 213, 225],
        lineWidth: 0.2,
        overflow: "linebreak",
      },

      headStyles: {
        fillColor: [241, 245, 249],
        textColor: [30, 41, 59],
        fontStyle: "bold",
        halign: "center",
        lineColor: [148, 163, 184],
      },

      columnStyles: {
        0: {
          cellWidth: 20,
          halign: "center",
          fontStyle: "bold",
          fillColor: [248, 250, 252],
        },
      },

      margin: {
        left: 8,
        right: 8,
        top: 10,
        bottom: 10,
      },

      didParseCell: (data) => {
        if (
          data.section !== "body" ||
          data.column.index === 0
        ) {
          return;
        }

        const style = fills.get(
          `${data.row.index}:${data.column.index}`,
        );

        if (style) {
          data.cell.styles.fillColor = style.fill;
          data.cell.styles.textColor = style.text;
        }
      },
    });

    onProgress?.(
      10 +
        Math.round(
          ((v + 1) / views.length) * 80,
        ),
      `Rendering ${view.title}…`,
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
      {
        align: "right",
      },
    );
  }

  onProgress?.(95, "Saving file…");

  await yieldToUI();

  doc.save(filename);

  onProgress?.(100, "Done");
}

const argb = (hex: string) =>
  `FF${hex
    .replace("#", "")
    .toUpperCase()}`;

/**
 * Excel worksheet names have strict rules:
 *
 * - Maximum 31 characters
 * - Cannot contain \ / * ? : [ ]
 * - Cannot be blank
 * - Must be unique inside workbook
 *
 * This helper guarantees a valid and unique worksheet name.
 */
function createUniqueWorksheetName(
  title: string,
  usedNames: Set<string>,
): string {
  const MAX_LENGTH = 31;

  // Remove Excel-invalid characters.
  let base = (title || "Timetable")
    .replace(/[\\/*?:[\]]/g, "-")
    .replace(/\s+/g, " ")
    .trim();

  // Excel does not like completely empty names.
  if (!base) {
    base = "Timetable";
  }

  // First try the original cleaned name.
  base = base.slice(0, MAX_LENGTH);

  let candidate = base;
  let counter = 1;

  while (usedNames.has(candidate)) {
    counter++;

    const suffix = ` (${counter})`;

    // Keep total length <= 31.
    const available =
      MAX_LENGTH - suffix.length;

    candidate =
      base.slice(0, Math.max(1, available)) +
      suffix;
  }

  usedNames.add(candidate);

  return candidate;
}

/**
 * Writes the same grid views to a formatted Excel workbook.
 *
 * IMPORTANT:
 * Excel worksheet names are generated through
 * createUniqueWorksheetName(), so duplicate view titles
 * can never crash the export.
 */
export async function exportGridViewsToExcel(
  views: GridView[],
  meta: ExportMeta,
  filename: string,
) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();

  wb.creator = meta.collegeName || "College Timetable";

  /**
   * Excel worksheet rules:
   * - Maximum 31 characters
   * - Cannot contain: \ / * ? : [ ]
   * - Worksheet names must be unique
   *
   * This function guarantees a unique valid worksheet name.
   */
  const usedNames = new Set<string>();

  const createUniqueSheetName = (rawTitle: string): string => {
    // 1. Clean invalid Excel characters
    let base = (rawTitle || "Timetable")
      .replace(/[\\/*?:[\]]/g, "-")
      .replace(/\s+/g, " ")
      .trim();

    if (!base) base = "Timetable";

    // Excel max worksheet name length = 31
    base = base.slice(0, 31);

    // First attempt
    if (!usedNames.has(base)) {
      usedNames.add(base);
      return base;
    }

    // Duplicate handling
    let counter = 2;

    while (true) {
      const suffix = ` (${counter})`;

      // Keep total length <= 31
      const maxBaseLength = 31 - suffix.length;

      const candidate =
        base.slice(0, maxBaseLength).trimEnd() + suffix;

      if (!usedNames.has(candidate)) {
        usedNames.add(candidate);
        return candidate;
      }

      counter++;
    }
  };

  for (const view of views) {
    const name = createUniqueSheetName(view.title);

    const ws = wb.addWorksheet(name, {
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
        printTitlesRow: "5:5",
      },
    });

    const cols = view.days.length + 1;

    /**
     * Excel column letters.
     *
     * Previous code used:
     * String.fromCharCode(64 + cols)
     *
     * That works only up to column Z.
     * This version also supports AA, AB, AC...
     */
    const getExcelColumnName = (columnNumber: number): string => {
      let result = "";
      let n = columnNumber;

      while (n > 0) {
        const remainder = (n - 1) % 26;
        result = String.fromCharCode(65 + remainder) + result;
        n = Math.floor((n - 1) / 26);
      }

      return result;
    };

    const last = getExcelColumnName(cols);

    // ---------------------------------------------------------
    // HEADER
    // ---------------------------------------------------------

    const header = [
      {
        text: meta.collegeName || "College Timetable",
        size: 16,
        bold: true,
      },
      {
        text: [
          meta.timetableName,
          meta.academicYear
            ? `Academic Year: ${meta.academicYear}`
            : "",
        ]
          .filter(Boolean)
          .join("  |  "),
        size: 10,
        bold: false,
      },
      {
        text: view.title,
        size: 12,
        bold: true,
      },
      {
        text: view.subtitle || "",
        size: 9,
        bold: false,
      },
    ];

    header.forEach((h, i) => {
      const row = ws.getRow(i + 1);

      row.getCell(1).value = h.text;

      row.getCell(1).font = {
        size: h.size,
        bold: h.bold,
      };

      row.getCell(1).alignment = {
        horizontal: "center",
        vertical: "middle",
      };

      ws.mergeCells(`A${i + 1}:${last}${i + 1}`);

      row.height = h.size + 8;
    });

    // ---------------------------------------------------------
    // TABLE HEADER
    // ---------------------------------------------------------

    const headRow = ws.getRow(5);

    ["Time", ...view.days].forEach((label, i) => {
      const cell = headRow.getCell(i + 1);

      cell.value = label;

      cell.font = {
        bold: true,
        size: 11,
      };

      cell.alignment = {
        horizontal: "center",
        vertical: "middle",
      };

      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: {
          argb: argb("#f1f5f9"),
        },
      };

      cell.border = {
        top: {
          style: "thin",
          color: {
            argb: argb("#94a3b8"),
          },
        },
        left: {
          style: "thin",
          color: {
            argb: argb("#94a3b8"),
          },
        },
        bottom: {
          style: "thin",
          color: {
            argb: argb("#94a3b8"),
          },
        },
        right: {
          style: "thin",
          color: {
            argb: argb("#94a3b8"),
          },
        },
      };
    });

    headRow.height = 22;

    // ---------------------------------------------------------
    // TABLE BODY
    // ---------------------------------------------------------

    view.rows.forEach((row, ri) => {
      const xr = ws.getRow(6 + ri);

      const timeCell = xr.getCell(1);

      timeCell.value = view.times[ri];

      timeCell.font = {
        bold: true,
        size: 9,
      };

      timeCell.alignment = {
        horizontal: "center",
        vertical: "middle",
        wrapText: true,
      };

      timeCell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: {
          argb: argb("#f8fafc"),
        },
      };

      let maxLines = 1;

      row.forEach((cell, ci) => {
        const xc = xr.getCell(ci + 2);

        if (cell.recess) {
          xc.value = "Recess";

          xc.font = {
            italic: true,
            size: 9,
            color: {
              argb: argb("#92400e"),
            },
          };

          xc.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: {
              argb: argb("#fef3c7"),
            },
          };
        } else if (cell.blocks.length) {
          const text = cell.blocks
            .map((block) => block.lines.join("\n"))
            .join("\n──────\n");

          xc.value = text;

          const color = cell.blocks[0].color;

          xc.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: {
              argb: argb(tint(color, 0.86)),
            },
          };

          xc.font = {
            size: 9,
            color: {
              argb: argb(shade(color, 0.5)),
            },
          };

          maxLines = Math.max(
            maxLines,
            text.split("\n").length,
          );
        } else if (view.freeLabel) {
          xc.value = view.freeLabel;

          xc.font = {
            italic: true,
            size: 9,
            color: {
              argb: argb("#15803d"),
            },
          };

          xc.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: {
              argb: argb("#f0fdf4"),
            },
          };
        }

        xc.alignment = {
          vertical: "top",
          horizontal: "left",
          wrapText: true,
        };
      });

      // Borders
      for (let c = 1; c <= cols; c++) {
        xr.getCell(c).border = {
          top: {
            style: "thin",
            color: {
              argb: argb("#cbd5e1"),
            },
          },
          left: {
            style: "thin",
            color: {
              argb: argb("#cbd5e1"),
            },
          },
          bottom: {
            style: "thin",
            color: {
              argb: argb("#cbd5e1"),
            },
          },
          right: {
            style: "thin",
            color: {
              argb: argb("#cbd5e1"),
            },
          },
        };
      }

      xr.height = Math.max(30, maxLines * 12);
    });

    // ---------------------------------------------------------
    // COLUMN WIDTHS
    // ---------------------------------------------------------

    ws.getColumn(1).width = 14;

    for (let c = 2; c <= cols; c++) {
      ws.getColumn(c).width = 30;
    }

    // ---------------------------------------------------------
    // PRINT AREA
    // ---------------------------------------------------------

    ws.pageSetup.printArea =
      `A1:${last}${5 + view.rows.length}`;
  }

  // ---------------------------------------------------------
  // CREATE EXCEL FILE
  // ---------------------------------------------------------

  const buffer = await wb.xlsx.writeBuffer();

  const blob = new Blob(
    [buffer],
    {
      type:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    },
  );

  const url = URL.createObjectURL(blob);

  const a = document.createElement("a");

  a.href = url;
  a.download = filename;

  document.body.appendChild(a);
  a.click();
  a.remove();

  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}
