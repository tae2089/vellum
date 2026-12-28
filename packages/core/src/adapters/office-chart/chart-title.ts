import { decodeXmlEntities } from "../../xml-entities.js";
import { extractAllTagBodies, matchBalancedTags } from "../office-xml-balance.js";
import type { OoxmlChart, OoxmlChartSeries } from "./chart-types.js";

interface TitleSource {
  text?: string;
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

export function readChartTitle(xml: string): TitleSource {
  const scope = matchBalancedTags(xml, ["c:chart"])[0]?.body ?? xml;
  const candidates = matchBalancedTags(scope, ["c:title", "c:plotArea", "c:autoTitleDeleted"]);
  const title = candidates.find((node) => node.tag === "c:title");
  if (!title) return {};
  const rich = readRichTitle(title.body);
  if (rich) return { text: decodeXmlEntities(rich) };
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
): Pick<OoxmlChart, "title"> {
  const title =
    source.text ?? (source.automatic && series.length === 1 ? series[0]?.name : undefined);
  return title ? { title } : {};
}
