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
import { parseRelativeParaProps } from "../docx-table/relative-style-props.js";
import { parseRunStyle } from "../docx-table/run-style.js";
import { DEFAULT_RUN_STYLE, type DocxStyleDef } from "../docx-types.js";
import {
  directHeadingLevel,
  getXmlAttr,
  matchTagBlocks,
  parseAlign,
  parseTabStops,
  resolveToggle,
} from "../docx-xml.js";
import { resolveParagraphIndent } from "./indent.js";
import { resolveListMarkerStyle } from "./list-marker-style.js";
import { paragraphMarkFontSize, paragraphMarkProperties } from "./paragraph-mark.js";
import { resolveParagraphSpacing } from "./relative-spacing.js";

interface ParagraphMetaContext {
  styles: ReadonlyMap<string, DocxStyleDef>;
  docDefaults: DocxStyleDef;
  defaultParagraphStyleId?: string;
  defaultTabStopPt: number;
  autoParagraphSpacePt: number;
  numbering: DocxNumberingMap;
}

export function resolveParagraphStyle(
  pPr: string,
  ctx: Pick<ParagraphMetaContext, "styles" | "docDefaults" | "defaultParagraphStyleId">,
) {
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
): { meta: ParagraphMeta; styleDef: DocxStyleDef; hideListMarker: boolean } {
  const { styleId, styleDef } = resolveParagraphStyle(pPr, ctx);
  const hMatch = styleId ? /heading(\d+)/i.exec(styleId) : null;
  const headingLevel =
    styleDef.headingLevel ?? (hMatch ? Number.parseInt(hMatch[1] ?? "1", 10) : null);
  const bidi = resolveToggle(pPr, "w:bidi");
  const jc = matchTagBlocks(pPr, "w:jc")[0];
  const tabs = parseTabStops(pPr, styleDef.tabs);
  const boxProps = parseParagraphBoxProps(pPr, styleDef);
  const indHeader = matchTagBlocks(pPr, "w:ind")[0]?.header ?? "";
  const listIndent = resolveDocxListIndent(pPr, styleDef, ctx.numbering);
  const marker = listIndent
    ? resolveListMarkerStyle(pPr, listIndent.markerRunProps, ctx.styles, styleDef)
    : undefined;
  const defaultFontSize = paragraphMarkFontSize(
    pPr,
    styleDef.fontSize ?? ctx.docDefaults.fontSize ?? DEFAULT_RUN_STYLE.fontSize,
  );
  const flow = parseParaFlowFlags(pPr, styleDef);
  const relative = parseRelativeParaProps(pPr);
  return {
    styleDef,
    hideListMarker: marker?.hidden ?? false,
    meta: {
      ...(styleId ? { styleId } : {}),
      headingLevel: directHeadingLevel(pPr, headingLevel),
      kinsoku: resolveToggle(pPr, "w:kinsoku", true),
      ...(bidi ? { bidi } : {}),
      align:
        parseAlign(jc ? getXmlAttr(jc.header, "w:val") : null, bidi) ??
        styleDef.align ??
        (bidi ? "right" : "left"),
      ...boxProps,
      ...resolveParagraphSpacing(
        pPr,
        defaultFontSize,
        boxProps.lineSpacing,
        styleDef,
        relative,
        ctx.autoParagraphSpacePt,
      ),
      ...resolveParagraphIndent(
        indHeader,
        defaultFontSize,
        boxProps,
        listIndent,
        styleDef.firstLineIndent ?? 0,
        relative,
        styleDef,
      ),
      ...flow,
      ...(tabs ? { tabs } : {}),
      defaultTabStopPt: ctx.defaultTabStopPt,
      defaultFontSize,
      defaultFontFamily: parseRunStyle(paragraphMarkProperties(pPr), styleDef).fontFamily,
      listSuffix: resolveDocxListSuffix(pPr, styleDef, ctx.numbering),
      listMarkerAlign: listIndent?.markerAlign,
      listMarkerStyle: marker?.style,
      listMarkerImage: marker?.hidden ? undefined : listIndent?.markerImage,
    },
  };
}
