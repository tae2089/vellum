import { decodeXmlEntities } from "../../xml-entities.js";
import { extractAllTagBodies, matchBalancedTags } from "../office-xml-balance.js";
import { type ChartTextAppearance, parseTextAppearanceNode } from "./chart-text-appearance.js";
import type { OoxmlChart, OoxmlChartSeries } from "./chart-types.js";

export interface ChartTitleRun {
  text: string;
  style?: ChartTextAppearance;
}

interface TitleSource {
  text?: string;
  runs?: ChartTitleRun[][];
  automatic?: true;
}

function readRichTitle(body: string): string {
  const paragraphs = matchBalancedTags(body, ["a:p"]);
  if (!paragraphs.length) return extractAllTagBodies(body, "a:t").join("").trim();
  return paragraphs
    .map((p) =>
      matchBalancedTags(p.body, ["a:t", "a:br"])
        .map((n) => (n.tag === "a:br" ? "\n" : n.body))
        .join(""),
    )
    .join("\n")
    .trim();
}

function readStyledChartTitle(body: string): ChartTitleRun[][] | undefined {
  const rich = matchBalancedTags(body, ["c:rich"])[0];
  if (!rich) return undefined;
  const rows: ChartTitleRun[][] = [];
  for (const paragraph of matchBalancedTags(rich.body, ["a:p"])) {
    let row: ChartTitleRun[] = [];
    for (const run of matchBalancedTags(paragraph.body, ["a:r", "a:br", "a:t", "a:fld"])) {
      if (run.tag === "a:br") {
        rows.push(row);
        row = [];
        continue;
      }
      row.push(readChartTitleRun(run));
    }
    rows.push(row);
  }
  return rows.some((row) => row.some(({ style }) => style !== undefined)) ? rows : undefined;
}

function readChartTitleRun(run: { tag: string; body: string }): ChartTitleRun {
  const text = decodeXmlEntities(
    run.tag === "a:t" ? run.body : extractAllTagBodies(run.body, "a:t").join(""),
  );
  const style = parseTextAppearanceNode(matchBalancedTags(run.body, ["a:rPr"])[0]);
  return { text, ...(style && Object.keys(style).length ? { style } : {}) };
}

export function readChartTitle(xml: string): TitleSource {
  const scope = matchBalancedTags(xml, ["c:chart"])[0]?.body ?? xml;
  const candidates = matchBalancedTags(scope, ["c:title", "c:plotArea", "c:autoTitleDeleted"]);
  const title = candidates.find((node) => node.tag === "c:title");
  if (!title) return {};
  const rich = readRichTitle(title.body);
  if (rich) {
    const runs = readStyledChartTitle(title.body);
    return { text: decodeXmlEntities(rich), ...(runs ? { runs } : {}) };
  }
  const reference = matchBalancedTags(title.body, ["c:strRef"])[0];
  if (reference) {
    const cache = matchBalancedTags(reference.body, ["c:strCache"])[0];
    const value = cache ? extractAllTagBodies(cache.body, "c:v")[0]?.trim() : undefined;
    return value ? { text: decodeXmlEntities(value) } : {};
  }
  const deleted = candidates.find((node) => node.tag === "c:autoTitleDeleted");
  if (deleted && !/\bval\s*=\s*["'](?:0|false)["']/.test(deleted.attrs)) return {};
  return { automatic: true };
}

export function resolveChartTitle(
  source: TitleSource,
  series: readonly OoxmlChartSeries[],
): Pick<OoxmlChart, "title" | "titleRuns"> {
  const title =
    source.text ?? (source.automatic && series.length === 1 ? series[0]?.name : undefined);
  return title ? { title, ...(source.runs ? { titleRuns: source.runs } : {}) } : {};
}
