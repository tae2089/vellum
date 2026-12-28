import type { DocxParagraph, DocxRun } from "./docx-types.js";
import { readTwipsAttr } from "./docx-xml.js";

export function readDefaultTabStop(settings: string): number {
  const pt = readTwipsAttr(settings, "w:defaultTabStop", "w:val", 36);
  return pt > 0 ? pt : 36;
}

export function positionTabs(para: DocxParagraph, width: number) {
  const bars = para.tabs?.filter((t) => t.bar).map((t) => t.posPt) ?? [];
  const tabs = para.tabs?.filter((t) => !t.bar) ?? [];
  if (!para.runs.some((r) => r.positionTab)) return { bars, tabs, runs: para.runs };
  const runs = para.runs.map((run): DocxRun => {
    const tab = run.positionTab;
    if (!tab) return run;
    const left = tab.indent ? para.indentLeft : 0;
    const right = width - (tab.indent ? (para.indentRight ?? 0) : 0);
    const posPt =
      tab.align === "center" ? (left + right) / 2 : tab.align === "right" ? right : left;
    return { ...run, resolvedTab: { posPt, align: tab.align, leader: tab.leader } };
  });
  return { bars, tabs, runs };
}
