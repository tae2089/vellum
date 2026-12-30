import type { matchBalancedTags } from "../office-xml-balance.js";
import type { ChartAxisMarkup } from "./chart-xml-children.js";
import { isOverlayPlot } from "./plot-support.js";

export function extractAxIds(block: string): string[] {
  const ids: string[] = [];
  for (const m of block.matchAll(/<c:axId\b[^>]*\bval\s*=\s*["']([^"']+)["']/g)) {
    if (m[1]) ids.push(m[1]);
  }
  return ids;
}

export function plotAxisBinding(plot: string, scatter: boolean, secondary: ReadonlySet<string>) {
  const ids = extractAxIds(plot);
  const scatterXId = scatter ? ids.shift() : undefined;
  return { isSecondary: ids.some((id) => secondary.has(id)), scatterXId };
}

export function resolveSecondaryValAxIds(
  axes: readonly ChartAxisMarkup[],
  scatterXIds: ReadonlySet<string>,
): Set<string> {
  const valAxes = axes.filter(({ element }) => element.localName === "valAx");
  const secondary = new Set<string>();
  if (valAxes.length < 2) return secondary;
  const parsed = valAxes
    .map((ax) => ({
      id: ax.id,
      pos: ax.position?.toLowerCase(),
    }))
    .filter(
      (ax): ax is { id: string; pos: string | undefined } =>
        ax.id !== undefined && !scatterXIds.has(ax.id),
    );
  if (parsed.length < 2) return secondary;
  const primary = parsed.find((ax) => ax.pos === "l" || ax.pos === "b") ?? parsed[0];
  for (const ax of parsed) {
    if (ax.id !== primary?.id) secondary.add(ax.id);
  }
  return secondary;
}

export function readScatterXAxisIds(plots: ReturnType<typeof matchBalancedTags>): Set<string> {
  const ids = new Set<string>();
  for (const { tag, body } of plots) {
    if (tag !== "c:scatterChart") continue;
    const [id] = extractAxIds(body);
    if (id) ids.add(id);
  }
  return ids;
}

export function readBarAxisIds(plots: ReturnType<typeof matchBalancedTags>): Set<string> {
  return new Set(
    plots.filter(({ tag }) => tag === "c:barChart").flatMap(({ body }) => extractAxIds(body)),
  );
}

export function resolveOrthogonalValAxIds(
  axes: readonly ChartAxisMarkup[],
  plots: ReturnType<typeof matchBalancedTags>,
): Set<string> {
  const bars = readBarAxisIds(plots);
  const overlayIds = new Set(
    plots
      .filter(({ tag }) => isOverlayPlot(tag))
      .flatMap(({ tag, body }) => extractAxIds(body).slice(tag === "c:scatterChart" ? 1 : 0)),
  );
  const scatterX = readScatterXAxisIds(plots);
  return new Set(
    axes
      .filter(({ element }) => element.localName === "valAx")
      .flatMap(({ id, position }) => {
        const vertical = position === "l" || position === "r";
        return id && !bars.has(id) && !scatterX.has(id) && (overlayIds.has(id) || vertical)
          ? [id]
          : [];
      }),
  );
}
