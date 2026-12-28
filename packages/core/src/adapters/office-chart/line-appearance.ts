import type { ChartLinePoint } from "../office-chart-geometry.js";
import { matchBalancedTags } from "../office-xml-balance.js";

const dashPatterns: Readonly<Record<string, readonly number[]>> = {
  dot: [1, 3],
  dash: [4, 3],
  lgDash: [8, 3],
  dashDot: [4, 3, 1, 3],
  lgDashDot: [8, 3, 1, 3],
  lgDashDotDot: [8, 3, 1, 3, 1, 3],
  sysDot: [1, 1],
  sysDash: [3, 1],
  sysDashDot: [3, 1, 1, 1],
  sysDashDotDot: [3, 1, 1, 1, 1, 1],
};

export interface ChartLineAppearance {
  width?: number;
  dash?: readonly number[];
  hideMarkers?: true;
  smooth?: true;
}

function tagVal(attrs: string | undefined, name = "val"): string | undefined {
  const pattern = name === "w" ? /\bw\s*=\s*["']([^"']+)["']/ : /\bval\s*=\s*["']([^"']+)["']/;
  return pattern.exec(attrs ?? "")?.[1];
}

export function parseChartLineAppearance(series: string): ChartLineAppearance | undefined {
  const parts = matchBalancedTags(series, [
    "c:spPr",
    "c:marker",
    "c:smooth",
    "c:trendline",
    "c:dPt",
    "c:dLbls",
    "c:errBars",
    "c:extLst",
  ]);
  const shape = parts.find(({ tag }) => tag === "c:spPr");
  const line = matchBalancedTags(shape?.body ?? "", ["a:ln"])[0];
  const width = tagVal(line?.attrs, "w");
  const emu = width && /^\d+$/.test(width) ? Number(width) : NaN;
  const dash = tagVal(matchBalancedTags(line?.body ?? "", ["a:prstDash"])[0]?.attrs);
  const marker = parts.find(({ tag }) => tag === "c:marker");
  const hidden = tagVal(matchBalancedTags(marker?.body ?? "", ["c:symbol"])[0]?.attrs) === "none";
  const smooth = parts.find(({ tag }) => tag === "c:smooth");
  const curve = smooth && [undefined, "1", "true"].includes(tagVal(smooth.attrs));
  const pattern = dash ? dashPatterns[dash] : undefined;
  if (!Number.isFinite(emu) && !pattern && !hidden && !curve) return undefined;
  return {
    ...(Number.isFinite(emu) ? { width: Math.min(1584000, emu) / 12700 } : {}),
    ...(pattern ? { dash: pattern } : {}),
    ...(hidden ? { hideMarkers: true } : {}),
    ...(curve ? { smooth: true } : {}),
  };
}

export function traceSmoothChartLine(
  ctx: CanvasRenderingContext2D,
  points: readonly ChartLinePoint[],
  i: number,
  end: ChartLinePoint,
): void {
  const start = points[i - 1];
  if (!start) return;
  const before = points[i - 2] ?? start;
  const after = points[i + 1] ?? end;
  const low = Math.min(start.y, end.y);
  const high = Math.max(start.y, end.y);
  const clamp = (y: number) => Math.max(low, Math.min(high, y));
  const dx = (end.x - start.x) / 3;
  ctx.bezierCurveTo(
    start.x + dx,
    clamp(start.y + (end.y - before.y) / 6),
    end.x - dx,
    clamp(end.y - (after.y - start.y) / 6),
    end.x,
    end.y,
  );
}
