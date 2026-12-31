import { matchBalancedTags } from "../../office-xml-balance.js";
import { transformDocxTrackedChanges } from "../docx-review-structure.js";
import { getXmlAttr, isOnValue } from "../docx-xml.js";

/** Says from a `w:pPr` whether the style it names hides the paragraph mark (#3373). */
export type HiddenMarkStyle = (pPr: string) => boolean;

const HIDDEN = '<w:del w:id="hidden-mark"/>';

function replaceSpans(
  xml: string,
  reps: ReadonlyArray<{ start: number; end: number; value: string }>,
): string {
  if (reps.length === 0) return xml;
  let out = "";
  let cursor = 0;
  for (const rep of reps) {
    out += xml.slice(cursor, rep.start) + rep.value;
    cursor = rep.end;
  }
  return out + xml.slice(cursor);
}

/** Puts the marker into the mark's run properties, making them if there are none. */
function markHidden(pPr: string): string {
  const rPr = matchBalancedTags(pPr, ["w:rPr"])[0];
  if (!rPr) return pPr.replace(/<\/w:pPr>$/, `<w:rPr>${HIDDEN}</w:rPr></w:pPr>`);
  if (rPr.selfClosing) {
    return `${pPr.slice(0, rPr.start)}<w:rPr>${HIDDEN}</w:rPr>${pPr.slice(rPr.end)}`;
  }
  return `${pPr.slice(0, rPr.openEnd)}${HIDDEN}${pPr.slice(rPr.openEnd)}`;
}

/**
 * A hidden paragraph mark ends no line, just like a deleted one (#2659). A mark that
 * says nothing about hiding takes what its style says.
 */
function hiddenMarksAsDeleted(xml: string, byStyle: HiddenMarkStyle | undefined): string {
  const reps: Array<{ start: number; end: number; value: string }> = [];
  for (const pPr of matchBalancedTags(xml, ["w:pPr"])) {
    if (pPr.selfClosing) continue;
    const vanishMatches = matchBalancedTags(pPr.body, ["w:vanish"]);
    if (vanishMatches.length === 0) {
      if (byStyle?.(pPr.full)) {
        reps.push({ start: pPr.start, end: pPr.end, value: markHidden(pPr.full) });
      }
      continue;
    }
    const vReps = vanishMatches
      .filter((v) => isOnValue(getXmlAttr(v.attrs, "w:val")))
      .map((v) => ({ start: v.start, end: v.end, value: HIDDEN }));
    if (vReps.length > 0) {
      reps.push({
        start: pPr.start,
        end: pPr.end,
        value: `${pPr.full.slice(0, pPr.openEnd - pPr.start)}${replaceSpans(pPr.body, vReps)}</w:pPr>`,
      });
    }
  }
  return replaceSpans(xml, reps);
}

/**
 * The document as it reads with deletions applied (#2828): deleted or hidden
 * paragraph marks and deleted rows leave no empty line. Insertions stay marked.
 */
export function dropDeletedContent(documentXml: string, byStyle?: HiddenMarkStyle): string {
  const marked =
    byStyle || documentXml.includes("<w:vanish")
      ? hiddenMarksAsDeleted(documentXml, byStyle)
      : documentXml;
  if (matchBalancedTags(marked, ["w:del", "w:moveFrom"]).length === 0) return documentXml;
  return transformDocxTrackedChanges(marked, (span) =>
    span.tag === "del" || span.tag === "moveFrom" ? "accept" : null,
  );
}
