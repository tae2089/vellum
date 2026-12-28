import type { ReadHeaderBlocks } from "../../docx-header-footer.js";
import { stripAlternateContentFallbacks } from "../../docx-run-parser.js";
import { type ParsedParagraphResult, parseBodySections } from "../../docx-sections.js";
import type { DocxPageSetup, DocxRelationship, DocxTable } from "../../docx-types.js";
import { matchTagBlocks } from "../../docx-xml.js";

interface PartParser {
  paragraph: (xml: string) => ParsedParagraphResult;
  table: (xml: string, countNested: () => void) => DocxTable;
}

/** Reads header and footer parts as body blocks, to measure how much of the page they take. */
export function headerBlockReader(
  setup: DocxPageSetup,
  prepare: (xml: string) => string,
  parserFor: (rels: Map<string, DocxRelationship>) => PartParser,
): ReadHeaderBlocks {
  return (xml, rels = new Map()) => {
    const content = prepare(stripAlternateContentFallbacks(xml));
    const part = matchTagBlocks(content, "w:hdr")[0] ?? matchTagBlocks(content, "w:ftr")[0];
    const { paragraph, table } = parserFor(rels);
    return parseBodySections(part?.body ?? "", setup, paragraph, table, undefined, () => {}).blocks;
  };
}
