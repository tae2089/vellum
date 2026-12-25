import { VellumError } from "../../errors.js";
import { DOCX_MAX_BLOCKS, DOCX_MAX_TABLES } from "../office-limits.js";
import type { DocxBlock, DocxPageSetup, DocxTable } from "./docx-types.js";
import { matchTagBlocks } from "./docx-xml.js";

export type ParsedParagraphResult = {
  blocks: DocxBlock[];
  sectPr?: DocxPageSetup & { sectionType?: string };
};

/** Splits DOCX body XML into sections preserving per-section page size, margins, and orientation. */
export function parseBodySections(
  bodyXml: string,
  finalSetup: DocxPageSetup,
  parseParagraph: (pXml: string) => ParsedParagraphResult,
  parseTable: (tblXml: string) => DocxTable,
): { blocks: DocxBlock[]; firstPageSetup: DocxPageSetup } {
  const sections: Array<{ blocks: DocxBlock[]; pageSetup: DocxPageSetup; continuous?: boolean }> =
    [];
  let currentBlocks: DocxBlock[] = [];
  let totalBlocks = 0;
  const tbls = matchTagBlocks(bodyXml, "w:tbl");
  if (tbls.length > DOCX_MAX_TABLES) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `DOCX tables exceed ${DOCX_MAX_TABLES}.`);
  }
  const parseSegment = (segment: string) => {
    for (const p of matchTagBlocks(segment, "w:p")) {
      const { blocks, sectPr } = parseParagraph(p.full);
      currentBlocks.push(...blocks);
      totalBlocks += blocks.length;
      if (totalBlocks > DOCX_MAX_BLOCKS) {
        throw new VellumError("DOCUMENT_OPEN_FAILED", `DOCX blocks exceed ${DOCX_MAX_BLOCKS}.`);
      }
      if (sectPr) {
        const { sectionType, ...pageSetup } = sectPr;
        sections.push({
          blocks: currentBlocks,
          pageSetup,
          ...(sectionType === "continuous" ? { continuous: true } : {}),
        });
        currentBlocks = [];
      }
    }
  };
  let cursor = 0;
  for (const tbl of tbls) {
    if (tbl.start > cursor) parseSegment(bodyXml.slice(cursor, tbl.start));
    currentBlocks.push(parseTable(tbl.full));
    totalBlocks += 1;
    cursor = tbl.end;
  }
  if (cursor < bodyXml.length) parseSegment(bodyXml.slice(cursor));
  if (currentBlocks.length > 0 || sections.length === 0) {
    sections.push({ blocks: currentBlocks, pageSetup: finalSetup });
  }
  const blocks: DocxBlock[] = [];
  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    if (!sec) continue;
    if (i > 0) {
      blocks.push({
        kind: "sectionBreak",
        pageSetup: sec.pageSetup,
        ...(sec.continuous ? { continuous: true } : {}),
      });
    }
    blocks.push(...sec.blocks);
  }
  return { blocks, firstPageSetup: sections[0]?.pageSetup ?? finalSetup };
}
