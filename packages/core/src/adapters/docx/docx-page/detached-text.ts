import { pushLineArtifacts } from "../docx-layout-extras.js";
import type { DocxLayoutPage, LayoutLine } from "../docx-layout-types.js";
import type { DocxParsedDocument } from "../docx-types.js";
import { headerFooterLines, textChunks } from "./header-footer-lines.js";
import { addShapeText } from "./turned-textbox.js";

/** Text boxes and headers follow the body, so that body offsets stay as they were (#2590). */
export function addDetachedText(
  pages: DocxLayoutPage[],
  doc: DocxParsedDocument,
  linkCounter: { value: number },
): void {
  for (const page of pages) {
    page.headerFooter = headerFooterLines(page, doc, pages.length);
    const textCursor = { value: page.fullText.length };
    const add = (line: LayoutLine) => {
      page.fullText += pushLineArtifacts(page, line, textCursor, linkCounter);
    };
    addShapeText(page, add);
    for (const line of (page.headerFooter ?? []).flatMap(textChunks)) add(line);
  }
}
