export interface FreeFacultyCell {
  day: string;
  isRecess: boolean;
  freeCount: number;
  totalFaculties: number;
  freeNames: string[];
}

export interface FreeFacultyRow {
  timeLabel: string;
  cells: FreeFacultyCell[];
}

export interface FreeFacultyExportInput {
  collegeName: string;
  timetableName: string;
  academicYear?: string;
  shiftLabel: string;
  windowNote: string;
  days: string[];
  rows: FreeFacultyRow[];
  filenameBase?: string;
}

function escapeHtml(s: string) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const lines: string[] = [];
  let current = words[0];

  for (let i = 1; i < words.length; i++) {
    const test = `${current} ${words[i]}`;
    if (ctx.measureText(test).width <= maxWidth) {
      current = test;
    } else {
      lines.push(current);
      current = words[i];
    }
  }
  lines.push(current);
  return lines;
}

/**
 * Generates a crisp 2x retina PNG image of the Free Faculties grid.
 * Auto-adjusts row heights so faculty names never clip or overlap.
 */
export function downloadFreeFacultiesImage(input: FreeFacultyExportInput) {
  const { days, rows } = input;
  if (!days.length || !rows.length) return;

  const scale = 2;
  const padX = 28;
  const padY = 24;
  const headerBlockH = 74;
  const tableHeaderH = 38;
  const timeColW = 110;
  const dayColW = Math.max(
    180,
    Math.floor((1480 - padX * 2 - timeColW) / days.length),
  );
  const tableW = timeColW + dayColW * days.length;
  const canvasW = tableW + padX * 2;

  // Measure canvas to compute dynamic row heights
  const measureCanvas = document.createElement("canvas");
  const mctx = measureCanvas.getContext("2d");
  if (!mctx) return;
  mctx.font = "500 12px system-ui, -apple-system, Segoe UI, Roboto, sans-serif";

  const cellPadX = 10;
  const cellPadY = 10;
  const badgeH = 22;
  const lineH = 17;
  const nameMaxW = dayColW - cellPadX * 2;

  const preparedRows = rows.map((row) => {
    let maxRowH = 56;
    const cellLayouts = row.cells.map((cell) => {
      if (cell.isRecess) {
        return { cell, lines: ["Recess"] };
      }
      if (!cell.freeNames.length) {
        return { cell, lines: ["None free"] };
      }
      const allLines: string[] = [];
      for (const name of cell.freeNames) {
        const wrapped = wrapText(mctx, `• ${name}`, nameMaxW);
        allLines.push(...wrapped);
      }
      const neededH = cellPadY * 2 + badgeH + 6 + allLines.length * lineH;
      if (neededH > maxRowH) maxRowH = neededH;
      return { cell, lines: allLines };
    });
    return { timeLabel: row.timeLabel, height: maxRowH, cellLayouts };
  });

  const totalBodyH = preparedRows.reduce((acc, r) => acc + r.height, 0);
  const footerH = 28;
  const canvasH = padY * 2 + headerBlockH + tableHeaderH + totalBodyH + footerH;

  const canvas = document.createElement("canvas");
  canvas.width = canvasW * scale;
  canvas.height = canvasH * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.scale(scale, scale);

  // Background
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvasW, canvasH);

  // Title & subtitle
  ctx.fillStyle = "#0f172a";
  ctx.font = "700 22px system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(
    input.collegeName || "College Timetable",
    canvasW / 2,
    padY + 24,
  );

  const subParts = [
    "Free Faculties Overview",
    input.timetableName,
    input.academicYear || "",
    input.shiftLabel,
    input.windowNote,
  ].filter(Boolean);
  ctx.fillStyle = "#475569";
  ctx.font = "500 13px system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
  ctx.fillText(subParts.join("  •  "), canvasW / 2, padY + 48);

  // Table header
  let y = padY + headerBlockH;
  ctx.fillStyle = "#f1f5f9";
  ctx.fillRect(padX, y, tableW, tableHeaderH);
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 1;
  ctx.strokeRect(padX, y, tableW, tableHeaderH);

  ctx.fillStyle = "#1e293b";
  ctx.font = "700 13px system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("Time", padX + timeColW / 2, y + tableHeaderH / 2);

  days.forEach((d, idx) => {
    const x = padX + timeColW + idx * dayColW;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x, y + tableHeaderH);
    ctx.stroke();
    ctx.fillText(d, x + dayColW / 2, y + tableHeaderH / 2);
  });

  y += tableHeaderH;

  // Table body
  for (const row of preparedRows) {
    // Time cell
    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(padX, y, timeColW, row.height);
    ctx.strokeStyle = "#cbd5e1";
    ctx.strokeRect(padX, y, timeColW, row.height);

    ctx.fillStyle = "#334155";
    ctx.font =
      "600 12px system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const [tStart, tEnd] = row.timeLabel.split("–");
    if (tStart && tEnd) {
      ctx.fillText(tStart.trim(), padX + timeColW / 2, y + row.height / 2 - 12);
      ctx.fillText("–", padX + timeColW / 2, y + row.height / 2);
      ctx.fillText(tEnd.trim(), padX + timeColW / 2, y + row.height / 2 + 12);
    } else {
      ctx.fillText(row.timeLabel, padX + timeColW / 2, y + row.height / 2);
    }

    // Day cells
    row.cellLayouts.forEach((layout, idx) => {
      const x = padX + timeColW + idx * dayColW;
      const { cell, lines } = layout;

      if (cell.isRecess) {
        ctx.fillStyle = "#fffbeb";
        ctx.fillRect(x, y, dayColW, row.height);
        ctx.strokeStyle = "#cbd5e1";
        ctx.strokeRect(x, y, dayColW, row.height);

        ctx.fillStyle = "#b45309";
        ctx.font =
          "italic 600 13px system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("Recess", x + dayColW / 2, y + row.height / 2);
        return;
      }

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(x, y, dayColW, row.height);
      ctx.strokeStyle = "#cbd5e1";
      ctx.strokeRect(x, y, dayColW, row.height);

      // Count pill badge
      const badgeText = `${cell.freeCount} / ${cell.totalFaculties} Free`;
      ctx.font =
        "700 11px system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
      const badgeW = ctx.measureText(badgeText).width + 16;
      const bx = x + cellPadX;
      const by = y + cellPadY;

      ctx.fillStyle = cell.freeCount > 0 ? "#d1fae5" : "#ffe4e6";
      ctx.beginPath();
      ctx.roundRect(bx, by, badgeW, badgeH - 2, 10);
      ctx.fill();

      ctx.fillStyle = cell.freeCount > 0 ? "#065f46" : "#be123c";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(badgeText, bx + 8, by + (badgeH - 2) / 2);

      // Faculty names
      let textY = by + badgeH + 10;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      if (!cell.freeNames.length) {
        ctx.fillStyle = "#94a3b8";
        ctx.font =
          "italic 500 12px system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
        ctx.fillText("None free", x + cellPadX, textY);
      } else {
        ctx.fillStyle = "#1e293b";
        ctx.font =
          "500 12px system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
        for (const line of lines) {
          ctx.fillText(line, x + cellPadX, textY);
          textY += lineH;
        }
      }
    });

    y += row.height;
  }

  // Footer note
  ctx.fillStyle = "#64748b";
  ctx.font = "400 11px system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillText(
    `Generated on ${new Date().toLocaleDateString()}`,
    padX + tableW,
    y + footerH / 2 + 4,
  );

  const link = document.createElement("a");
  const safeBase = (input.filenameBase || "free-faculties")
    .replace(/\s+/g, "-")
    .toLowerCase();
  link.download = `${safeBase}.png`;
  link.href = canvas.toDataURL("image/png");
  link.click();
}

