import type { DocxTabStop } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks, parseMeasure } from "../docx-xml.js";

function parseSingleTabStop(header: string): DocxTabStop | null {
  const val = getXmlAttr(header, "w:val")?.toLowerCase() ?? "left";
  if (val === "num") return null;
  const rawPos = parseMeasure(getXmlAttr(header, "w:pos"));
  if (!Number.isFinite(rawPos) || rawPos <= 0) return null;
  const align: DocxTabStop["align"] =
    val === "center" || val === "right" || val === "decimal" ? val : "left";
  const rawLeader = getXmlAttr(header, "w:leader")?.toLowerCase();
  const leader: DocxTabStop["leader"] =
    rawLeader === "middledot"
      ? "middleDot"
      : rawLeader === "dot" ||
          rawLeader === "hyphen" ||
          rawLeader === "underscore" ||
          rawLeader === "heavy"
        ? rawLeader
        : "none";
  return {
    posPt: rawPos / 20,
    align,
    ...(val === "bar" ? { bar: true } : {}),
    ...(val === "clear" ? { clear: true } : {}),
    ...(leader !== "none" ? { leader } : {}),
  };
}

/** The stops a `w:tabs` block names, `w:val="clear"` ones included. */
export function parseTabPatch(pPrXml: string): DocxTabStop[] | undefined {
  const tabsBlock = matchTagBlocks(pPrXml, "w:tabs")[0]?.body;
  if (!tabsBlock) return undefined;
  return matchTagBlocks(tabsBlock, "w:tab").flatMap((tab) => parseSingleTabStop(tab.header) ?? []);
}

/** Stops of `patch` replace inherited ones at the same position; clears stay marked. */
export function mergeTabStops(
  inherited: readonly DocxTabStop[] | undefined,
  patch: readonly DocxTabStop[] | undefined,
): DocxTabStop[] | undefined {
  if (!inherited) return patch ? [...patch] : undefined;
  const stops = new Map(inherited.map((tab) => [tab.posPt, tab]));
  for (const tab of patch ?? []) stops.set(tab.posPt, tab);
  return [...stops.values()].sort((a, b) => a.posPt - b.posPt);
}

/** The paragraph's tab stops: its own `w:tabs` over those of its style (#2761). */
export function parseTabStops(
  pPrXml: string,
  inherited?: readonly DocxTabStop[],
): DocxTabStop[] | undefined {
  const tabs = mergeTabStops(inherited, parseTabPatch(pPrXml))
    ?.filter((tab) => !tab.clear)
    .sort((a, b) => a.posPt - b.posPt);
  return tabs?.length ? tabs : undefined;
}
