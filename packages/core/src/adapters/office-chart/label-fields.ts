import { decodeXmlEntities } from "../../xml-entities.js";
import { extractAllTagBodies, matchBalancedTags } from "../office-xml-balance.js";

export type LabelToken = { text: string } | { field: string };

export function parseRichLabelTokens(body: string): LabelToken[] | undefined {
  const paragraphs = matchBalancedTags(body, ["a:p"]);
  const tokens: LabelToken[] = [];
  for (const [i, paragraph] of paragraphs.entries()) {
    if (i > 0) tokens.push({ text: "\n" });
    for (const run of matchBalancedTags(paragraph.body, ["a:r", "a:fld", "a:br"])) {
      if (run.tag === "a:fld") {
        const type = /\btype\s*=\s*["']([^"']+)["']/.exec(run.attrs)?.[1];
        tokens.push({ field: type?.trim().toUpperCase() ?? "" });
      } else {
        const raw = run.tag === "a:br" ? "\n" : extractAllTagBodies(run.body, "a:t").join("");
        tokens.push({ text: decodeXmlEntities(raw) });
      }
    }
  }
  return tokens.length ? tokens : undefined;
}

/** Reads saved cell-range texts only; never fetches an external workbook. */
export function parseLabelRangeCache(xml: string): Record<number, string> | undefined {
  const range = matchBalancedTags(xml, ["c15:datalabelsRange", "c:ser"]).find(
    (n) => n.tag === "c15:datalabelsRange",
  );
  const cache = range && matchBalancedTags(range.body, ["c15:dlblRangeCache"])[0];
  if (!cache) return undefined;
  const labels: Record<number, string> = {};
  for (const pt of matchBalancedTags(cache.body, ["c:pt", "c15:pt"])) {
    const idx = Number(/\bidx\s*=\s*["']([0-9]+)["']/.exec(pt.attrs)?.[1]);
    if (!(idx <= 10000)) continue;
    const raw = extractAllTagBodies(pt.body, "c:v")[0] ?? extractAllTagBodies(pt.body, "c15:v")[0];
    if (raw !== undefined) labels[idx] = decodeXmlEntities(raw);
  }
  return labels;
}

export function renderLabelTokens(
  tokens: readonly LabelToken[],
  fields: {
    value: string;
    category: string;
    series: string;
    percentage?: string | undefined;
    cell?: string | undefined;
  },
): string {
  const values = new Map<string, string | undefined>([
    ["VALUE", fields.value],
    ["CATEGORYNAME", fields.category],
    ["SERIESNAME", fields.series],
    ["PERCENTAGE", fields.percentage],
    ["CELLRANGE", fields.cell],
  ]);
  return tokens
    .map((token) => ("text" in token ? token.text : (values.get(token.field) ?? fields.value)))
    .join("");
}
