import { VellumError } from "../errors.js";
import { xrefReference } from "../pdf-classic-xref.js";
import { bytesToHex } from "../pdf-crypto.js";
import { hasTrailerEncryptBytes } from "../pdf-object-parser.js";
import { resolveOrderedPages } from "../searchable-pdf-writer.js";
import type { OutlineItem } from "../types.js";
import { readPageOperationSource, rebuildWithUpdates } from "./pdf-merge-meta.js";
import { httpBookmarkUri } from "./pdfium-outline.js";

const ASCII_ENCODER = new TextEncoder();

function encodeUtf16BeHex(text: string): string {
  let hex = "FEFF";
  for (let i = 0; i < text.length; i++) {
    hex += text.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return hex;
}

interface BuiltOutline {
  objects: Array<{ num: number; body: string }>;
  firstNum: number;
  lastNum: number;
  totalCount: number;
}

function outlineDestination(item: OutlineItem, pageRefs: string[]): string | undefined {
  if (item.pageIndex !== null) {
    const target = pageRefs[item.pageIndex];
    return target === undefined ? undefined : `/Dest [${target} /Fit]`;
  }
  const uri = httpBookmarkUri(item.uri);
  // A byte string keeps delimiters such as parentheses out of PDF syntax.
  return uri ? `/A << /S /URI /URI <${bytesToHex(ASCII_ENCODER.encode(uri))}> >>` : undefined;
}

function buildOutlineNodes(
  items: OutlineItem[],
  parentNum: number,
  pageRefs: string[],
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
    const childTree = buildOutlineNodes(item.children, num, pageRefs, nextNum);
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
    const destination = outlineDestination(item, pageRefs);
    if (destination) parts.push(destination);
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
  if (hasTrailerEncryptBytes(pdfBytes)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot inject outlines into an encrypted PDF directly; decrypt the document first.",
    );
  }
  const source = readPageOperationSource(pdfBytes);
  if (!source) return pdfBytes;
  const { objects, byNum, catalog, rootObjNum, infoRef, idArray } = source;
  const generations = new Map(objects.map((obj) => [obj.objectNumber, obj.generationNumber]));
  const pageRefs = resolveOrderedPages(rootObjNum, byNum).map(({ objNum }) =>
    xrefReference(objNum, generations),
  );
  let counter = objects.reduce((max, obj) => Math.max(max, obj.objectNumber), 0);
  const nextNum = () => ++counter;
  const outlinesRootNum = nextNum();
  const built = buildOutlineNodes(outline, outlinesRootNum, pageRefs, nextNum);
  if (!built) return pdfBytes;

  catalog.set("Outlines", `${outlinesRootNum} 0 R`);
  const entries = Array.from(catalog, ([name, value]) => `/${name} ${value}`);
  byNum.set(rootObjNum, `<< ${entries.join(" ")} >>`);
  const modified = new Set([rootObjNum]);
  const outlinesDict = `<< /Type /Outlines /First ${built.firstNum} 0 R /Last ${built.lastNum} 0 R /Count ${built.totalCount} >>`;
  for (const { num, body } of [{ num: outlinesRootNum, body: outlinesDict }, ...built.objects]) {
    objects.push({ objectNumber: num, generationNumber: 0, bodyBytes: new Uint8Array(0) });
    byNum.set(num, body);
    modified.add(num);
  }
  return rebuildWithUpdates(objects, byNum, modified, rootObjNum, infoRef, idArray);
}
