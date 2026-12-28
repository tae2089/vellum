import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import { parseBodyPr } from "../pptx-text-styles.js";
import type { PptxThemeColors } from "../pptx-theme.js";
import type { PptxBoxInsets } from "../pptx-types.js";
import type { BodyTextOptions } from "../pptx-word-art.js";
import { mergeLevelMaps, type PptxLevelStyleMap, parseLstStyle } from "./level-style.js";

export interface PptxPlaceholderStyle {
  levels: PptxLevelStyleMap;
  anchor?: "t" | "ctr" | "b";
  bodyText?: BodyTextOptions;
  insets?: PptxBoxInsets;
  writtenInsets?: Partial<PptxBoxInsets>;
  vert?: string;
}

type Rels = ReadonlyMap<string, string> | undefined;

function readPlaceholders(xml: string, theme: PptxThemeColors, rels: Rels) {
  return matchTagBlocks(xml, "p:sp").flatMap((sp) => {
    const ph = matchTagBlocks(sp.body, "p:ph")[0];
    if (!ph) return [];
    const txBody = matchTagBlocks(sp.body, "p:txBody")[0]?.body ?? "";
    const lstStyle = matchTagBlocks(txBody, "a:lstStyle")[0]?.body ?? "";
    const style: PptxPlaceholderStyle = {
      levels: parseLstStyle(lstStyle, theme, rels),
      ...parseBodyPr(txBody),
    };
    const type = getXmlAttr(ph.header, "type");
    return [{ type, idx: getXmlAttr(ph.header, "idx"), style }];
  });
}

/** The master placeholder type that a layout placeholder of `type` takes its styles from. */
function masterType(type: string | null): string {
  if (type === "title" || type === "ctrTitle") return "title";
  if (type === "dt" || type === "ftr" || type === "sldNum") return type;
  return "body";
}

/** A body's own insets replace the inherited ones only on the sides it writes (#3456). */
export function inheritInsets(
  own: { insets?: PptxBoxInsets; writtenInsets?: Partial<PptxBoxInsets> },
  inherited: PptxBoxInsets | undefined,
): { insets?: PptxBoxInsets } {
  if (!own.insets) return inherited ? { insets: inherited } : {};
  return { insets: inherited ? { ...inherited, ...own.writtenInsets } : own.insets };
}

function inheritPlaceholder(
  master: PptxPlaceholderStyle | undefined,
  own: PptxPlaceholderStyle,
): PptxPlaceholderStyle {
  if (!master) return own;
  return {
    ...master,
    ...own,
    levels: mergeLevelMaps(master.levels, own.levels),
    bodyText: own.bodyText ?? master.bodyText,
    ...inheritInsets(own, master.insets),
  };
}

/**
 * Layout placeholders on top of their master placeholders (#2781). Master ones also answer by
 * type for slide placeholders that the layout does not have.
 */
export function buildPlaceholderStyles(
  masterXml: string,
  layoutXml: string,
  theme: PptxThemeColors,
  masterRels: Rels,
  layoutRels: Rels,
) {
  const masterByType = new Map<string, PptxPlaceholderStyle>();
  for (const { type, style } of readPlaceholders(masterXml, theme, masterRels)) {
    masterByType.set(masterType(type), style);
  }
  const layoutByIdx = new Map<string, PptxPlaceholderStyle>();
  const layoutByType = new Map<string, PptxPlaceholderStyle>();
  for (const { type, idx, style } of readPlaceholders(layoutXml, theme, layoutRels)) {
    const merged = inheritPlaceholder(masterByType.get(masterType(type)), style);
    if (idx) layoutByIdx.set(idx, merged);
    if (type) layoutByType.set(type, merged);
  }
  for (const [type, style] of masterByType) {
    if (!layoutByType.has(type)) layoutByType.set(type, style);
  }
  return { layoutByIdx, layoutByType };
}
