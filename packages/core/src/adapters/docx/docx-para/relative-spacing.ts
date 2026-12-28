import { computeDocxLineHeight } from "../docx-style-props.js";
import type { DocxRelativeParaProps } from "../docx-table/relative-style-props.js";
import type { DocxLineSpacing, DocxStyleDef } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks, parseMeasure, resolveToggle } from "../docx-xml.js";
import { relativePoints } from "./indent.js";

/** The legacy spacing; documents using it also add the spaces between two paragraphs. */
export const LEGACY_AUTO_SPACE_PT = 5;

/** Word print-layout automatic paragraph spacing is 14pt, or 5pt in legacy compatibility mode. */
export function paragraphAutoSpace(settings: string): number {
  const compat = matchTagBlocks(settings, "w:compat")[0]?.body ?? "";
  return resolveToggle(compat, "w:doNotUseHTMLParagraphAutoSpacing") ? LEGACY_AUTO_SPACE_PT : 14;
}

export function resolveParagraphSpacing(
  pPr: string,
  fontSize: number,
  lineSpacing: DocxLineSpacing | undefined,
  inherited: DocxStyleDef,
  direct: DocxRelativeParaProps,
  autoSpace: number,
) {
  const header = matchTagBlocks(pPr, "w:spacing")[0]?.header ?? "";
  const lineHeight = computeDocxLineHeight(fontSize, lineSpacing);
  const space = (edge: "before" | "after", fallback?: number) => {
    const twips = parseMeasure(getXmlAttr(header, `w:${edge}`));
    const lineUnits = direct[`${edge}Lines`];
    const useInheritedAuto = lineUnits === undefined && !Number.isFinite(twips);
    const auto =
      direct[`${edge}Autospacing`] ?? (useInheritedAuto && inherited[`${edge}Autospacing`]);
    if (auto) return autoSpace;
    const lines = relativePoints(lineUnits, lineHeight);
    if (lines !== undefined) return lines;
    if (Number.isFinite(twips)) return twips / 20;
    return (
      (lineUnits === undefined
        ? relativePoints(inherited[`${edge}Lines`], lineHeight)
        : undefined) ?? fallback
    );
  };
  const after = space("after", inherited.spaceAfter);
  return {
    spaceBefore: space("before", inherited.spaceBefore) ?? 0,
    spaceAfter: after ?? 0,
    defaultSpaceAfter: after === undefined ? true : undefined,
  };
}
