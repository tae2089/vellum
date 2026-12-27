import {
  categoryCenterX,
  formatAxisTick,
  isHorizontalBar,
  type PlotRect,
  planCategoryLabelLayout,
} from "../office-chart-axes.js";
import { formatChartCategory } from "../office-chart-format.js";
import {
  type ChartCartesianPlan,
  computeBarGroupGeometry,
  computeChartPlotRect,
  computeChartSidePadding,
  computeLineSegments,
  computePieGeometry,
  type IndexedChartSeries,
  resolveChartCartesianPlan,
  resolveUnsupportedChartLabel,
} from "../office-chart-geometry.js";
import {
  resolveLegendItems,
  resolveSeriesColor,
  shouldShowLegend,
} from "../office-chart-legend.js";
import type { LayoutChart } from "./docx-layout.js";

export type PdfTextEncoder = (raw: string) => { font: string; literal: string };

function hexRgb(hex?: string): [number, number, number] {
  const clean = (hex ?? "#000000").replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return [0, 0, 0];
  return [
    Number.parseInt(clean.slice(0, 2), 16) / 255,
    Number.parseInt(clean.slice(2, 4), 16) / 255,
    Number.parseInt(clean.slice(4, 6), 16) / 255,
  ];
}

function pushPdfText(
  cmds: string[],
  raw: string,
  x: number,
  yBottom: number,
  size: number,
  rgb: readonly [number, number, number],
  encodeText: PdfTextEncoder,
): void {
  const encoded = encodeText(raw);
  cmds.push(
    `BT ${encoded.font} ${size.toFixed(1)} Tf ${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} rg 1 0 0 1 ${x.toFixed(2)} ${yBottom.toFixed(2)} Tm ${encoded.literal} Tj ET`,
  );
}

function appendPdfArcBeziers(
  ops: string[],
  cx: number,
  pdfCy: number,
  r: number,
  startAngle: number,
  endAngle: number,
): void {
  const sweep = endAngle - startAngle;
  if (sweep <= 0) return;
  const steps = Math.max(1, Math.ceil(sweep / (Math.PI / 2)));
  const step = sweep / steps;
  const k = (4 / 3) * Math.tan(step / 4);
  for (let i = 0; i < steps; i++) {
    const a0 = startAngle + i * step;
    const a1 = a0 + step;
    const x0 = cx + r * Math.cos(a0);
    const y0 = pdfCy - r * Math.sin(a0);
    const x3 = cx + r * Math.cos(a1);
    const y3 = pdfCy - r * Math.sin(a1);
    const c1x = x0 - k * r * Math.sin(a0);
    const c1y = y0 - k * r * Math.cos(a0);
    const c2x = x3 + k * r * Math.sin(a1);
    const c2y = y3 + k * r * Math.cos(a1);
    ops.push(
      `${c1x.toFixed(2)} ${c1y.toFixed(2)} ${c2x.toFixed(2)} ${c2y.toFixed(2)} ${x3.toFixed(2)} ${y3.toFixed(2)} c`,
    );
  }
}

function drawPieChartPdf(cmds: string[], ch: LayoutChart, plot: PlotRect, pageH: number): void {
  const geom = computePieGeometry(ch.chart, plot);
  if (!geom) return;
  const pdfCy = pageH - geom.cy;
  for (const slice of geom.slices) {
    if (slice.sliceAngle <= 0) continue;
    const [r, g, b] = hexRgb(slice.color);
    const sx = geom.cx + geom.radius * Math.cos(slice.startAngle);
    const sy = pdfCy - geom.radius * Math.sin(slice.startAngle);
    const ops = [
      `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`,
      `${geom.cx.toFixed(2)} ${pdfCy.toFixed(2)} m`,
      `${sx.toFixed(2)} ${sy.toFixed(2)} l`,
    ];
    appendPdfArcBeziers(ops, geom.cx, pdfCy, geom.radius, slice.startAngle, slice.endAngle);
    ops.push("h f");
    cmds.push(ops.join(" "));
  }
}

