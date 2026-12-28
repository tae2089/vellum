import { parseBorderEdge } from "../docx-style-props.js";
import type { DocxBorderEdge, DocxParagraphBorders } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks } from "../docx-xml.js";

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

/** Page and run borders share `parseBorderEdge`; only paragraphs read the gap (#2855). */
function paragraphEdge(bdr: string, tag: string): DocxBorderEdge | null {
  const edge = parseBorderEdge(bdr, tag);
  if (!edge) return null;
  const raw = getXmlAttr(matchTagBlocks(bdr, tag)[0]?.header ?? "", "w:space");
  const spacePt = Number(raw ?? Number.NaN);
  return spacePt >= 0 ? { ...edge, spacePt } : edge;
}

export function parseBorderPatch(pPrXml: string): ParagraphBorderPatch | undefined {
  const bdr = matchTagBlocks(pPrXml, "w:pBdr")[0]?.body;
  if (!bdr) return undefined;
  const patch: ParagraphBorderPatch = {};
  for (const [side, tags] of SIDES) {
    const tag = tags.find((name) => matchTagBlocks(bdr, name).length > 0);
    if (tag) patch[side] = paragraphEdge(bdr, tag);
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
