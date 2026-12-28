import { matchBalancedTags } from "../../office-xml-balance.js";
import { getXmlAttr, parseMeasure } from "../docx-xml.js";

function paragraphMarkProperties(pPr: string): string {
  if (!pPr.includes("<w:rPr")) return "";
  return (
    matchBalancedTags(pPr, ["w:rPr", "w:pPrChange"]).find(({ tag }) => tag === "w:rPr")?.body ?? ""
  );
}

export function paragraphMarkFontSize(pPr: string, fallback: number): number {
  const mark = paragraphMarkProperties(pPr);
  const size = matchBalancedTags(mark, ["w:sz", "w:rPrChange"]).find(({ tag }) => tag === "w:sz");
  const points = parseMeasure(getXmlAttr(size?.full ?? "", "w:val"), 2) / 2;
  return Number.isFinite(points) && points > 0 ? points : fallback;
}
