import { matchBalancedTags } from "../office-xml-balance.js";

export function extractAxIds(block: string): string[] {
  const ids: string[] = [];
  for (const m of block.matchAll(/<c:axId\b[^>]*\bval\s*=\s*["']([^"']+)["']/g)) {
    if (m[1]) ids.push(m[1]);
  }
  return ids;
}

export function resolveSecondaryValAxIds(plotArea: string, scatterXId?: string): Set<string> {
  const valAxes = matchBalancedTags(plotArea, ["c:valAx"]);
  const secondary = new Set<string>();
  if (valAxes.length < 2) return secondary;
  const parsed = valAxes
    .map((ax) => ({
      id: extractAxIds(ax.body)[0],
      pos: /<c:axPos\b[^>]*\bval\s*=\s*["']([^"']+)["']/.exec(ax.body)?.[1]?.toLowerCase(),
    }))
    .filter(
      (ax): ax is { id: string; pos: string | undefined } => Boolean(ax.id) && ax.id !== scatterXId,
    );
  if (parsed.length < 2) return secondary;
  const primary = parsed.find((ax) => ax.pos === "l" || ax.pos === "b") ?? parsed[0];
  for (const ax of parsed) {
    if (ax.id !== primary?.id) secondary.add(ax.id);
  }
  return secondary;
}

export function readScatterXAxisId(
  plots: ReturnType<typeof matchBalancedTags>,
): string | undefined {
  const scatter = plots.find(({ tag }) => tag === "c:scatterChart");
  return scatter ? extractAxIds(scatter.body)[0] : undefined;
}

export function resolveOrthogonalValAxIds(
  plotArea: string,
  plots: ReturnType<typeof matchBalancedTags>,
): Set<string> {
  const bars = new Set(
    plots.filter(({ tag }) => tag === "c:barChart").flatMap(({ body }) => extractAxIds(body)),
  );
  const lines = new Set(
    plots.filter(({ tag }) => tag === "c:lineChart").flatMap(({ body }) => extractAxIds(body)),
  );
  return new Set(
    matchBalancedTags(plotArea, ["c:valAx"]).flatMap(({ body }) => {
      const id = extractAxIds(body)[0];
      const vertical = /<c:axPos\b[^>]*\bval\s*=\s*["'][lr]["']/.test(body);
      return id && !bars.has(id) && (lines.has(id) || vertical) ? [id] : [];
    }),
  );
}