function drawCartesianAxesPdf(
  cmds: string[],
  plan: ChartCartesianPlan,
  plot: PlotRect,
  cats: readonly string[],
  catFmt: string | undefined,
  date1904: boolean,
  pageH: number,
  encodeText: PdfTextEncoder,
): void {
  const pyBottom = pageH - (plot.y + plot.h);
  const pyTop = pageH - plot.y;
  const tickRgb: readonly [number, number, number] = [0.278, 0.333, 0.412];
  cmds.push(
    `0.796 0.835 0.882 RG 0.75 w ${plot.x.toFixed(2)} ${pyTop.toFixed(2)} m ${plot.x.toFixed(2)} ${pyBottom.toFixed(2)} l ${(plot.x + plot.w).toFixed(2)} ${pyBottom.toFixed(2)} l S`,
  );
  const { minVal, maxVal } = plan.primaryRange;
  const step = (maxVal - minVal) / 2;
  const mid = (maxVal + minVal) / 2;
  const fmt = (v: number) => formatAxisTick(v, plan.percentStacked, plan.valFmt, step);
  if (plan.horizontal) {
    pushPdfText(cmds, fmt(minVal), plot.x - 4, pyBottom - 10, 7.5, tickRgb, encodeText);
    pushPdfText(cmds, fmt(mid), plot.x + plot.w / 2 - 6, pyBottom - 10, 7.5, tickRgb, encodeText);
    pushPdfText(cmds, fmt(maxVal), plot.x + plot.w - 10, pyBottom - 10, 7.5, tickRgb, encodeText);
    const catStep = cats.length > 0 ? plot.h / cats.length : plot.h;
    for (let i = 0; i < cats.length; i++) {
      const lbl = formatChartCategory(cats[i] ?? "", catFmt, date1904);
      const cy = pageH - (plot.y + (i + 0.5) * catStep + 2.5);
      pushPdfText(cmds, lbl, plot.x - 30, cy, 7.5, tickRgb, encodeText);
    }
    return;
  }
  pushPdfText(cmds, fmt(maxVal), plot.x - 28, pyTop - 5, 7.5, tickRgb, encodeText);
  pushPdfText(cmds, fmt(mid), plot.x - 28, pyBottom + plot.h / 2 - 2.5, 7.5, tickRgb, encodeText);
  pushPdfText(cmds, fmt(minVal), plot.x - 28, pyBottom, 7.5, tickRgb, encodeText);
  for (let i = 0; i < cats.length; i++) {
    const lbl = formatChartCategory(cats[i] ?? "", catFmt, date1904);
    const cx = categoryCenterX(plot, i, cats.length);
    pushPdfText(
      cmds,
      lbl,
      cx - Math.min(18, lbl.length * 2.1),
      pyBottom - 10,
      7.5,
      tickRgb,
      encodeText,
    );
  }
}

function drawBarsPdf(
  cmds: string[],
  items: readonly IndexedChartSeries[],
  plan: ChartCartesianPlan,
  range: ChartCartesianPlan["primaryRange"],
  plot: PlotRect,
  pageH: number,
): void {
  if (items.length === 0) return;
  const { bars, basePos } = computeBarGroupGeometry(
    items,
    range,
    plot,
    plan.horizontal,
    plan.stacked,
    plan.percentStacked,
  );
  if (range.minVal < 0 && range.maxVal > 0) {
    const zeroLine = plan.horizontal
      ? `${basePos.toFixed(2)} ${(pageH - (plot.y + plot.h)).toFixed(2)} m ${basePos.toFixed(2)} ${(pageH - plot.y).toFixed(2)} l S`
      : `${plot.x.toFixed(2)} ${(pageH - basePos).toFixed(2)} m ${(plot.x + plot.w).toFixed(2)} ${(pageH - basePos).toFixed(2)} l S`;
    cmds.push(`0.580 0.639 0.722 RG 0.6 w ${zeroLine}`);
  }
  for (const bar of bars) {
    const [r, g, b] = hexRgb(bar.color);
    const pdfY = pageH - (bar.y + bar.h);
    cmds.push(
      `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg ${bar.x.toFixed(2)} ${pdfY.toFixed(2)} ${bar.w.toFixed(2)} ${bar.h.toFixed(2)} re f`,
    );
  }
}

