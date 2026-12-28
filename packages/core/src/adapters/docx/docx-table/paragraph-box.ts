import { parseBorderEdge } from "../docx-style-props.js";
import type { DocxBorderEdge, DocxParagraphBorders } from "../docx-types.js";
import { matchTagBlocks } from "../docx-xml.js";

/** Sides a `w:pBdr` mentions; `null` removes the side a style gave (#2770). */
export type ParagraphBorderPatch = Partial<
  Record<keyof DocxParagraphBorders, DocxBorderEdge | null>
>;

const SIDES = [
  ["top", ["w:top"]],
  ["bottom", ["w:bottom"]],
  ["left", ["w:left", "w:start"]],
  ["right", ["w:right", "w:end"]],
  ["between", ["w:between"]],
] as const;

export function parseBorderPatch(pPrXml: string): ParagraphBorderPatch | undefined {
  const bdr = matchTagBlocks(pPrXml, "w:pBdr")[0]?.body;
  if (!bdr) return undefined;
  const patch: ParagraphBorderPatch = {};
  for (const [side, tags] of SIDES) {
    const tag = tags.find((name) => matchTagBlocks(bdr, name).length > 0);
    if (tag) patch[side] = parseBorderEdge(bdr, tag) ?? null;
  }
  return patch;
}

/** The borders left after `patch` is laid over the inherited ones. */
export function resolveBorders(
  inherited: ParagraphBorderPatch | undefined,
  patch?: ParagraphBorderPatch,
): DocxParagraphBorders | undefined {
  const merged = { ...inherited, ...patch };
  const kept = Object.entries(merged).filter(([, edge]) => edge);
  return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}
