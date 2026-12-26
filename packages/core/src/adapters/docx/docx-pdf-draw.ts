import type { LayoutChart, LayoutLine } from "./docx-layout.js";

const SERIES_COLORS: readonly string[] = ["#2563eb", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6"];

export function hexToRgb01(hex?: string): [number, number, number] {
  const clean = (hex ?? "#000000").replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return [0, 0, 0];
  return [
    Number.parseInt(clean.slice(0, 2), 16) / 255,
    Number.parseInt(clean.slice(2, 4), 16) / 255,
    Number.parseInt(clean.slice(4, 6), 16) / 255,
  ];
}

export function selectAsciiPdfFont(style: LayoutLine["runs"][number]["style"]): string {
  if (style.bold && style.italic) return "/F1BI";
  if (style.bold) return "/F1B";
  if (style.italic) return "/F1I";
  return "/F1";
}

export function drawRunDecorationsPdf(
  cmds: string[],
  rx: number,
  yBaseline: number,
  width: number,
  style: LayoutLine["runs"][number]["style"],
  isLink: boolean,
  escapeAscii: (s: string) => string,
): void {
  void escapeAscii;
  if (style.highlight) {
    const [hr, hg, hb] = hexToRgb01(style.highlight);
    cmds.push(
      `${hr.toFixed(3)} ${hg.toFixed(3)} ${hb.toFixed(3)} rg ${rx.toFixed(2)} ${(yBaseline - style.fontSize * 0.2).toFixed(2)} ${width.toFixed(2)} ${(style.fontSize * 1.2).toFixed(2)} re f`,
    );
  }
  const strokeColor = isLink ? "#2563eb" : style.color;
  const [sr, sg, sb] = hexToRgb01(strokeColor);
  const lw = Math.max(0.75, style.fontSize / 16).toFixed(2);
  if (style.underline || isLink) {
    const uy = yBaseline - style.fontSize * 0.14;
    const [ur, ug, ub] = hexToRgb01(isLink ? "#2563eb" : (style.underlineColor ?? style.color));
    cmds.push(
      `${ur.toFixed(3)} ${ug.toFixed(3)} ${ub.toFixed(3)} RG ${lw} w ${rx.toFixed(2)} ${uy.toFixed(2)} m ${(rx + width).toFixed(2)} ${uy.toFixed(2)} l S`,
    );
    if (style.underlineStyle === "double") {
      const uy2 = uy - 2.0;
      cmds.push(
        `${ur.toFixed(3)} ${ug.toFixed(3)} ${ub.toFixed(3)} RG ${lw} w ${rx.toFixed(2)} ${uy2.toFixed(2)} m ${(rx + width).toFixed(2)} ${uy2.toFixed(2)} l S`,
      );
    }
  }
  if (style.strike || style.doubleStrike) {
    const sy = yBaseline + style.fontSize * 0.34;
    if (style.doubleStrike) {
      const sy1 = sy - 1.2;
      const sy2 = sy + 1.2;
      cmds.push(
        `${sr.toFixed(3)} ${sg.toFixed(3)} ${sb.toFixed(3)} RG ${lw} w ${rx.toFixed(2)} ${sy1.toFixed(2)} m ${(rx + width).toFixed(2)} ${sy1.toFixed(2)} l S`,
        `${sr.toFixed(3)} ${sg.toFixed(3)} ${sb.toFixed(3)} RG ${lw} w ${rx.toFixed(2)} ${sy2.toFixed(2)} m ${(rx + width).toFixed(2)} ${sy2.toFixed(2)} l S`,
      );
    } else {
      cmds.push(
        `${sr.toFixed(3)} ${sg.toFixed(3)} ${sb.toFixed(3)} RG ${lw} w ${rx.toFixed(2)} ${sy.toFixed(2)} m ${(rx + width).toFixed(2)} ${sy.toFixed(2)} l S`,
      );
    }
  }
}

export function drawMissingImagePdfPlaceholder(
  cmds: string[],
  x: number,
  y: number,
  w: number,
  h: number,
  mediaPath: string,
  escapeAscii: (s: string) => string,
): void {
  const base = mediaPath.split("/").pop() || mediaPath;
  cmds.push(
    `0.945 0.961 0.976 rg ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`,
    `0.580 0.639 0.722 RG 1 w [4 3] 0 d ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S [] 0 d`,
    `BT /F1 9 Tf 0.278 0.333 0.412 rg 1 0 0 1 ${(x + 8).toFixed(2)} ${(y + h / 2 - 3).toFixed(2)} Tm ([Image unavailable: ${escapeAscii(base)}]) Tj ET`,
  );
}

function drawBarChartPdf(
  cmds: string[],
  ch: LayoutChart,
  px: number,
  py: number,
  pw: number,
  ph: number,
): void {
  const series = ch.chart.series;
  const firstCats = series[0]?.categories ?? [];
  const cats = Math.max(1, firstCats.length, ...series.map((s) => s.values.length));
  const maxVal = Math.max(1, ...series.flatMap((s) => s.values.map((v) => Math.max(0, v))));
  const groupW = pw / cats;
  const barW = (groupW * 0.72) / Math.max(1, series.length);
  for (let sIdx = 0; sIdx < series.length; sIdx++) {
    const s = series[sIdx];
    if (!s) continue;
    const [r, g, b] = hexToRgb01(SERIES_COLORS[sIdx % SERIES_COLORS.length]);
    cmds.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`);
    for (let i = 0; i < s.values.length; i++) {
      const val = Math.max(0, s.values[i] ?? 0);
      const bh = (val / maxVal) * ph;
      const bx = px + i * groupW + groupW * 0.14 + sIdx * barW;
      cmds.push(
        `${bx.toFixed(2)} ${py.toFixed(2)} ${Math.max(1, barW - 1).toFixed(2)} ${bh.toFixed(2)} re f`,
      );
    }
  }
}

function drawLineChartPdf(
  cmds: string[],
  ch: LayoutChart,
  px: number,
  py: number,
  pw: number,
  ph: number,
): void {
  const series = ch.chart.series;
  const maxVal = Math.max(1, ...series.flatMap((s) => s.values.map((v) => Math.max(0, v))));
  for (let sIdx = 0; sIdx < series.length; sIdx++) {
    const s = series[sIdx];
    if (!s || s.values.length === 0) continue;
    const [r, g, b] = hexToRgb01(SERIES_COLORS[sIdx % SERIES_COLORS.length]);
    const step = s.values.length > 1 ? pw / (s.values.length - 1) : 0;
    const ops = s.values.map((v, i) => {
      const lx = px + i * step;
      const ly = py + (Math.max(0, v) / maxVal) * ph;
      return `${lx.toFixed(2)} ${ly.toFixed(2)} ${i === 0 ? "m" : "l"}`;
    });
    cmds.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} RG 1.5 w ${ops.join(" ")} S`);
  }
}