function drawLinesPdf(
  cmds: string[],
  lines: readonly IndexedChartSeries[],
  range: ChartCartesianPlan["primaryRange"],
  plot: PlotRect,
  catCount: number,
  pageH: number,
): void {
  for (const item of lines) {
    const segments = computeLineSegments(item, range, plot, catCount);
    const [r, g, b] = hexRgb(resolveSeriesColor(item.series, item.colorIndex));
    for (const seg of segments) {
      if (seg.length === 0) continue;
      const ops = seg.map(
        (pt, i) => `${pt.x.toFixed(2)} ${(pageH - pt.y).toFixed(2)} ${i === 0 ? "m" : "l"}`,
      );
      cmds.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} RG 1.5 w ${ops.join(" ")} S`);
    }
  }
}

function drawLegendPdf(
  cmds: string[],
  items: readonly { label: string; color: string }[],
  x: number,
  yBottom: number,
  maxWidth: number,
  encodeText: PdfTextEncoder,
): void {
  let cx = x;
  const rightLimit = x + maxWidth;
  for (const item of items) {
    if (cx + 22 > rightLimit) break;
    const [r, g, b] = hexRgb(item.color);
    cmds.push(
      `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg ${cx.toFixed(2)} ${yBottom.toFixed(2)} 6.00 6.00 re f`,
    );
    pushPdfText(cmds, item.label, cx + 9, yBottom + 0.5, 7.5, [0.2, 0.255, 0.333], encodeText);
    cx += 16 + Math.min(84, item.label.length * 4.5);
  }
}

function resolvePdfChartMeta(ch: LayoutChart) {
  const legendItems = resolveLegendItems(ch.chart);
  const hasLegend = shouldShowLegend(ch.chart, legendItems);
  const horizontal = isHorizontalBar(ch.chart);
  const hasSecondary =
    !horizontal &&
    Boolean(ch.chart.hasSecondaryAxis || ch.chart.series.some((s) => s.axis === "secondary"));
  const catSeries = ch.chart.series.find((s) => s.categories.length > 0);
  const cats = catSeries?.categories ?? [];
  const catFmt = ch.chart.catAxis?.numFmt ?? catSeries?.categoryFormatCode;
  const isBoxedPlot = ch.chart.type !== "pie" && ch.chart.type !== "unsupported";
  const { padLeft, padRight } = computeChartSidePadding(
    ch.chart,
    isBoxedPlot,
    horizontal,
    hasSecondary,
  );
  const plotW = Math.max(20, ch.width - padLeft - padRight);
  const catLayout =
    isBoxedPlot && !horizontal
      ? planCategoryLabelLayout(cats, plotW, catFmt, ch.chart.date1904 ?? false)
      : undefined;
  const plot = computeChartPlotRect(
    ch.chart,
    { x: ch.x, y: ch.y, width: ch.width, height: ch.height },
    hasLegend,
    hasSecondary,
    catLayout,
  );
  return { legendItems, hasLegend, cats, catFmt, plot };
}

function drawCartesianChartPdf(
  cmds: string[],
  ch: LayoutChart,
  plot: PlotRect,
  cats: readonly string[],
  catFmt: string | undefined,
  pageH: number,
  encodeText: PdfTextEncoder,
): void {
  const plan = resolveChartCartesianPlan(ch.chart);
  drawCartesianAxesPdf(
    cmds,
    plan,
    plot,
    cats,
    catFmt,
    ch.chart.date1904 ?? false,
    pageH,
    encodeText,
  );
  drawBarsPdf(cmds, plan.primaryBars, plan, plan.primaryRange, plot, pageH);
  if (plan.secondaryRange) {
    drawBarsPdf(cmds, plan.secondaryBars, plan, plan.secondaryRange, plot, pageH);
  }
  if (!plan.horizontal) {
    drawLinesPdf(cmds, plan.primaryLines, plan.primaryRange, plot, cats.length, pageH);
    if (plan.secondaryRange) {
      drawLinesPdf(cmds, plan.secondaryLines, plan.secondaryRange, plot, cats.length, pageH);
    }
  }
}

/** Renders an OOXML chart into PDF vector commands sharing geometry with the viewer canvas (#599, #1214). */
export function drawChartCmdsPdf(
  cmds: string[],
  ch: LayoutChart,
  pageH: number,
  encodeText: PdfTextEncoder,
  onWarning?: (msg: string) => void,
): void {
  const { legendItems, hasLegend, cats, catFmt, plot } = resolvePdfChartMeta(ch);
  const y = pageH - ch.y - ch.height;
  cmds.push(
    `1 1 1 rg ${ch.x.toFixed(2)} ${y.toFixed(2)} ${ch.width.toFixed(2)} ${ch.height.toFixed(2)} re f`,
    `0.796 0.835 0.882 RG 0.75 w ${ch.x.toFixed(2)} ${y.toFixed(2)} ${ch.width.toFixed(2)} ${ch.height.toFixed(2)} re S`,
  );
  if (ch.chart.title) {
    pushPdfText(
      cmds,
      ch.chart.title,
      ch.x + 10,
      y + ch.height - 15,
      10,
      [0.059, 0.09, 0.165],
      encodeText,
    );
  }
  if (ch.chart.type === "unsupported") {
    const label = resolveUnsupportedChartLabel(ch.chart);
    onWarning?.(`PDF export: ${label}${ch.chart.title ? ` (${ch.chart.title})` : ""}`);
    const estW = Math.min(plot.w - 8, label.length * 4.8);
    pushPdfText(
      cmds,
      label,
      plot.x + (plot.w - estW) / 2,
      pageH - (plot.y + plot.h / 2) - 3,
      9,
      [0.392, 0.455, 0.545],
      encodeText,
    );
    return;
  }
  if (ch.chart.type === "pie") drawPieChartPdf(cmds, ch, plot, pageH);
  else drawCartesianChartPdf(cmds, ch, plot, cats, catFmt, pageH, encodeText);
  if (hasLegend) {
    const lx = ch.chart.type === "pie" ? ch.x + 12 : plot.x;
    const lw = ch.chart.type === "pie" ? Math.max(20, ch.width - 24) : plot.w;
    drawLegendPdf(cmds, legendItems, lx, y + 6, lw, encodeText);
  }
}
