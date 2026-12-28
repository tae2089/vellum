import { matchBalancedTags } from "../../office-xml-balance.js";
import { stripBalancedXmlTags } from "../docx-run-parser.js";

const PREVIOUS_PROPERTIES = [
  "w:rPrChange",
  "w:pPrChange",
  "w:tblPrChange",
  "w:tblPrExChange",
  "w:trPrChange",
  "w:tcPrChange",
  "w:tblGridChange",
  "w:sectPrChange",
];

/** Remove previous property snapshots only from the final-view XML passed to its readers. */
export function stripPreviousFormatting(xml: string): string {
  if (!/<w:(?:\w*Pr|tblGrid)Change\b/.test(xml)) return xml;
  return stripBalancedXmlTags(xml, matchBalancedTags(xml, PREVIOUS_PROPERTIES));
}
