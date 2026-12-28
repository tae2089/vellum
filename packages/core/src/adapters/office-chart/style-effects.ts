import type { PlotRect } from "../office-chart-axes.js";
import type { ChartBounds } from "../office-chart-geometry.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import { findDirectXmlChildren } from "../pptx/pptx-font-utils.js";
import {
  type ChartFrame,
  chartFramePaint,
  drawChartPlotFrame,
  readFrameShape,
  resolveChartFrameTheme,
} from "./chart-frame.js";
import type { OoxmlChart } from "./chart-types.js";
import { builtInPlotBackground, toneChartColor } from "./series-styles.js";

export interface ChartShadowEffect {
  color: string;
  blur: number;
  offsetX: number;
  offsetY: number;
}

export interface ChartGlossEffect {
  highlight: number;
  shade: number;
  crisp?: true;
}

export interface ChartStyleEffects {
  shadow?: ChartShadowEffect;
  gloss?: ChartGlossEffect;
}

export interface Chart3DWallsPalette {
  floor: string;
  sideWall: string;
  backWall: string;
}

export interface Chart3DSurface {
  is3D?: true;
  floor?: ChartFrame;
  sideWall?: ChartFrame;
  backWall?: ChartFrame;
}

/** Office built-in chart style groups 2–6 apply progressive drop shadow and gloss effects. */
export function builtInChartEffects(style: number): ChartStyleEffects | undefined {
  if (style <= 8) return undefined;
  if (style <= 16) {
    return {
      shadow: { color: "rgba(0, 0, 0, 0.16)", blur: 3, offsetX: 1, offsetY: 2 },
      gloss: { highlight: 0.16, shade: 0.08 },
    };
  }
  if (style <= 24) {
    return {
      shadow: { color: "rgba(0, 0, 0, 0.24)", blur: 5, offsetX: 2, offsetY: 3 },
      gloss: { highlight: 0.24, shade: 0.14 },
    };
  }
  if (style <= 32) {
    return {
      shadow: { color: "rgba(0, 0, 0, 0.30)", blur: 6, offsetX: 2, offsetY: 3 },
      gloss: { highlight: 0.34, shade: 0.18, crisp: true },
    };
  }
  if (style <= 40) {
    return {
      shadow: { color: "rgba(0, 0, 0, 0.22)", blur: 4, offsetX: 1.5, offsetY: 2.5 },
      gloss: { highlight: 0.22, shade: 0.12 },
    };
  }
  return {
    shadow: { color: "rgba(0, 0, 0, 0.50)", blur: 6, offsetX: 2, offsetY: 3 },
    gloss: { highlight: 0.32, shade: 0.2, crisp: true },
  };
}

/** Built-in 3D wall and floor tones derived from the chart style group and document theme. */
export function builtIn3DWalls(
  style: number,
  theme: ReadonlyMap<string, string>,
): Chart3DWallsPalette {
  const dark = theme.get("dk1") ?? (style >= 41 ? "#101010" : "#000000");
  if (style >= 41) {
    return {
      backWall: toneChartColor(dark, 0.14),
      sideWall: toneChartColor(dark, 0.08),
      floor: toneChartColor(dark, 0.22),
    };
  }
  const tinted = builtInPlotBackground(style, theme);
  if (tinted) {
    return {
      backWall: tinted,
      sideWall: toneChartColor(tinted, -0.08),
      floor: toneChartColor(tinted, -0.14),
    };
  }
  return {
    backWall: toneChartColor(dark, 0.92),
    sideWall: toneChartColor(dark, 0.86),
    floor: toneChartColor(dark, 0.8),
  };
}

const DEFAULT_3D_WALLS: Chart3DWallsPalette = {
  backWall: "#f1f5f9",
  sideWall: "#e2e8f0",
  floor: "#cbd5e1",
};

function readWallFrame(chartBody: string, tag: "c:floor" | "c:sideWall" | "c:backWall") {
  const wall = findDirectXmlChildren(chartBody).find((node) => node.tag === tag);
  if (!wall) return undefined;
  const spPr = findDirectXmlChildren(wall.body).find((node) => node.tag === "c:spPr");
  return spPr ? readFrameShape(spPr.body, false) : undefined;
}

/** Reads `<c:floor>`, `<c:sideWall>`, `<c:backWall>`, and `<c:view3D>` from `<c:chart>`. */
export function readChart3DSurface(xml: string, is3DPlot: boolean): Chart3DSurface | undefined {
  const chartBody = matchBalancedTags(xml, ["c:chart"])[0]?.body ?? xml;
  const hasView3D = findDirectXmlChildren(chartBody).some(({ tag }) => tag === "c:view3D");
  const floor = readWallFrame(chartBody, "c:floor");
  const sideWall = readWallFrame(chartBody, "c:sideWall");
  const backWall = readWallFrame(chartBody, "c:backWall");
  if (!is3DPlot && !hasView3D && !floor && !sideWall && !backWall) return undefined;
  return {
    ...(is3DPlot || hasView3D ? { is3D: true } : {}),
    ...(floor ? { floor } : {}),
    ...(sideWall ? { sideWall } : {}),
    ...(backWall ? { backWall } : {}),
  };
}

