import { VellumError } from "./errors.js";
import { stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";
import { PdfEditBudget } from "./pdf-edit-budget.js";
import {
  appendIncrementalPdfUpdate,
  appendPageAnnots,
  type EditablePdfContext,
  editedObject,
  loadEditablePdfContext,
} from "./pdf-page-tree.js";
import { encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { isSafeExternalUrl } from "./url-policy.js";

export interface EditableOutlineNode {
  id: string;
  title: string;
  pageIndex: number;
  children?: EditableOutlineNode[];
}

export type PageLabelStyle = "D" | "r" | "R" | "a" | "A";

export interface PageLabelRule {
  startPage: number;
  style?: PageLabelStyle;
  prefix?: string;
  start?: number;
}

export interface EditablePdfLink {
  pageIndex: number;
  rect: readonly [number, number, number, number];
  uri?: string;
  destPageIndex?: number;
}

const UTF8_ENC = new TextEncoder();

/** Encodes a JS string as a PDF UTF-16BE hex string with BOM (`<FEFF...>`) for Korean/Unicode titles. */
function encodePdfUtf16Hex(text: string): string {
  let hex = "FEFF";
  for (let i = 0; i < text.length; i++) {
    hex += text.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return `<${hex}>`;
}

/** Percent-encodes non-ASCII/control/space chars via UTF-8 while keeping existing `%XX` intact (#793). */
function escapePdfUri(text: string): string {
  let encoded = "";
  for (let i = 0; i < text.length; ) {
    const ch = text[i] ?? "";
    if (ch === "%" && /^[0-9A-Fa-f]{2}$/.test(text.slice(i + 1, i + 3))) {
      encoded += text.slice(i, i + 3);
      i += 3;
      continue;
    }
    const cp = text.codePointAt(i) ?? 0;
    const charStr = String.fromCodePoint(cp);
    i += charStr.length;
    if (cp <= 0x20 || cp >= 0x7f) {
      for (const b of UTF8_ENC.encode(charStr)) {
        encoded += `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
      }
    } else {
      encoded += charStr;
    }
  }
  return encoded.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

function cloneTree(nodes: readonly EditableOutlineNode[]): EditableOutlineNode[] {
  return nodes.map((n) => ({ ...n, ...(n.children ? { children: cloneTree(n.children) } : {}) }));
}

export function addOutlineNode(
  nodes: readonly EditableOutlineNode[],
  node: EditableOutlineNode,
  parentId?: string,
): EditableOutlineNode[] {
  const next = cloneTree(nodes);
  if (!parentId) {
    next.push({ ...node });
    return next;
  }
  const insert = (list: EditableOutlineNode[]): boolean => {
    for (const item of list) {
      if (item.id === parentId) {
        item.children = [...(item.children ?? []), { ...node }];
        return true;
      }
      if (item.children && insert(item.children)) return true;
    }
    return false;
  };
  if (!insert(next)) next.push({ ...node });
  return next;
}

export function renameOutlineNode(
  nodes: readonly EditableOutlineNode[],
  id: string,
  title: string,
): EditableOutlineNode[] {
  return nodes.map((n) => ({
    ...n,
    title: n.id === id ? title : n.title,
    ...(n.children ? { children: renameOutlineNode(n.children, id, title) } : {}),
  }));
}

export function deleteOutlineNode(
  nodes: readonly EditableOutlineNode[],
  id: string,
): EditableOutlineNode[] {
  return nodes
    .filter((n) => n.id !== id)
    .map((n) => ({
      ...n,
      ...(n.children ? { children: deleteOutlineNode(n.children, id) } : {}),
    }));
}

export function moveOutlineNode(
  nodes: readonly EditableOutlineNode[],
  id: string,
  direction: -1 | 1,
): EditableOutlineNode[] {
  const list = cloneTree(nodes);
  const idx = list.findIndex((n) => n.id === id);
  if (idx >= 0) {
    const target = idx + direction;
    if (target >= 0 && target < list.length) {
      const a = list[idx];
      const b = list[target];
      if (a && b) {
        list[idx] = b;
        list[target] = a;
      }
    }
    return list;
  }
  return list.map((n) =>
    n.children ? { ...n, children: moveOutlineNode(n.children, id, direction) } : n,
  );
}

function toRoman(num: number): string {
  const pairs: [number, string][] = [
    [1000, "M"],
    [900, "CM"],
    [500, "D"],
    [400, "CD"],
    [100, "C"],
    [90, "XC"],
    [50, "L"],
    [40, "XL"],
    [10, "X"],
    [9, "IX"],
    [5, "V"],
    [4, "IV"],
    [1, "I"],
  ];
  let n = Math.max(1, Math.trunc(num));
  let out = "";
  for (const [val, sym] of pairs) {
    while (n >= val) {
      out += sym;
      n -= val;
    }
  }
  return out;
}

function toAlpha(num: number): string {
  const idx = Math.max(0, Math.trunc(num) - 1);
  const ch = String.fromCharCode(65 + (idx % 26));
  return ch.repeat(Math.floor(idx / 26) + 1);
}

function assertValidLabelStart(start: number | undefined): number {
  if (start === undefined) return 1;
  if (!Number.isInteger(start) || start < 1) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Invalid page label start value: ${String(start)} (must be an integer >= 1).`,
    );
  }
  return start;
}

/** Formats a 0-based page index using PDF `/PageLabels` rules (#758, #916). */
export function formatPageLabel(pageIndex: number, rules: readonly PageLabelRule[]): string {
  const sorted = [...rules].sort((a, b) => a.startPage - b.startPage);
  let active: PageLabelRule | undefined;
  for (const r of sorted) {
    if (r.startPage <= pageIndex) active = r;
  }
  if (!active) return String(pageIndex + 1);
  const start = assertValidLabelStart(active.start);
  const prefix = active.prefix ?? "";
  if (!active.style) return prefix;
  const num = start + (pageIndex - active.startPage);
  if (active.style === "D") return `${prefix}${num}`;
  if (active.style === "R") return `${prefix}${toRoman(num)}`;
  if (active.style === "r") return `${prefix}${toRoman(num).toLowerCase()}`;
  if (active.style === "A") return `${prefix}${toAlpha(num)}`;
  return `${prefix}${toAlpha(num).toLowerCase()}`;
}

function patchCatalog(
  ctx: EditablePdfContext,
  key: string,
  entry: string,
): { id: number; bytes: Uint8Array } {
  const raw = ctx.objMap.get(ctx.rootNum);
  if (!raw) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Catalog object ${ctx.rootNum} is not directly accessible.`,
    );
  }
  const stripped = stripBalancedPdfDictEntry(raw, key).text;
  const body = stripped.replace(/>>\s*$/, ` ${entry} >>`);
  return editedObject(ctx, ctx.rootNum, body);
}

function buildOutlineNodeDict(
  node: EditableOutlineNode,
  pages: EditablePdfContext["pages"],
  parentId: number,
  idx: number,
  ids: readonly number[],
  sub: { first?: number; last?: number; count: number },
): string {
  const pageEntry = Number.isInteger(node.pageIndex) ? pages[node.pageIndex] : undefined;
  if (!pageEntry) {
    throw new VellumError(
      "INVALID_PAGE_INDEX",
      `Outline destination page index ${node.pageIndex} is out of range.`,
    );
  }
  const links: string[] = [];
  if (idx > 0) links.push(`/Prev ${ids[idx - 1]} 0 R`);
  if (idx + 1 < ids.length) links.push(`/Next ${ids[idx + 1]} 0 R`);
  if (sub.first !== undefined && sub.last !== undefined) {
    links.push(`/First ${sub.first} 0 R /Last ${sub.last} 0 R /Count ${sub.count}`);
  }
  return `<< /Title ${encodePdfUtf16Hex(node.title)} /Parent ${parentId} 0 R /Dest [${pageEntry.objNum} 0 R /Fit] ${links.join(" ")} >>`;
}

/** Saves an editable bookmark tree into `/Outlines` via incremental PDF update (UTF-16BE Korean safe) (#758, #792, #797). */
export function saveOutlinesToPdf(
  pdfBytes: Uint8Array,
  nodes: readonly EditableOutlineNode[],
): Uint8Array {
  const ctx = loadEditablePdfContext(pdfBytes, "save outlines");
  let nextId = ctx.nextId;
  const rootOutlineId = nextId++;
  const objects: { id: number; bytes: Uint8Array }[] = [];

  const emitList = (
    list: readonly EditableOutlineNode[],
    parentId: number,
  ): { first?: number; last?: number; count: number } => {
    if (list.length === 0) return { count: 0 };
    const ids = list.map(() => nextId++);
    let total = 0;
    list.forEach((node, idx) => {
      const id = ids[idx] ?? 0;
      const sub = emitList(node.children ?? [], id);
      total += 1 + sub.count;
      const body = buildOutlineNodeDict(node, ctx.pages, parentId, idx, ids, sub);
      objects.push({ id, bytes: encodeRawLatin1(`${id} 0 obj\n${body}\nendobj\n`) });
    });
    return { first: ids[0], last: ids[ids.length - 1], count: total };
  };

  const built = emitList(nodes, rootOutlineId);
  const outlineDict =
    built.first !== undefined
      ? `<< /Type /Outlines /First ${built.first} 0 R /Last ${built.last} 0 R /Count ${built.count} >>`
      : "<< /Type /Outlines /Count 0 >>";
  objects.push({
    id: rootOutlineId,
    bytes: encodeRawLatin1(`${rootOutlineId} 0 obj\n${outlineDict}\nendobj\n`),
  });
  objects.push(patchCatalog(ctx, "/Outlines", `/Outlines ${rootOutlineId} 0 R`));
  return appendIncrementalPdfUpdate(pdfBytes, objects, nextId, ctx, "save outlines");
}

/** Saves custom `/PageLabels` numbering rules into the PDF Catalog (#758, #797). */
export function savePageLabelsToPdf(
  pdfBytes: Uint8Array,
  rules: readonly PageLabelRule[],
): Uint8Array {
  const ctx = loadEditablePdfContext(pdfBytes, "save page labels");
  const sorted = [...rules].sort((a, b) => a.startPage - b.startPage);
  const nums = sorted.map((r) => {
    const entries: string[] = [];
    if (r.style) entries.push(`/S /${r.style}`);
    if (r.prefix) entries.push(`/P ${encodePdfUtf16Hex(r.prefix)}`);
    if (r.start !== undefined) entries.push(`/St ${assertValidLabelStart(r.start)}`);
    return `${Math.max(0, Math.trunc(r.startPage))} << ${entries.join(" ")} >>`;
  });
  const cat = patchCatalog(ctx, "/PageLabels", `/PageLabels << /Nums [${nums.join(" ")}] >>`);
  return appendIncrementalPdfUpdate(pdfBytes, [cat], ctx.nextId, ctx, "save page labels");
}

/** Appends external URI or internal page-destination `/Link` annotations preserving indirect `/Annots` (#758, #791, #792, #793, #797). */
export function saveLinksToPdf(
  pdfBytes: Uint8Array,
  links: readonly EditablePdfLink[],
): Uint8Array {
  const ctx = loadEditablePdfContext(pdfBytes, "save links");
  let nextId = ctx.nextId;
  const objects: { id: number; bytes: Uint8Array }[] = [];
  const pageRefs = new Map<number, number[]>();

  for (const link of links) {
    const pageEntry = ctx.pages[link.pageIndex];
    if (!pageEntry) {
      throw new VellumError(
        "INVALID_PAGE_INDEX",
        `Link source page index ${link.pageIndex} is out of range.`,
        { details: { pageIndex: link.pageIndex } },
      );
    }
    const pageNum = pageEntry.objNum;
    const annotId = nextId++;
    const [x1, y1, x2, y2] = link.rect;
    const destIdx = link.destPageIndex ?? 0;
    if (!link.uri && (!Number.isInteger(destIdx) || destIdx < 0 || destIdx >= ctx.pages.length)) {
      throw new VellumError(
        "INVALID_PAGE_INDEX",
        `Link destination page index ${destIdx} is out of range.`,
      );
    }
    const destEntry = ctx.pages[destIdx] ?? pageEntry;
    if (link.uri && !isSafeExternalUrl(link.uri)) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Disallowed link URI scheme: only http, https, mailto, and tel are permitted.`,
      );
    }
    const action = link.uri
      ? `/A << /S /URI /URI (${escapePdfUri(link.uri)}) >>`
      : `/Dest [${destEntry.objNum} ${ctx.generations.get(destEntry.objNum) ?? 0} R /Fit]`;
    const body = `<< /Type /Annot /Subtype /Link /Rect [${x1} ${y1} ${x2} ${y2}] /Border [0 0 1] /C [0.15 0.4 0.9] ${action} >>`;
    objects.push({ id: annotId, bytes: encodeRawLatin1(`${annotId} 0 obj\n${body}\nendobj\n`) });
    const list = pageRefs.get(pageNum) ?? [];
    list.push(annotId);
    pageRefs.set(pageNum, list);
  }

  const budget = new PdfEditBudget(pdfBytes.length, links.length);
  for (const [pageNum, newIds] of pageRefs.entries()) {
    const dict = ctx.objMap.get(pageNum) ?? "<< /Type /Page >>";
    const updated = appendPageAnnots(dict, ctx.objMap, newIds, ctx.generations);
    budget.retain(updated);
    objects.push(editedObject(ctx, pageNum, updated));
  }
  return appendIncrementalPdfUpdate(pdfBytes, objects, nextId, ctx, "save links");
}
