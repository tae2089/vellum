import { VellumError } from "../../errors.js";
import { type OoxmlChart, parseOoxmlChartXml } from "../office-charts-omml.js";
import { DOCX_MAX_BLOCKS, DOCX_MAX_TABLES } from "../office-limits.js";
import {
  readZipEntryBytes,
  readZipEntryText,
  type ZipEntryMeta,
  type ZipReadBudget,
} from "../office-zip.js";
import { parseFootnotesXml, resolveWordPath } from "./docx-notes.js";
import type { DocxBlock, DocxPageSetup, DocxRelationship, DocxTable } from "./docx-types.js";
import { decodeXmlEntities, getXmlAttr, matchTagBlocks, resolveToggle } from "./docx-xml.js";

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
  warnings?: string[],
): Promise<{ media: Map<string, Uint8Array>; charts: Map<string, OoxmlChart> }> {
  const media = new Map<string, Uint8Array>();
  const charts = new Map<string, OoxmlChart>();
  for (const entry of entries) {
    const lower = entry.name.toLowerCase();
    if (lower.startsWith("word/media/")) {
      media.set(entry.name, await readZipEntryBytes(bytes, entry, { budget }));
    } else if (/^word\/charts\/.*\.xml$/.test(lower)) {
      const parsed = parseOoxmlChartXml(await readZipEntryText(bytes, entry, { budget }));
      for (const w of parsed.warnings ?? []) warnings?.push(`Chart skipped (${entry.name}): ${w}`);
      charts.set(lower, parsed);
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

function escapeXmlChars(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function htmlChunkToPlainLines(raw: string, isHtml: boolean): string[] {
  const text = isHtml
    ? decodeXmlEntities(
        raw
          .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
          .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
          .replace(/<!--[\s\S]*?-->/g, "")
          .replace(/<\/(?:p|div|li|tr|h[1-6])>|<br\s*\/?>/gi, "\n")
          .replace(/<[^>]+>/g, ""),
      )
    : raw;
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}

/** Expands `<w:altChunk>` HTML/text fragments into `<w:p>` elements and warns on unsupported formats (#1704). */
export async function expandDocxAltChunks(
  bodyXml: string,
  bytes: Uint8Array,
  byName: Map<string, ZipEntryMeta>,
  rels: Map<string, DocxRelationship>,
  budget: ZipReadBudget,
  warnings: string[],
): Promise<string> {
  const chunks = matchTagBlocks(bodyXml, "w:altChunk");
  if (chunks.length === 0) return bodyXml;
  let out = "";
  let cursor = 0;
  for (const chunk of chunks) {
    out += bodyXml.slice(cursor, chunk.start);
    cursor = chunk.end;
    const rId = getXmlAttr(chunk.header, "r:id") ?? "";
    const target = rels.get(rId)?.target ?? "";
    const lower = target.replace(/^\/+/, "").toLowerCase();
    const isHtml = /\.(?:html|htm|xhtml)$/.test(lower);
    const isTxt = lower.endsWith(".txt");
    const entry = byName.get(lower) ?? byName.get(resolveWordPath(target).toLowerCase());
    if (!entry || (!isHtml && !isTxt)) {
      warnings.push(`Unsupported DOCX altChunk (${target || rId || "unknown"}) omitted.`);
      continue;
    }
    const raw = await readZipEntryText(bytes, entry, { budget });
    for (const line of htmlChunkToPlainLines(raw, isHtml)) {
      out += `<w:p><w:r><w:t>${escapeXmlChars(line)}</w:t></w:r></w:p>`;
    }
  }
  return out + bodyXml.slice(cursor);
}

export function collectDocxImagePaths(blocks: DocxBlock[]): string[] {
  return blocks.flatMap((blk) => {
    if (blk.kind === "image") return [blk.mediaPath];
    if (blk.kind !== "table") return [];
    return blk.rows.flatMap((row) =>
      row.flatMap((cell) =>
        (cell.media ?? []).filter((m) => m.kind === "image").map((m) => m.mediaPath),
      ),
    );
  });
}

export function resolvePageBackground(docXml: string, settingsXml: string): string | undefined {
  const bgColorRaw = getXmlAttr(matchTagBlocks(docXml, "w:background")[0]?.header ?? "", "w:color");
  const showBg = settingsXml
    ? resolveToggle(settingsXml, "w:displayBackgroundShape", false)
    : false;
  return showBg && bgColorRaw && /^[0-9a-fA-F]{6}$/.test(bgColorRaw) ? `#${bgColorRaw}` : undefined;
}

export function buildOptionalDocxParts(
  footnotesXml: string,
  endnotesXml: string,
  warnings: string[],
) {
  return {
    ...(footnotesXml ? { footnotes: parseFootnotesXml(footnotesXml, "w:footnote") } : {}),
    ...(endnotesXml ? { endnotes: parseFootnotesXml(endnotesXml, "w:endnote") } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}
