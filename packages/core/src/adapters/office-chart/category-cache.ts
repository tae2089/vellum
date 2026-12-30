import { extractLimitedTagBodies, matchBalancedTags } from "../office-xml-balance.js";

/** Includes the leaf categories and all displayed parent levels. */
const OOXML_CHART_MAX_CATEGORY_LEVELS = 8;

export function readCategoryCache(block: string | undefined) {
  const ref = matchBalancedTags(block ?? "", ["c:multiLvlStrRef"])[0];
  const cache = matchBalancedTags(ref?.body ?? "", ["c:multiLvlStrCache"])[0];
  return extractLimitedTagBodies(cache?.body ?? "", "c:lvl", OOXML_CHART_MAX_CATEGORY_LEVELS);
}

export function categoryLimitWarning(omitted: number): string | undefined {
  if (omitted === 0) return undefined;
  return `Omitted ${omitted} of the chart's category levels because the limit is ${OOXML_CHART_MAX_CATEGORY_LEVELS} per series.`;
}
