import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import { findDirectXmlChildren } from "../pptx-font-utils.js";
import { emuToPt } from "../pptx-helpers.js";
import { type PptxThemeColors, resolveDrawingColor } from "../pptx-theme.js";
import {
  extractPlaceholderRef,
  lookupPlaceholder,
  type PlaceholderBoxMap,
} from "./box-transform.js";
import { parseThemeFormatRef } from "./style-matrix-ref.js";

export interface PptxEdgeEffects {
  glow?: { color: string; radius: number };
  softEdge?: number;
}

type EffectSource = { xml: string; theme: PptxThemeColors };

function effectSource(xml: string, theme: PptxThemeColors): EffectSource | undefined {
  const properties = matchTagBlocks(xml, "p:spPr")[0]?.body ?? "";
  const direct = properties.includes("<a:effect")
    ? findDirectXmlChildren(properties).find(
        ({ tag }) => tag === "a:effectLst" || tag === "a:effectDag",
      )
    : undefined;
  if (direct) return { xml: direct.tag === "a:effectLst" ? direct.body : "", theme };
  const style = matchTagBlocks(xml, "p:style")[0]?.body;
  if (!style || !matchTagBlocks(style, "a:effectRef").length) return;
  return parseThemeFormatRef(style, "a:effectRef", "effect", theme).format ?? { xml: "", theme };
}

function effectRadius(attrs: string): number {
  const raw = getXmlAttr(attrs, "rad");
  return raw && /^\+?\d+$/.test(raw) ? emuToPt(raw) : 0;
}

function readEffects({ xml, theme }: EffectSource): PptxEdgeEffects | undefined {
  const list = matchTagBlocks(xml, "a:effectLst")[0]?.body ?? xml;
  const children = findDirectXmlChildren(list);
  const glow = children.find(({ tag }) => tag === "a:glow");
  const soft = children.find(({ tag }) => tag === "a:softEdge");
  const color = glow ? resolveDrawingColor(glow.body, theme) : undefined;
  const radius = glow ? effectRadius(glow.attrs) : 0;
  const softEdge = soft ? effectRadius(soft.attrs) : 0;
  if (!(softEdge > 0 || (radius > 0 && color))) return;
  return {
    ...(radius > 0 && color ? { glow: { color, radius } } : {}),
    ...(softEdge > 0 ? { softEdge } : {}),
  };
}

/** An explicit effect list/reference supplies the whole list, including an empty one. */
export function resolveEdgeEffects(
  xml: string,
  theme: PptxThemeColors,
  {
    layoutBoxes,
    masterBoxes,
  }: { layoutBoxes?: PlaceholderBoxMap; masterBoxes?: PlaceholderBoxMap },
): { edgeEffects?: PptxEdgeEffects } {
  let source = effectSource(xml, theme);
  const ref = !source && extractPlaceholderRef(xml);
  if (ref) {
    const layout = lookupPlaceholder(ref, layoutBoxes?.paint);
    if (layout) source = effectSource(layout, theme);
    if (!source) {
      const master = lookupPlaceholder(
        { idx: ref.idx, type: ref.type ?? (layout && extractPlaceholderRef(layout)?.type) ?? null },
        masterBoxes?.paint,
      );
      if (master) source = effectSource(master, theme);
    }
  }
  const edgeEffects = source && readEffects(source);
  return edgeEffects ? { edgeEffects } : {};
}
