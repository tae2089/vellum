import { transformDocxTrackedChanges } from "../docx-review-structure.js";

/**
 * The document as it reads with deletions applied (#2828): deleted paragraph
 * marks and rows leave no empty line. Insertions stay marked as they are.
 */
export function dropDeletedContent(documentXml: string): string {
  if (!/<w:(?:del|moveFrom)[\s/>]/.test(documentXml)) return documentXml;
  return transformDocxTrackedChanges(documentXml, (span) =>
    span.tag === "del" || span.tag === "moveFrom" ? "accept" : null,
  );
}
