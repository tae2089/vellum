import { stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";
import { parseIndirectObjects, splitObjectStream } from "./pdf-object-parser.js";
import { decodeLatin1Fast, decodeTrailerTail, encodeRawLatin1 } from "./pdf-raw-latin1.js";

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

const ASCII_ENC = new TextEncoder();

/** Encodes a JS string as a PDF UTF-16BE hex string with BOM (`<FEFF...>`) for Korean/Unicode titles. */
function encodePdfUtf16Hex(text: string): string {
  let hex = "FEFF";
  for (let i = 0; i < text.length; i++) {
    hex += text.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return `<${hex}>`;
}

function escapePdfUri(text: string): string {
  return text.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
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

/** Formats a 0-based page index using PDF `/PageLabels` rules (#758). */
export function formatPageLabel(pageIndex: number, rules: readonly PageLabelRule[]): string {
  const sorted = [...rules].sort((a, b) => a.startPage - b.startPage);
  let active: PageLabelRule | undefined;
  for (const r of sorted) {
    if (r.startPage <= pageIndex) active = r;
  }
  if (!active) return String(pageIndex + 1);
  const prefix = active.prefix ?? "";
  if (!active.style) return prefix || String(pageIndex + 1);
  const num = (active.start ?? 1) + (pageIndex - active.startPage);
  if (active.style === "D") return `${prefix}${num}`;
  if (active.style === "R") return `${prefix}${toRoman(num)}`;
  if (active.style === "r") return `${prefix}${toRoman(num).toLowerCase()}`;
  if (active.style === "A") return `${prefix}${toAlpha(num)}`;
  return `${prefix}${toAlpha(num).toLowerCase()}`;
}

interface PdfContext {
  size: number;
  rootRef: string;
  rootNum: number;
  prevXref: number;
  objMap: Map<number, string>;
  pageNums: number[];
  nextId: number;
}

function loadPdfContext(pdfBytes: Uint8Array): PdfContext {
  const tail = decodeTrailerTail(pdfBytes);
  let prevXref = -1;
  const re = /startxref\s+(\d+)/g;
  let m = re.exec(tail);
  while (m) {
    prevXref = Number.parseInt(m[1] ?? "-1", 10);
    m = re.exec(tail);
  }
  const tIdx = tail.lastIndexOf("trailer");
  const slice = tIdx >= 0 ? tail.slice(tIdx) : tail;
  const size = Number.parseInt(/\/Size\s+(\d+)/.exec(slice)?.[1] ?? "0", 10);
  const rootRef = /\/Root\s+(\d+\s+\d+\s+R)/.exec(slice)?.[1] ?? "1 0 R";
  const rootNum = Number.parseInt(rootRef, 10);
  const objMap = new Map<number, string>();
  let maxId = size - 1;
  for (const o of parseIndirectObjects(pdfBytes)) {
    maxId = Math.max(maxId, o.objectNumber);
    const sp = splitObjectStream(o.bodyBytes);
    objMap.set(
      o.objectNumber,
      decodeLatin1Fast(sp ? o.bodyBytes.subarray(0, sp.dictEnd) : o.bodyBytes).trim(),
    );
  }
  const pageNums = collectPages(objMap, rootNum);
  return { size, rootRef, rootNum, prevXref, objMap, pageNums, nextId: maxId + 1 };
}

function collectPages(objMap: ReadonlyMap<number, string>, rootNum: number): number[] {
  const pagesRef = /\/Pages\s+(\d+)\s+\d+\s+R/.exec(objMap.get(rootNum) ?? "")?.[1];
  const out: number[] = [];
  const seen = new Set<number>();
  const walk = (num: number) => {
    if (seen.has(num)) return;
    seen.add(num);
    const d = objMap.get(num) ?? "";
    if (/\/Type\s*\/Page(?!s)\b/.test(d)) {
      out.push(num);
      return;
    }
    const kids = /\/Kids\s*\[([^\]]*)\]/.exec(d)?.[1] ?? "";
    for (const ref of kids.matchAll(/(\d+)\s+\d+\s+R/g)) {
      const id = Number.parseInt(ref[1] ?? "", 10);
      if (Number.isFinite(id)) walk(id);
    }
  };
  if (pagesRef) walk(Number.parseInt(pagesRef, 10));
  return out;
}

function appendIncremental(
  original: Uint8Array,
  objects: { id: number; body: string }[],
  ctx: PdfContext,
): Uint8Array {
  const chunks: Uint8Array[] = [original];
  let offset = original.byteLength;
  const push = (b: Uint8Array) => {
    chunks.push(b);
    offset += b.byteLength;
  };
  if (original[original.length - 1] !== 0x0a) push(ASCII_ENC.encode("\n"));
  const entries = objects.map((o) => {
    const off = offset;
    push(encodeRawLatin1(`${o.id} 0 obj\n${o.body}\nendobj\n`));
    return { id: o.id, off };
  });
  entries.sort((a, b) => a.id - b.id);
  const xrefOff = offset;
  let xref = "xref\n";
  for (let i = 0; i < entries.length; ) {
    const startId = entries[i]?.id ?? 0;
    let j = i + 1;
    while (j < entries.length && entries[j]?.id === (entries[j - 1]?.id ?? 0) + 1) j += 1;
    xref += `${startId} ${j - i}\n`;
    for (let k = i; k < j; k++)
      xref += `${String(entries[k]?.off ?? 0).padStart(10, "0")} 00000 n \n`;
    i = j;
  }
  const prev = ctx.prevXref >= 0 ? ` /Prev ${ctx.prevXref}` : "";
  xref += `trailer\n<< /Size ${ctx.nextId} /Root ${ctx.rootRef}${prev} >>\nstartxref\n${xrefOff}\n%%EOF\n`;
  push(ASCII_ENC.encode(xref));
  const out = new Uint8Array(offset);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.byteLength;
  }
  return out;
}

function patchCatalog(ctx: PdfContext, key: string, entry: string): { id: number; body: string } {
  const raw = ctx.objMap.get(ctx.rootNum) ?? "<< /Type /Catalog >>";
  const stripped = stripBalancedPdfDictEntry(raw, key).text;
  return { id: ctx.rootNum, body: stripped.replace(/>>\s*$/, ` ${entry} >>`) };
}

/** Saves an editable bookmark tree into `/Outlines` via incremental PDF update (UTF-16BE Korean safe) (#758). */
export function saveOutlinesToPdf(
  pdfBytes: Uint8Array,
  nodes: readonly EditableOutlineNode[],
): Uint8Array {
  const ctx = loadPdfContext(pdfBytes);
  const rootOutlineId = ctx.nextId++;
  const objects: { id: number; body: string }[] = [];

  const emitList = (
    list: readonly EditableOutlineNode[],
    parentId: number,
  ): { first?: number; last?: number; count: number } => {
    if (list.length === 0) return { count: 0 };
    const ids = list.map(() => ctx.nextId++);
    let total = 0;
    list.forEach((node, idx) => {
      const id = ids[idx] ?? 0;
      const sub = emitList(node.children ?? [], id);
      total += 1 + sub.count;
      const safePage = Math.max(0, Math.min(ctx.pageNums.length - 1, node.pageIndex));
      const pageNum = ctx.pageNums[safePage] ?? 3;
      const links: string[] = [];
      if (idx > 0) links.push(`/Prev ${ids[idx - 1]} 0 R`);
      if (idx + 1 < ids.length) links.push(`/Next ${ids[idx + 1]} 0 R`);
      if (sub.first !== undefined && sub.last !== undefined) {
        links.push(`/First ${sub.first} 0 R /Last ${sub.last} 0 R /Count ${sub.count}`);
      }
      objects.push({
        id,
        body: `<< /Title ${encodePdfUtf16Hex(node.title)} /Parent ${parentId} 0 R /Dest [${pageNum} 0 R /Fit] ${links.join(" ")} >>`,
      });
    });
    return { first: ids[0], last: ids[ids.length - 1], count: total };
  };

  const built = emitList(nodes, rootOutlineId);
  const outlineDict =
    built.first !== undefined
      ? `<< /Type /Outlines /First ${built.first} 0 R /Last ${built.last} 0 R /Count ${built.count} >>`
      : "<< /Type /Outlines /Count 0 >>";
  objects.push({ id: rootOutlineId, body: outlineDict });
  objects.push(patchCatalog(ctx, "/Outlines", `/Outlines ${rootOutlineId} 0 R`));
  return appendIncremental(pdfBytes, objects, ctx);
}

/** Saves custom `/PageLabels` numbering rules into the PDF Catalog (#758). */
export function savePageLabelsToPdf(
  pdfBytes: Uint8Array,
  rules: readonly PageLabelRule[],
): Uint8Array {
  const ctx = loadPdfContext(pdfBytes);
  const sorted = [...rules].sort((a, b) => a.startPage - b.startPage);
  const nums = sorted.map((r) => {
    const entries: string[] = [];
    if (r.style) entries.push(`/S /${r.style}`);
    if (r.prefix) entries.push(`/P ${encodePdfUtf16Hex(r.prefix)}`);
    if (r.start !== undefined) entries.push(`/St ${Math.max(1, Math.trunc(r.start))}`);
    return `${Math.max(0, Math.trunc(r.startPage))} << ${entries.join(" ")} >>`;
  });
  const cat = patchCatalog(ctx, "/PageLabels", `/PageLabels << /Nums [${nums.join(" ")}] >>`);
  return appendIncremental(pdfBytes, [cat], ctx);
}

/** Appends external URI or internal page-destination `/Link` annotations to pages (#758). */
export function saveLinksToPdf(
  pdfBytes: Uint8Array,
  links: readonly EditablePdfLink[],
): Uint8Array {
  const ctx = loadPdfContext(pdfBytes);
  const objects: { id: number; body: string }[] = [];
  const pageRefs = new Map<number, number[]>();

  for (const link of links) {
    const pageNum = ctx.pageNums[link.pageIndex];
    if (pageNum === undefined) continue;
    const annotId = ctx.nextId++;
    const [x1, y1, x2, y2] = link.rect;
    const action = link.uri
      ? `/A << /S /URI /URI (${escapePdfUri(link.uri)}) >>`
      : `/Dest [${ctx.pageNums[Math.max(0, Math.min(ctx.pageNums.length - 1, link.destPageIndex ?? 0))] ?? pageNum} 0 R /Fit]`;
    objects.push({
      id: annotId,
      body: `<< /Type /Annot /Subtype /Link /Rect [${x1} ${y1} ${x2} ${y2}] /Border [0 0 1] /C [0.15 0.4 0.9] ${action} >>`,
    });
    const list = pageRefs.get(pageNum) ?? [];
    list.push(annotId);
    pageRefs.set(pageNum, list);
  }

  for (const [pageNum, newIds] of pageRefs.entries()) {
    const dict = ctx.objMap.get(pageNum) ?? "<< /Type /Page >>";
    const refsStr = newIds.map((id) => `${id} 0 R`).join(" ");
    const arrMatch = /\/Annots\s*\[([^\]]*)\]/.exec(dict);
    const updated = arrMatch
      ? dict.replace(/\/Annots\s*\[([^\]]*)\]/, `/Annots [${arrMatch[1]?.trim() ?? ""} ${refsStr}]`)
      : dict.replace(/>>\s*$/, ` /Annots [${refsStr}] >>`);
    objects.push({ id: pageNum, body: updated });
  }
  return appendIncremental(pdfBytes, objects, ctx);
}
