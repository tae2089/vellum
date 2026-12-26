import { VellumError } from "../errors.js";
import { concatBytes } from "../pdf-crypto.js";
import { hasTrailerEncryptEntry, parseIndirectObjects } from "../pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";
import { scanPdfReferences } from "../pdf-reference-scan.js";
import type { OutlineItem } from "../types.js";

const ASCII_ENCODER = new TextEncoder();

function decodeLatin1(bytes: Uint8Array): string {
  return decodeRawLatin1(bytes);
}

function encodeUtf16BeHex(text: string): string {
  let hex = "FEFF";
  for (let i = 0; i < text.length; i++) {
    hex += text.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return hex;
}

function collectPageObjNumbers(
  byNum: Map<number, string>,
  nodeNum: number,
  visited = new Set<number>(),
): number[] {
  if (visited.has(nodeNum)) return [];
  visited.add(nodeNum);
  const body = byNum.get(nodeNum) ?? "";
  if (/\/Type\s*\/Page\b(?!s)/.test(body)) return [nodeNum];
  const kidsMatch = /\/Kids\s*\[([\s\S]*?)\]/.exec(body);
  if (!kidsMatch?.[1]) return [];
  const pages: number[] = [];
  for (const { objectNumber, generationNumber } of scanPdfReferences(kidsMatch[1])) {
    if (generationNumber !== 0) continue;
    pages.push(...collectPageObjNumbers(byNum, objectNumber, visited));
  }
  return pages;
}

interface BuiltOutline {
  objects: Array<{ num: number; body: string }>;
  firstNum: number;
  lastNum: number;
  totalCount: number;
}

function buildOutlineNodes(
  items: OutlineItem[],
  parentNum: number,
  pageObjNums: number[],
  nextNum: () => number,
): BuiltOutline | null {
  if (items.length === 0) return null;
  const nodeNums = items.map(() => nextNum());
  const objects: Array<{ num: number; body: string }> = [];
  let totalCount = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const num = nodeNums[i];
    const prev = i > 0 ? nodeNums[i - 1] : null;
    const next = i < nodeNums.length - 1 ? nodeNums[i + 1] : null;
    const childTree = buildOutlineNodes(item.children, num, pageObjNums, nextNum);
    totalCount += 1 + (childTree?.totalCount ?? 0);

    const parts = [`/Title <${encodeUtf16BeHex(item.title)}>`, `/Parent ${parentNum} 0 R`];
    if (prev !== null) parts.push(`/Prev ${prev} 0 R`);
    if (next !== null) parts.push(`/Next ${next} 0 R`);
    if (childTree) {
      parts.push(
        `/First ${childTree.firstNum} 0 R`,
        `/Last ${childTree.lastNum} 0 R`,
        `/Count ${childTree.totalCount}`,
      );
      objects.push(...childTree.objects);
    }
    const targetPageObj = item.pageIndex !== null ? pageObjNums[item.pageIndex] : undefined;
    if (targetPageObj !== undefined) {
      parts.push(`/Dest [${targetPageObj} 0 R /Fit]`);
    }
    objects.push({ num, body: `<< ${parts.join(" ")} >>` });
  }

  return {
    objects,
    firstNum: nodeNums[0],
    lastNum: nodeNums[nodeNums.length - 1],
    totalCount,
  };
}

/**
 * Injects an `/Outlines` bookmark tree into an unencrypted PDF by rewriting the
 * catalog dictionary in place and appending outline objects with a fresh xref table.
 */
export function injectOutlinesIntoPdf(pdfBytes: Uint8Array, outline: OutlineItem[]): Uint8Array {
  if (outline.length === 0) return pdfBytes;
  const fullText = decodeLatin1(pdfBytes);
  if (hasTrailerEncryptEntry(fullText)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot inject outlines into an encrypted PDF directly; decrypt the document first.",
    );
  }
  const objects = parseIndirectObjects(pdfBytes);
  if (objects.length === 0) return pdfBytes;
  const rootMatch = /\/Root\s+(\d+)\s+0\s+R/.exec(fullText);
  if (!rootMatch?.[1]) return pdfBytes;
  const rootObjNum = Number.parseInt(rootMatch[1], 10);
  const infoMatch = /\/Info\s+(\d+\s+\d+\s+R)/.exec(fullText);

  const byNum = new Map<number, string>();
  let maxObjNum = 0;
  for (const obj of objects) {
    byNum.set(obj.objectNumber, decodeLatin1(obj.bodyBytes));
    if (obj.objectNumber > maxObjNum) maxObjNum = obj.objectNumber;
  }
  const catalogBody = byNum.get(rootObjNum);
  const pagesMatch = catalogBody ? /\/Pages\s+(\d+)\s+0\s+R/.exec(catalogBody) : null;
  if (!catalogBody || !pagesMatch?.[1]) return pdfBytes;

  const pageObjNums = collectPageObjNumbers(byNum, Number.parseInt(pagesMatch[1], 10));
  let counter = maxObjNum;
  const nextNum = () => ++counter;
  const outlinesRootNum = nextNum();
  const built = buildOutlineNodes(outline, outlinesRootNum, pageObjNums, nextNum);
  if (!built) return pdfBytes;

  const updatedCatalog = catalogBody
    .replace(/\s*\/Outlines\s+\d+\s+\d+\s+R/, "")
    .replace(/>>\s*$/, ` /Outlines ${outlinesRootNum} 0 R >>`);
  const outlinesDict = `<< /Type /Outlines /First ${built.firstNum} 0 R /Last ${built.lastNum} 0 R /Count ${built.totalCount} >>`;

  const allEntries: Array<{ num: number; gen: number; body: Uint8Array }> = objects.map((o) => ({
    num: o.objectNumber,
    gen: o.generationNumber,
    body: o.objectNumber === rootObjNum ? encodeRawLatin1(`\n${updatedCatalog}\n`) : o.bodyBytes,
  }));
  allEntries.push({
    num: outlinesRootNum,
    gen: 0,
    body: ASCII_ENCODER.encode(`\n${outlinesDict}\n`),
  });
  for (const node of built.objects) {
    allEntries.push({
      num: node.num,
      gen: 0,
      body: ASCII_ENCODER.encode(`\n${node.body}\n`),
    });
  }

  const chunks: Uint8Array[] = [];
  const offsets = new Map<number, number>();
  let cursor = 0;
  const push = (chunk: Uint8Array) => {
    chunks.push(chunk);
    cursor += chunk.length;
  };
  push(ASCII_ENCODER.encode("%PDF-1.4\n"));
  for (const entry of allEntries) {
    offsets.set(entry.num, cursor);
    push(ASCII_ENCODER.encode(`${entry.num} ${entry.gen} obj`));
    push(entry.body);
    push(ASCII_ENCODER.encode("endobj\n"));
  }
  const xrefOffset = cursor;
  const totalSize = counter + 1;
  const xref = [`xref\n0 ${totalSize}\n0000000000 65535 f \n`];
  for (let n = 1; n < totalSize; n++) {
    const off = offsets.get(n);
    xref.push(
      off === undefined ? "0000000000 65535 f \n" : `${String(off).padStart(10, "0")} 00000 n \n`,
    );
  }
  const infoPart = infoMatch?.[1] ? `/Info ${infoMatch[1]} ` : "";
  push(ASCII_ENCODER.encode(xref.join("")));
  push(
    ASCII_ENCODER.encode(
      `trailer\n<< /Size ${totalSize} /Root ${rootObjNum} 0 R ${infoPart}>>\nstartxref\n${xrefOffset}\n%%EOF\n`,
    ),
  );
  return concatBytes(chunks);
}
