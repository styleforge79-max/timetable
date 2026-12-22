export interface ProxyNoticeRow {
  day: string;
  time: string;
  classLabel: string;
  subject: string;
  originalFaculty: string;
  proxyFaculty: string;
  room: string;
  status: "Substituted" | "Unsupervised Lab" | "Unresolved";
}

export interface ProxyNoticeOptions {
  collegeName: string;
  title: string;
  dayLabel: string;
  absentNames: string[];
  rows: ProxyNoticeRow[];
  filename: string;
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const words = (text || "—").split(/\s+/);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = w;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : ["—"];
}

export function downloadProxyNoticeImage(opts: ProxyNoticeOptions) {
  const { collegeName, title, dayLabel, absentNames, rows, filename } = opts;
  if (!rows.length) return;

  const W = 1080;
  const PAD = 36;
  const TABLE_W = W - PAD * 2;
  const SCALE = 2; // Crisp HD for WhatsApp

  const cols = [
    { key: "time", label: "Time", w: 145 },
    { key: "cls", label: "Class / Div", w: 175 },
    { key: "sub", label: "Subject", w: 280 },
    { key: "fac", label: "Proxy Assignment", w: 285 },
    { key: "room", label: "Room", w: TABLE_W - (145 + 175 + 280 + 285) },
  ];

  // Pass 1: Measure dynamic row heights
  const measureCanvas = document.createElement("canvas");
  const mctx = measureCanvas.getContext("2d")!;
  const lineH = 20;
  const cellPadY = 12;

  const measured = rows.map((r) => {
    mctx.font = "600 14px system-ui, -apple-system, sans-serif";
    const timeLines = wrapLines(
      mctx,
      dayLabel ? r.time : `${r.day} ${r.time}`,
      cols[0].w - 16,
    );
    const clsLines = wrapLines(mctx, r.classLabel, cols[1].w - 16);
    mctx.font = "500 14px system-ui, -apple-system, sans-serif";
    const subLines = wrapLines(mctx, r.subject, cols[2].w - 16);
    mctx.font = "600 14px system-ui, -apple-system, sans-serif";
    const proxyLines = wrapLines(
      mctx,
      r.status === "Unresolved" ? "⚠ UNRESOLVED" : r.proxyFaculty,
      cols[3].w - 16,
    );
    mctx.font = "400 12px system-ui, -apple-system, sans-serif";
    const origLines = wrapLines(
      mctx,
      `Orig: ${r.originalFaculty}`,
      cols[3].w - 16,
    );
    mctx.font = "700 14px system-ui, -apple-system, sans-serif";
    const roomLines = wrapLines(mctx, r.room, cols[4].w - 16);

    const facHeight = proxyLines.length * lineH + origLines.length * 16 + 4;
    const maxH = Math.max(
      timeLines.length * lineH,
      clsLines.length * lineH,
      subLines.length * lineH,
      facHeight,
      roomLines.length * lineH,
    );
    return {
      r,
      timeLines,
      clsLines,
      subLines,
      proxyLines,
      origLines,
      roomLines,
      height: maxH + cellPadY * 2,
    };
  });

  const headerH = 126;
  const theadH = 40;
  const footerH = 44;
  const totalBodyH = measured.reduce((sum, m) => sum + m.height, 0);
  const H = headerH + theadH + totalBodyH + footerH + PAD;

  // Pass 2: Draw final HD image
  const canvas = document.createElement("canvas");
  canvas.width = W * SCALE;
  canvas.height = H * SCALE;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(SCALE, SCALE);

  // Background
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, H);

  // Top Header Banner
  ctx.fillStyle = "#1e293b";
  ctx.fillRect(0, 0, W, headerH);

  ctx.fillStyle = "#94a3b8";
  ctx.font = "600 13px system-ui, -apple-system, sans-serif";
  ctx.fillText((collegeName || "COLLEGE TIMETABLE").toUpperCase(), PAD, 34);

  ctx.fillStyle = "#ffffff";
  ctx.font = "700 24px system-ui, -apple-system, sans-serif";
  ctx.fillText(`PROXY NOTICE${dayLabel ? ` — ${dayLabel}` : ""}`, PAD, 68);

  ctx.fillStyle = "#cbd5e1";
  ctx.font = "500 14px system-ui, -apple-system, sans-serif";
  const absentText = `Absent Faculty: ${absentNames.join(", ") || "—"}   •   ${title}`;
  ctx.fillText(absentText, PAD, 98);

  // Table Header
  let y = headerH + 16;
  ctx.fillStyle = "#f1f5f9";
  ctx.fillRect(PAD, y, TABLE_W, theadH);
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 1;
  ctx.strokeRect(PAD, y, TABLE_W, theadH);

  let x = PAD;
  ctx.fillStyle = "#334155";
  ctx.font = "700 13px system-ui, -apple-system, sans-serif";
  for (const c of cols) {
    ctx.fillText(c.label.toUpperCase(), x + 10, y + 25);
    x += c.w;
  }
  y += theadH;

  // Table Rows
  measured.forEach((m, i) => {
    const bg =
      m.r.status === "Unresolved"
        ? "#fef3c7"
        : m.r.status === "Unsupervised Lab"
          ? "#eef2ff"
          : i % 2 === 0
            ? "#ffffff"
            : "#f8fafc";

    ctx.fillStyle = bg;
    ctx.fillRect(PAD, y, TABLE_W, m.height);

    // Borders
    ctx.strokeStyle = "#cbd5e1";
    ctx.strokeRect(PAD, y, TABLE_W, m.height);

    let cx = PAD;
    for (let ci = 0; ci < cols.length - 1; ci++) {
      cx += cols[ci].w;
      ctx.beginPath();
      ctx.moveTo(cx, y);
      ctx.lineTo(cx, y + m.height);
      ctx.stroke();
    }

    const ty = y + cellPadY + 14;
    let colX = PAD;

    // 1. Time
    ctx.fillStyle = "#0f172a";
    ctx.font = "600 14px system-ui, -apple-system, sans-serif";
    m.timeLines.forEach((l, li) => ctx.fillText(l, colX + 10, ty + li * lineH));
    colX += cols[0].w;

    // 2. Class / Div
    ctx.fillStyle = "#3730a3";
    ctx.font = "600 14px system-ui, -apple-system, sans-serif";
    m.clsLines.forEach((l, li) => ctx.fillText(l, colX + 10, ty + li * lineH));
    colX += cols[1].w;

    // 3. Subject
    ctx.fillStyle = "#1e293b";
    ctx.font = "500 14px system-ui, -apple-system, sans-serif";
    m.subLines.forEach((l, li) => ctx.fillText(l, colX + 10, ty + li * lineH));
    colX += cols[2].w;

    // 4. Proxy Faculty + Original
    ctx.fillStyle =
      m.r.status === "Unresolved"
        ? "#b45309"
        : m.r.status === "Unsupervised Lab"
          ? "#4338ca"
          : "#047857";
    ctx.font = "700 14px system-ui, -apple-system, sans-serif";
    m.proxyLines.forEach((l, li) =>
      ctx.fillText(l, colX + 10, ty + li * lineH),
    );

    ctx.fillStyle = "#64748b";
    ctx.font = "400 12px system-ui, -apple-system, sans-serif";
    const origY = ty + m.proxyLines.length * lineH;
    m.origLines.forEach((l, li) => ctx.fillText(l, colX + 10, origY + li * 16));
    colX += cols[3].w;

    // 5. Room
    ctx.fillStyle = "#0f172a";
    ctx.font = "700 14px system-ui, -apple-system, sans-serif";
    m.roomLines.forEach((l, li) => ctx.fillText(l, colX + 10, ty + li * lineH));

    y += m.height;
  });

  // Footer
  ctx.fillStyle = "#64748b";
  ctx.font = "500 12px system-ui, -apple-system, sans-serif";
  ctx.fillText(
    `Total Proxy Lectures: ${rows.length}   •   Generated on ${new Date().toLocaleDateString("en-IN")}`,
    PAD,
    y + 26,
  );

  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, "image/png");
}
