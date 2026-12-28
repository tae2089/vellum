import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import type { PlotRect } from "../../office-chart-axes.js";
import { extractSolidFillHex } from "../../office-chart-format.js";
import type { ChartCartesianPlan } from "../../office-chart-geometry.js";
import { matchBalancedTags } from "../../office-xml-balance.js";
import type { OoxmlChart } from "../chart-types.js";
import { parseChartLineAppearance } from "../line-appearance.js";
import { type SeriesGeometry, seriesGeometry } from "./series-geometry.js";

export interface ChartErrorBar {
  /** A horizontal bar of a scatter series; other bars go along the values. */
  horizontal?: boolean;
  side: "both" | "plus" | "minus";
  kind: "fixedVal" | "percentage" | "stdDev" | "stdErr" | "cust";
  amount: number;
  /** Per-point amounts of a custom error bar. */
  plus?: number[];
  minus?: number[];
  noEndCap?: boolean;
  color?: string;
  width?: number;
}

const KINDS = new Set(["fixedVal", "percentage", "stdDev", "stdErr", "cust"]);
const CAP = 4;

function value(xml: string, tag: string): string | undefined {
  const block = matchTagBlocks(xml, tag)[0];
  return block ? (getXmlAttr(block.header, "val") ?? undefined) : undefined;
}

/** The cached or literal numbers of `c:plus` / `c:minus`, by point index. */
function points(xml: string, tag: string): number[] | undefined {
  const block = matchBalancedTags(xml, [tag])[0];
  if (!block) return undefined;
  const out: number[] = [];
  for (const point of matchTagBlocks(block.body, "c:pt")) {
    const index = Number.parseInt(getXmlAttr(point.header, "idx") ?? "", 10);
    const number = Number.parseFloat(matchTagBlocks(point.body, "c:v")[0]?.body ?? "");
    if (index >= 0 && index < 65_536 && Number.isFinite(number)) out[index] = number;
  }
  return out;
}

/** How the bar looks: its line and whether the ends are capped. */
function errorBarStyle(body: string): Pick<ChartErrorBar, "noEndCap" | "color" | "width"> {
  const shape = matchBalancedTags(body, ["c:spPr"])[0]?.body ?? "";
  const color = extractSolidFillHex(matchBalancedTags(shape, ["a:ln"])[0]?.body ?? "");
  const width = parseChartLineAppearance(`<c:spPr>${shape}</c:spPr>`)?.width;
  return {
    ...(["1", "true"].includes(value(body, "c:noEndCap") ?? "") ? { noEndCap: true } : {}),
    ...(color ? { color } : {}),
    ...(width !== undefined ? { width } : {}),
  };
}

function parseErrorBar(body: string): ChartErrorBar[] {
  const kind = value(body, "c:errValType") ?? "fixedVal";
  if (!KINDS.has(kind)) return [];
  const side = value(body, "c:errBarType");
  const amount = Number.parseFloat(value(body, "c:val") ?? "");
  const plus = points(body, "c:plus");
  const minus = points(body, "c:minus");
  return [
    {
      ...(value(body, "c:errDir") === "x" ? { horizontal: true } : {}),
      side: side === "plus" || side === "minus" ? side : "both",
      kind: kind as ChartErrorBar["kind"],
      amount: Number.isFinite(amount) ? amount : 1,
      ...(plus ? { plus } : {}),
      ...(minus ? { minus } : {}),
      ...errorBarStyle(body),
    },
  ];
}

/** The error bars of a series, in both directions. */
export function parseErrorBars(serXml: string): ChartErrorBar[] {
  return matchBalancedTags(serXml, ["c:errBars"]).flatMap(({ body }) => parseErrorBar(body));
}

interface Spread {
  mean: number;
  deviation: number;
  count: number;
}

function spread(values: readonly number[]): Spread {
  const known = values.filter((v) => Number.isFinite(v));
  const count = known.length;
  const mean = known.reduce((sum, v) => sum + v, 0) / Math.max(1, count);
  const square = known.reduce((sum, v) => sum + (v - mean) ** 2, 0) / Math.max(1, count - 1);
  return { mean, deviation: Math.sqrt(square), count };
}

/** The values an error bar reaches from and to at one point. */
export function errorRange(
  bar: ChartErrorBar,
  values: readonly number[],
  index: number,
): { center: number; low: number; high: number } | undefined {
  const own = values[index];
  if (own === undefined || !Number.isFinite(own)) return undefined;
  const { mean, deviation, count } = spread(values);
  // Standard deviation bars stand around the mean of the series, the others around the point.
  const center = bar.kind === "stdDev" ? mean : own;
  const amounts = {
    fixedVal: () => [bar.amount, bar.amount],
    percentage: () => [(Math.abs(own) * bar.amount) / 100, (Math.abs(own) * bar.amount) / 100],
    stdDev: () => [deviation * bar.amount, deviation * bar.amount],
    stdErr: () => [deviation / Math.sqrt(count), deviation / Math.sqrt(count)],
    cust: () => [bar.plus?.[index] ?? 0, bar.minus?.[index] ?? 0],
  };
  const [up = 0, down = 0] = amounts[bar.kind]();
  return {
    center,
    low: bar.side === "plus" ? center : center - down,
    high: bar.side === "minus" ? center : center + up,
  };
}

function strokeBar(
  ctx: CanvasRenderingContext2D,
  geometry: SeriesGeometry,
  bar: ChartErrorBar,
  index: number,
): void {
  const range = errorRange(bar, bar.horizontal ? geometry.xs : geometry.values, index);
  if (!range) return;
  const coordinate = bar.horizontal ? geometry.along : geometry.value;
  const along = bar.horizontal
    ? geometry.value(geometry.values[index] ?? Number.NaN)
    : geometry.category(index);
  // Stacking moves the drawn point away from its value; the bar moves with it.
  const shift = bar.horizontal
    ? 0
    : geometry.tip(index) - geometry.value(geometry.values[index] ?? 0);
  const [low, high] = [coordinate(range.low) + shift, coordinate(range.high) + shift];
  const across = geometry.horizontal !== Boolean(bar.horizontal);
  const line = (a: number, b: number, c: number, d: number) => {
    if (across) {
      ctx.moveTo(b, a);
      ctx.lineTo(d, c);
    } else {
      ctx.moveTo(a, b);
      ctx.lineTo(c, d);
    }
  };
  ctx.beginPath();
  line(along, low, along, high);
  if (!bar.noEndCap) {
    if (bar.side !== "plus") line(along - CAP, low, along + CAP, low);
    if (bar.side !== "minus") line(along - CAP, high, along + CAP, high);
  }
  ctx.stroke();
}

/** Draws the saved error bars over their series, inside the plot (#3392). */
export function drawErrorBars(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  plan: ChartCartesianPlan,
  plot: PlotRect,
  errorBars: Readonly<Record<number, readonly ChartErrorBar[]>>,
): void {
  for (const [index, bars] of Object.entries(errorBars)) {
    const geometry = seriesGeometry(chart, plan, plot, Number(index));
    if (!geometry) continue;
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x, plot.y, plot.w, plot.h);
    ctx.clip();
    for (const bar of bars) {
      ctx.strokeStyle = bar.color ?? "#0f172a";
      ctx.lineWidth = bar.width ?? 1;
      // A category axis has no numbers to reach along.
      if (bar.horizontal && !geometry.numericX) continue;
      geometry.values.forEach((_, i) => {
        strokeBar(ctx, geometry, bar, i);
      });
    }
    ctx.restore();
  }
}
