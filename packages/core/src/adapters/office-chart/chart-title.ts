import { extractAllTagBodies, matchBalancedTags } from "../office-xml-balance.js";

export function extractDirectChartTitle(xml: string): string {
  const chartNode = matchBalancedTags(xml, ["c:chart"])[0];
  const scope = chartNode?.body ?? xml;
  const title = matchBalancedTags(scope, ["c:title", "c:plotArea"]).find(
    (n) => n.tag === "c:title",
  );
  if (!title) return "";
  const rich = extractAllTagBodies(title.body, "a:t").join("").trim();
  if (rich) return rich;
  const cache = matchBalancedTags(title.body, ["c:strCache"])[0];
  return cache ? (extractAllTagBodies(cache.body, "c:v")[0] ?? "").trim() : "";
}
