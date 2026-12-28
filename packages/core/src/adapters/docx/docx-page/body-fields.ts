import { classifyFieldInstr } from "../docx-field-instruction.js";
import { expandHeaderFooterTemplate } from "../docx-header-footer.js";
import type { LayoutLine } from "../docx-layout-types.js";
import { estimateTextWidth } from "../docx-metrics.js";
import type { DocxParsedDocument, DocxRunStyle } from "../docx-types.js";

/** A run that shows a page number keeps its field token on its own style object. */
export type FieldStyle = DocxRunStyle & { pageField?: string };

/** The token of a `PAGE` or `NUMPAGES` instruction; other fields keep their saved result. */
export function pageFieldToken(instr: string): string | undefined {
  const token = classifyFieldInstr(instr);
  return token && /^\uE000(?:PAGE|NUMPAGES)\b/.test(token) ? token : undefined;
}

export interface FieldContext {
  pageNumber: number;
  totalPages: number;
  format?: string;
}

/** Writes the numbers into the line before it is indexed, moving what follows (#2743). */
export function resolveBodyFields(line: LayoutLine, context: FieldContext): LayoutLine {
  if (!line.runs.some((run) => (run.style as FieldStyle).pageField)) return line;
  let shift = 0;
  const runs = line.runs.map((run) => {
    const token = (run.style as FieldStyle).pageField;
    const x = run.x + shift;
    if (!token) return { ...run, x };
    const { pageNumber, totalPages, format } = context;
    const text = expandHeaderFooterTemplate(token, pageNumber, totalPages, format);
    const width = estimateTextWidth(text, run.style);
    shift += width - run.width;
    return { ...run, x, text, width };
  });
  return { ...line, runs, width: line.width + shift };
}

export function usesPageCount(doc: DocxParsedDocument): boolean {
  return doc.blocks.some((block) => {
    if (block.kind === "table") return JSON.stringify(block).includes("\uE000NUMPAGES");
    if (block.kind !== "paragraph") return false;
    return block.runs.some((run) => (run.style as FieldStyle).pageField?.includes("NUMPAGES"));
  });
}