export function resolveChart3DSurfaceTheme(
  surface: Chart3DSurface,
  theme: ReadonlyMap<string, string>,
): Chart3DSurface {
  return {
    ...surface,
    ...(surface.floor ? { floor: resolveChartFrameTheme(surface.floor, theme) } : {}),
    ...(surface.sideWall ? { sideWall: resolveChartFrameTheme(surface.sideWall, theme) } : {}),
    ...(surface.backWall ? { backWall: resolveChartFrameTheme(surface.backWall, theme) } : {}),
  };
}

/** Builds a glossy gradient for a solid hex color, or returns the color unchanged. */
export function paintGlossFill(
  ctx: CanvasRenderingContext2D,
  bounds: ChartBounds,
  baseColor: string,
  gloss: ChartGlossEffect | undefined,
  horizontal: boolean,
): string | CanvasGradient {
  if (
    !gloss ||
    !/^#[0-9a-f]{6}$/i.test(baseColor) ||
    typeof ctx.createLinearGradient !== "function"
  ) {
    return baseColor;
  }
  const grad = horizontal
    ? ctx.createLinearGradient(bounds.x, bounds.y, bounds.x, bounds.y + bounds.height)
    : ctx.createLinearGradient(bounds.x, bounds.y, bounds.x + bounds.width, bounds.y);
  grad.addColorStop(0, toneChartColor(baseColor, gloss.highlight));
  if (gloss.crisp) {
    grad.addColorStop(0.48, toneChartColor(baseColor, gloss.highlight * 0.35));
    grad.addColorStop(0.5, baseColor);
  } else {
    grad.addColorStop(0.45, baseColor);
  }
  grad.addColorStop(1, toneChartColor(baseColor, -gloss.shade));
  return grad;
}

/** Applies a drop shadow around `draw` when the active style defines one. */
export function withChartShadow(
  ctx: CanvasRenderingContext2D,
  shadow: ChartShadowEffect | undefined,
  draw: () => void,
): void {
  if (!shadow) {
    draw();
    return;
  }
  ctx.save();
  ctx.shadowColor = shadow.color;
  ctx.shadowBlur = shadow.blur;
  ctx.shadowOffsetX = shadow.offsetX;
  ctx.shadowOffsetY = shadow.offsetY;
  draw();
  ctx.restore();
}

function paintWallPolygon(
  ctx: CanvasRenderingContext2D,
  points: readonly [number, number][],
  bounds: ChartBounds,
  frame: ChartFrame | undefined,
  fallback: string,
): void {
  const first = points[0];
  if (!first) return;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(first[0], first[1]);
  for (let i = 1; i < points.length; i++) {
    const pt = points[i];
    if (pt) ctx.lineTo(pt[0], pt[1]);
  }
  ctx.closePath();
  if (!frame?.noFill) {
    ctx.fillStyle = chartFramePaint(ctx, bounds, frame, fallback);
    ctx.fill();
  }
  const outline = frame?.strokeWidth ?? 0.75;
  if (!frame?.noStroke && outline > 0) {
    ctx.strokeStyle = frame?.strokeColor ?? "rgba(100, 116, 139, 0.45)";
    ctx.lineWidth = outline;
    ctx.stroke();
  }
  ctx.restore();
}

/** Paints 3D back wall, side wall, and floor inside the plot rectangle. */
export function drawChart3DWalls(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  plot: PlotRect,
): void {
  const surface = chart.surface3D;
  if (!surface) return;
  const defaults = chart.styleSurface?.walls3D ?? DEFAULT_3D_WALLS;
  const dx = Math.max(8, Math.min(18, Math.round(plot.w * 0.045)));
  const dy = Math.max(6, Math.min(14, Math.round(plot.h * 0.06)));
  const x0 = plot.x;
  const y0 = plot.y;
  const x1 = plot.x + plot.w;
  const y1 = plot.y + plot.h;
  paintWallPolygon(
    ctx,
    [
      [x0 + dx, y0],
      [x1, y0],
      [x1, y1 - dy],
      [x0 + dx, y1 - dy],
    ],
    { x: x0 + dx, y: y0, width: plot.w - dx, height: plot.h - dy },
    surface.backWall,
    defaults.backWall,
  );
  paintWallPolygon(
    ctx,
    [
      [x0, y0 + dy],
      [x0 + dx, y0],
      [x0 + dx, y1 - dy],
      [x0, y1],
    ],
    { x: x0, y: y0, width: dx, height: plot.h },
    surface.sideWall,
    defaults.sideWall,
  );
  paintWallPolygon(
    ctx,
    [
      [x0, y1],
      [x0 + dx, y1 - dy],
      [x1, y1 - dy],
      [x1 - dx, y1],
    ],
    { x: x0, y: y1 - dy, width: plot.w, height: dy },
    surface.floor,
    defaults.floor,
  );
}

/** Draws the 2D plot frame and/or 3D walls & floor behind cartesian series. */
export function drawChartPlotSurface(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  plot: PlotRect,
): void {
  if (!chart.surface3D || chart.plotFrame) drawChartPlotFrame(ctx, chart, plot);
  drawChart3DWalls(ctx, chart, plot);
}
