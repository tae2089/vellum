import { matchBalancedTags } from "../../office-xml-balance.js";
import { stripBalancedXmlTags } from "../docx-run-parser.js";
import { mergeRunCharStyle } from "../docx-style-props.js";
import type { DocxStyleDef } from "../docx-types.js";
import { parseRunStyle, resolveToggle } from "../docx-xml.js";
import { paragraphMarkProperties } from "./paragraph-mark.js";

export function resolveListMarkerStyle(
  pPr: string,
  levelRPr: string | undefined,
  styles: ReadonlyMap<string, DocxStyleDef>,
  styleDef: DocxStyleDef,
) {
  // The property readers take the first value: the list level overrides the paragraph mark.
  const source = (levelRPr ?? "") + paragraphMarkProperties(pPr);
  const props = stripBalancedXmlTags(source, matchBalancedTags(source, ["w:rPrChange"]));
  if (!props) return undefined;
  const inherited = mergeRunCharStyle(props, styles, styleDef);
  return {
    style: parseRunStyle(props, inherited),
    hidden: resolveToggle(props, "w:vanish", Boolean(inherited?.vanish)),
  };
}
