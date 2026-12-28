import { transformDocxTrackedChanges } from "../docx-review-structure.js";
import { getXmlAttr, isOnValue } from "../docx-xml.js";

const MARK_PROPS = /<w:pPr(?=[\s>])[^>]*>(?:(?!<\/w:pPr>)[\s\S])*<\/w:pPr>/g;

/** Says from a `w:pPr` whether the style it names hides the paragraph mark (#3373). */
export type HiddenMarkStyle = (pPr: string) => boolean;

const HIDDEN = '<w:del w:id="hidden-mark"/>';

/** Puts the marker into the mark's run properties, making them if there are none. */
function markHidden(pPr: string): string {
  if (/<w:rPr\s*\/>/.test(pPr)) return pPr.replace(/<w:rPr\s*\/>/, `<w:rPr>${HIDDEN}</w:rPr>`);
  if (/<w:rPr[\s>]/.test(pPr)) return pPr.replace(/<w:rPr(?=[\s>])[^>]*>/, `$&${HIDDEN}`);
  return pPr.replace(/<\/w:pPr>$/, `<w:rPr>${HIDDEN}</w:rPr></w:pPr>`);
}

/**
 * A hidden paragraph mark ends no line, just like a deleted one (#2659). A mark that
 * says nothing about hiding takes what its style says.
 */
function hiddenMarksAsDeleted(xml: string, byStyle: HiddenMarkStyle | undefined): string {
  return xml.replace(MARK_PROPS, (pPr) => {
    if (!/<w:vanish(?=[\s/>])/.test(pPr)) return byStyle?.(pPr) ? markHidden(pPr) : pPr;
    return pPr.replace(/<w:vanish(?=[\s/>])[^>]*\/>/g, (vanish) =>
      isOnValue(getXmlAttr(vanish, "w:val")) ? HIDDEN : vanish,
    );
  });
}

/**
 * The document as it reads with deletions applied (#2828): deleted or hidden
 * paragraph marks and deleted rows leave no empty line. Insertions stay marked.
 */
export function dropDeletedContent(documentXml: string, byStyle?: HiddenMarkStyle): string {
  const marked =
    byStyle || /<w:vanish[\s/>]/.test(documentXml)
      ? hiddenMarksAsDeleted(documentXml, byStyle)
      : documentXml;
  if (!/<w:(?:del|moveFrom)[\s/>]/.test(marked)) return documentXml;
  return transformDocxTrackedChanges(marked, (span) =>
    span.tag === "del" || span.tag === "moveFrom" ? "accept" : null,
  );
}