/**
 * Opens a clean A4 Landscape print view via a hidden iframe (never blocked by popup blockers)
 * so the user can directly Save as PDF.
 */
export function downloadFreeFacultiesPdf(input: FreeFacultyExportInput) {
  const { days, rows } = input;
  if (!days.length || !rows.length) return;

  const subtitle = [
    "Free Faculties Overview",
    input.timetableName,
    input.academicYear || "",
    input.shiftLabel,
    input.windowNote,
  ]
    .filter(Boolean)
    .map(escapeHtml)
    .join(" • ");

  const headerCells = days.map((d) => `<th>${escapeHtml(d)}</th>`).join("");
  const bodyRows = rows
    .map((row) => {
      const cellsHtml = row.cells
        .map((c) => {
          if (c.isRecess) {
            return `<td class="recess">Recess</td>`;
          }
          const badgeClass = c.freeCount > 0 ? "badge-ok" : "badge-zero";
          const namesHtml = c.freeNames.length
            ? `<div class="names">${c.freeNames
                .map((n) => `<span class="chip">${escapeHtml(n)}</span>`)
                .join("")}</div>`
            : `<div class="empty">None free</div>`;
          return `<td><div class="badge ${badgeClass}">${c.freeCount} / ${c.totalFaculties} Free</div>${namesHtml}</td>`;
        })
        .join("");

      return `<tr><td class="time">${escapeHtml(row.timeLabel).replace("–", "<br/>–<br/>")}</td>${cellsHtml}</tr>`;
    })
    .join("");

  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(input.collegeName || "Free Faculties")}</title>
  <style>
    @page { size: A4 landscape; margin: 10mm; }
    * { box-sizing: border-box; }
    body { font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; margin: 0; color: #0f172a; }
    h1 { text-align: center; font-size: 18px; margin: 0 0 4px; }
    .sub { text-align: center; font-size: 11px; color: #475569; margin-bottom: 12px; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 10px; }
    th, td { border: 1px solid #94a3b8; padding: 5px; vertical-align: top; }
    th { background: #f1f5f9; font-weight: 700; text-align: center; }
    td.time { width: 68px; background: #f8fafc; text-align: center; font-weight: 600; vertical-align: middle; }
    td.recess { background: #fffbeb; color: #b45309; text-align: center; font-style: italic; vertical-align: middle; }
    .badge { display: inline-block; padding: 1px 6px; border-radius: 999px; font-size: 9px; font-weight: 700; margin-bottom: 4px; }
    .badge-ok { background: #d1fae5; color: #065f46; }
    .badge-zero { background: #ffe4e6; color: #be123c; }
    .names { display: flex; flex-wrap: wrap; gap: 3px; }
    .chip { background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 3px; padding: 1px 4px; font-size: 9px; color: #1e293b; }
    .empty { font-size: 9px; color: #94a3b8; font-style: italic; }
    @media print {
      body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    }
  </style>
</head>
<body>
  <h1>${escapeHtml(input.collegeName || "College Timetable")}</h1>
  <div class="sub">${subtitle}</div>
  <table>
    <thead><tr><th style="width:68px">Time</th>${headerCells}</tr></thead>
    <tbody>${bodyRows}</tbody>
  </table>
</body>
</html>`;

  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  document.body.appendChild(iframe);

  const doc = iframe.contentDocument || iframe.contentWindow?.document;
  if (!doc) {
    document.body.removeChild(iframe);
    return;
  }
  doc.open();
  doc.write(html);
  doc.close();

  setTimeout(() => {
    iframe.contentWindow?.focus();
    iframe.contentWindow?.print();
    setTimeout(() => {
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
    }, 1500);
  }, 250);
}
