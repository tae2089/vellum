import { matchBalancedTags } from "../../office-xml-balance.js";
import { getXmlAttr, parseMeasure, resolveToggle } from "../docx-xml.js";

export function paragraphMarkProperties(pPr: string): string {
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

export function isSuppressedParagraphMark(pPr: string): boolean {
  const mark = paragraphMarkProperties(pPr);
  const changes = matchBalancedTags(mark, ["w:del", "w:moveFrom", "w:vanish", "w:rPrChange"]);
  return changes.some(
    ({ tag, full }) =>
      tag === "w:del" ||
      tag === "w:moveFrom" ||
      (tag === "w:vanish" && resolveToggle(full, "w:vanish")),
  );
}
