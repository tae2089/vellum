import { transformDocxTrackedChanges } from "../docx-review-structure.js";
import { getXmlAttr, isOnValue } from "../docx-xml.js";

const MARK_PROPS = /<w:pPr(?=[\s>])[^>]*>(?:(?!<\/w:pPr>)[\s\S])*<\/w:pPr>/g;

/** A hidden paragraph mark ends no line, just like a deleted one (#2659). */
function hiddenMarksAsDeleted(xml: string): string {
  return xml.replace(MARK_PROPS, (pPr) =>
    pPr.replace(/<w:vanish(?=[\s/>])[^>]*\/>/g, (vanish) =>
      isOnValue(getXmlAttr(vanish, "w:val")) ? '<w:del w:id="hidden-mark"/>' : vanish,
    ),
  );
}

/**
 * The document as it reads with deletions applied (#2828): deleted or hidden
 * paragraph marks and deleted rows leave no empty line. Insertions stay marked.
 */
export function dropDeletedContent(documentXml: string): string {
  const marked = /<w:vanish[\s/>]/.test(documentXml)
    ? hiddenMarksAsDeleted(documentXml)
    : documentXml;
  if (!/<w:(?:del|moveFrom)[\s/>]/.test(marked)) return documentXml;
  return transformDocxTrackedChanges(marked, (span) =>
    span.tag === "del" || span.tag === "moveFrom" ? "accept" : null,
  );
}
