import {
  type DocxNumberingMap,
  resolveDocxListIndent,
  resolveDocxListSuffix,
} from "../docx-numbering.js";
import {
  type ParagraphMeta,
  parseParaFlowFlags,
  parseParagraphBoxProps,
} from "../docx-style-props.js";
import type { DocxStyleDef } from "../docx-types.js";
import {
  directHeadingLevel,
  getXmlAttr,
  matchTagBlocks,
  parseAlign,
  parseTabStops,
  readTwipsAttr,
  resolveToggle,
} from "../docx-xml.js";
import { readFirstLineIndent } from "./indent.js";
import { paragraphMarkFontSize } from "./paragraph-mark.js";

interface ParagraphMetaContext {
  styles: ReadonlyMap<string, DocxStyleDef>;
  docDefaults: DocxStyleDef;
  defaultParagraphStyleId?: string;
  numbering: DocxNumberingMap;
}

function resolveParagraphStyle(pPr: string, ctx: ParagraphMetaContext) {
  const pStyleBlock = matchTagBlocks(pPr, "w:pStyle")[0];
  const styleId = pStyleBlock ? getXmlAttr(pStyleBlock.header, "w:val") : null;
  const styleDef = styleId
    ? (ctx.styles.get(styleId) ?? ctx.docDefaults)
    : ((ctx.defaultParagraphStyleId ? ctx.styles.get(ctx.defaultParagraphStyleId) : undefined) ??
      ctx.docDefaults);
  return { styleId: styleId ?? ctx.defaultParagraphStyleId, styleDef };
}

export function buildParagraphMeta(
  pPr: string,
  ctx: ParagraphMetaContext,
): { meta: ParagraphMeta; styleDef: DocxStyleDef } {
  const { styleId, styleDef } = resolveParagraphStyle(pPr, ctx);
  const hMatch = styleId ? /heading(\d+)/i.exec(styleId) : null;
  const headingLevel =
    styleDef.headingLevel ?? (hMatch ? Number.parseInt(hMatch[1] ?? "1", 10) : null);
  const bidi = resolveToggle(pPr, "w:bidi");
  const jc = matchTagBlocks(pPr, "w:jc")[0];
  const tabs = parseTabStops(pPr, styleDef.tabs);
  const boxProps = parseParagraphBoxProps(pPr, styleDef);
  const indHeader = matchTagBlocks(pPr, "w:ind")[0]?.header ?? "";
  const hasExplicitLeft = /w:(?:left|start)\s*=/i.test(indHeader);
  const listIndent = resolveDocxListIndent(pPr, styleDef, ctx.numbering);
  return {
    styleDef,
    meta: {
      ...(styleId ? { styleId } : {}),
      headingLevel: directHeadingLevel(pPr, headingLevel),
      kinsoku: resolveToggle(pPr, "w:kinsoku", true),
      wordWrap: resolveToggle(pPr, "w:wordWrap", true),
      ...(bidi ? { bidi } : {}),
      align:
        parseAlign(jc ? getXmlAttr(jc.header, "w:val") : null, bidi) ??
        styleDef.align ??
        (bidi ? "right" : "left"),
      spaceBefore: readTwipsAttr(pPr, "w:spacing", "w:before", styleDef.spaceBefore ?? 0),
      spaceAfter: readTwipsAttr(pPr, "w:spacing", "w:after", styleDef.spaceAfter ?? 6),
      ...boxProps,
      indentLeft: hasExplicitLeft ? boxProps.indentLeft : (listIndent?.left ?? boxProps.indentLeft),
      ...parseParaFlowFlags(pPr, styleDef),
      firstLineIndent:
        readFirstLineIndent(indHeader) ?? listIndent?.firstLine ?? styleDef.firstLineIndent ?? 0,
      ...(tabs ? { tabs } : {}),
      defaultFontSize: paragraphMarkFontSize(
        pPr,
        styleDef.fontSize ?? ctx.docDefaults.fontSize ?? 11,
      ),
      listSuffix: resolveDocxListSuffix(pPr, styleDef, ctx.numbering),
      listMarkerAlign: listIndent?.markerAlign,
    },
  };
}
