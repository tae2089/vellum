import { VellumError } from "../../errors.js";
import { type OoxmlChart, parseOoxmlChartXml } from "../office-charts-omml.js";
import { DOCX_MAX_BLOCKS, DOCX_MAX_TABLES } from "../office-limits.js";
import {
  readZipEntryBytes,
  readZipEntryText,
  type ZipEntryMeta,
  type ZipReadBudget,
} from "../office-zip.js";
import type { DocxBlock, DocxPageSetup, DocxTable } from "./docx-types.js";
import { getXmlAttr, matchTagBlocks } from "./docx-xml.js";

export type ParsedParagraphResult = {
  blocks: DocxBlock[];
  sectPr?: DocxPageSetup & { sectionType?: string };
  sectPrXml?: string;
};

export interface ParsedDocxSection {
  blocks: DocxBlock[];
  pageSetup: DocxPageSetup;
  sectPrXml?: string;
  continuous?: boolean;
  sectionType?: string;
}

function flattenSectionBlocks(sections: ParsedDocxSection[]): DocxBlock[] {
  const blocks: DocxBlock[] = [];
  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    if (!sec) continue;
    if (i > 0) {
      blocks.push({
        kind: "sectionBreak",
        pageSetup: sec.pageSetup,
        ...(sec.continuous ? { continuous: true } : {}),
        ...(sec.sectionType ? { sectionType: sec.sectionType } : {}),
      });
    }
    blocks.push(...sec.blocks);
  }
  return blocks;
}

function toParsedSection(
  blocks: DocxBlock[],
  sectPr: DocxPageSetup & { sectionType?: string },
  sectPrXml?: string,
): ParsedDocxSection {
  const { sectionType, ...pageSetup } = sectPr;
  return {
    blocks,
    pageSetup,
    ...(sectPrXml !== undefined ? { sectPrXml } : {}),
    ...(sectionType === "continuous" ? { continuous: true } : {}),
    ...(sectionType ? { sectionType } : {}),
  };
}

/** Splits DOCX body XML into sections preserving per-section page size, margins, and orientation. */
export function parseBodySections(
  bodyXml: string,
  finalSetup: DocxPageSetup & { sectionType?: string },
  parseParagraph: (pXml: string) => ParsedParagraphResult,
  parseTable: (tblXml: string) => DocxTable,
  finalSectPrXml?: string,
): { blocks: DocxBlock[]; firstPageSetup: DocxPageSetup; sections: ParsedDocxSection[] } {
  const sections: ParsedDocxSection[] = [];
  let currentBlocks: DocxBlock[] = [];
  let totalBlocks = 0;
  const tbls = matchTagBlocks(bodyXml, "w:tbl");
  if (tbls.length > DOCX_MAX_TABLES) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `DOCX tables exceed ${DOCX_MAX_TABLES}.`);
  }
  const parseSegment = (segment: string) => {
    for (const p of matchTagBlocks(segment, "w:p")) {
      const { blocks, sectPr, sectPrXml } = parseParagraph(p.full);
      currentBlocks.push(...blocks);
      totalBlocks += blocks.length;
      if (totalBlocks > DOCX_MAX_BLOCKS) {
        throw new VellumError("DOCUMENT_OPEN_FAILED", `DOCX blocks exceed ${DOCX_MAX_BLOCKS}.`);
      }
      if (sectPr) {
        sections.push(toParsedSection(currentBlocks, sectPr, sectPrXml));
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
    sections.push(toParsedSection(currentBlocks, finalSetup, finalSectPrXml));
  }
  const { sectionType: _ignored, ...lastPageSetup } = finalSetup;
  return {
    blocks: flattenSectionBlocks(sections),
    firstPageSetup: sections[0]?.pageSetup ?? lastPageSetup,
    sections,
  };
}

/** Reads `word/media/*` binaries and `word/charts/*.xml` definitions from the DOCX archive. */
export async function readDocxMediaAndCharts(
  entries: ZipEntryMeta[],
  bytes: Uint8Array,
  budget: ZipReadBudget,
): Promise<{ media: Map<string, Uint8Array>; charts: Map<string, OoxmlChart> }> {
  const media = new Map<string, Uint8Array>();
  const charts = new Map<string, OoxmlChart>();
  for (const entry of entries) {
    const lower = entry.name.toLowerCase();
    if (lower.startsWith("word/media/")) {
      media.set(entry.name, await readZipEntryBytes(bytes, entry, { budget }));
    } else if (/^word\/charts\/.*\.xml$/.test(lower)) {
      charts.set(lower, parseOoxmlChartXml(await readZipEntryText(bytes, entry, { budget })));
    }
  }
  return { media, charts };
}

/** Resolves the DOCX main document part and matching `.rels` path via `_rels/.rels` (#1451). */
export async function resolveDocxMainPartPath(
  bytes: Uint8Array,
  byName: Map<string, ZipEntryMeta>,
  budget: ZipReadBudget,
): Promise<{ docPath: string; relsPath: string }> {
  const relsEntry = byName.get("_rels/.rels");
  const rootRelsXml = relsEntry ? await readZipEntryText(bytes, relsEntry, { budget }) : "";
  let docPath = "word/document.xml";
  if (rootRelsXml) {
    for (const rel of matchTagBlocks(rootRelsXml, "Relationship")) {
      const type = (getXmlAttr(rel.header, "Type") ?? "").toLowerCase();
      const target = getXmlAttr(rel.header, "Target");
      if (type.endsWith("/officedocument") && target) {
        docPath = target.replace(/^\/+/, "");
        break;
      }
    }
  }
  const slash = docPath.lastIndexOf("/");
  const dir = slash >= 0 ? docPath.slice(0, slash) : "";
  const file = slash >= 0 ? docPath.slice(slash + 1) : docPath;
  return { docPath, relsPath: dir ? `${dir}/_rels/${file}.rels` : `_rels/${file}.rels` };
}