/** Renders an OOXML chart into PDF vector commands matching the viewer canvas layout (#599). */
export function drawChartCmdsPdf(
  cmds: string[],
  ch: LayoutChart,
  pageH: number,
  encodeText: (raw: string) => { font: string; literal: string },
): void {
  const y = pageH - ch.y - ch.height;
  cmds.push(
    `1 1 1 rg ${ch.x.toFixed(2)} ${y.toFixed(2)} ${ch.width.toFixed(2)} ${ch.height.toFixed(2)} re f`,
    `0.796 0.835 0.882 RG 0.75 w ${ch.x.toFixed(2)} ${y.toFixed(2)} ${ch.width.toFixed(2)} ${ch.height.toFixed(2)} re S`,
  );
  if (ch.chart.title) {
    const encoded = encodeText(ch.chart.title);
    cmds.push(
      `BT ${encoded.font} 10 Tf 0.059 0.090 0.165 rg 1 0 0 1 ${(ch.x + 10).toFixed(2)} ${(y + ch.height - 16).toFixed(2)} Tm ${encoded.literal} Tj ET`,
    );
  }
  const padX = 24;
  const padBottom = 22;
  const padTop = ch.chart.title ? 26 : 12;
  const px = ch.x + padX;
  const py = y + padBottom;
  const pw = Math.max(20, ch.width - padX - 14);
  const ph = Math.max(20, ch.height - padBottom - padTop);
  cmds.push(
    `0.580 0.639 0.722 RG 0.6 w ${px.toFixed(2)} ${py.toFixed(2)} m ${(px + pw).toFixed(2)} ${py.toFixed(2)} l S`,
  );
  if (ch.chart.type === "line") drawLineChartPdf(cmds, ch, px, py, pw, ph);
  else drawBarChartPdf(cmds, ch, px, py, pw, ph);
  const cats = ch.chart.series[0]?.categories ?? [];
  if (cats.length > 0) {
    const step = pw / cats.length;
    for (let i = 0; i < cats.length; i++) {
      const encoded = encodeText(cats[i] ?? "");
      cmds.push(
        `BT ${encoded.font} 7.5 Tf 0.278 0.333 0.412 rg 1 0 0 1 ${(px + i * step + 4).toFixed(2)} ${(y + 8).toFixed(2)} Tm ${encoded.literal} Tj ET`,
      );
    }
  }
}
