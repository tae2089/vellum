import type { DocxLayoutPage, LayoutLine } from "../../docx-layout-types.js";
import type { DocxFootnote, DocxRun } from "../../docx-types.js";
import { type FieldStyle, resolveBodyFields } from "../body-fields.js";

type Push = (
  page: DocxLayoutPage,
  line: LayoutLine,
  textCursor: { value: number },
  linkCounter: { value: number },
) => string;

/** The page number of the `after`-th page continued from `page`. */
export function continuedNumber(page: DocxLayoutPage | undefined, after: number): number {
  return (page?.displayPageNumber ?? (page?.pageIndex ?? 0) + 1) + after;
}

/** Keeps the page fields of a note on the style of their runs, which wrapping carries along. */
export function noteFields(note: DocxFootnote): DocxFootnote {
  const runs = note.runs as Array<DocxRun & { pageField?: string }> | undefined;
  if (!runs?.some((run) => run.pageField)) return note;
  // In place: the cells of a note table hold these same runs.
  for (const run of runs) {
    if (!run.pageField) continue;
    const style: FieldStyle = { ...run.style, pageField: run.pageField };
    run.style = style;
  }
  return note;
}

/** Writes the page numbers into a line as it is put on its page, before it is indexed. */
export function numberedPush(push: Push, pages: DocxLayoutPage[], format?: string): Push {
  return (page, line, textCursor, linkCounter) => {
    const context = {
      pageNumber: page.displayPageNumber ?? page.pageIndex + 1,
      totalPages: Math.max(pages.length, page.pageIndex + 1),
      format,
    };
    Object.assign(line, resolveBodyFields(line, context));
    return push(page, line, textCursor, linkCounter);
  };
}
