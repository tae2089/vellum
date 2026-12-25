import {
  type EmbeddedTtfMetrics,
  embedTrueTypeFontPdf,
  encodeTextWithTtf,
  parseTrueTypeMetrics,
} from "./adapters/docx/docx-pdf-font.js";
import { parseIndirectObjects } from "./pdf-object-parser.js";
import { decodeLatin1Fast, decodeTrailerTail, encodeRawLatin1 } from "./pdf-raw-latin1.js";

export type BatesStampPosition = "top-left" | "top-right" | "bottom-left" | "bottom-right";

export interface BatesStampOptions {
  prefix?: string;
  suffix?: string;
  startNumber?: number;
  digits?: number;
  position?: BatesStampPosition;
  headerLeft?: string;
  headerCenter?: string;
  headerRight?: string;
  footerLeft?: string;
  footerCenter?: string;
  footerRight?: string;
  fontSize?: number;
  marginPt?: number;
  colorRgb?: readonly [number, number, number];
  /** Optional TrueType font bytes for CJK/Unicode header, footer, or Bates text. */
  ttfFontBytes?: Uint8Array;
}

export interface BatesStampResult {
  bytes: Uint8Array;
  pageCount: number;
  batesLabels: string[];
  warnings: string[];
}

interface ParsedTrailer {
  size: number;
  rootRef: string;
  prevXref: number;
}

const ASCII_ENC = new TextEncoder();

/** Formats a zero-padded Bates number label for a 0-based page offset (#737). */
export function formatBatesNumber(pageOffset: number, options: BatesStampOptions = {}): string {
  const start = options.startNumber ?? 1;
  const digits = Math.max(1, Math.min(16, Math.trunc(options.digits ?? 6)));
  const num = String(Math.max(0, Math.trunc(start + pageOffset))).padStart(digits, "0");
  return `${options.prefix ?? ""}${num}${options.suffix ?? ""}`;
}

/** Replaces `{page}`, `{total}`, and `{bates}` tokens in header/footer text (#737). */
export function interpolateStampTokens(
  template: string,
  pageNumber: number,
  totalPages: number,
  bates: string,
): string {
  return template
    .replaceAll("{page}", String(pageNumber))
    .replaceAll("{total}", String(totalPages))
    .replaceAll("{bates}", bates);
}

function escapePdfLiteral(text: string): string {
  return text.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

function parseTrailerInfo(pdfBytes: Uint8Array): ParsedTrailer {
  const tail = decodeTrailerTail(pdfBytes);
  const xrefMatch = /startxref\s+(\d+)/g;
  let lastXref = -1;
  let m = xrefMatch.exec(tail);
  while (m) {
    lastXref = Number.parseInt(m[1] ?? "-1", 10);
    m = xrefMatch.exec(tail);
  }
  const trailerIdx = tail.lastIndexOf("trailer");
  const slice = trailerIdx >= 0 ? tail.slice(trailerIdx) : tail;
  const sizeMatch = /\/Size\s+(\d+)/.exec(slice);
  const rootMatch = /\/Root\s+(\d+\s+\d+\s+R)/.exec(slice);
  if (!sizeMatch?.[1] || !rootMatch?.[1] || lastXref < 0) {
    throw new Error("Unable to locate classic PDF trailer/startxref for incremental Bates stamp.");
  }
  return {
    size: Number.parseInt(sizeMatch[1], 10),
    rootRef: rootMatch[1],
    prevXref: lastXref,
  };
}

function parseMediaBox(dict: string, fallback: readonly [number, number, number, number]) {
  const m = /\/MediaBox\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/.exec(dict);
  if (!m) return fallback;
  return [
    Number.parseFloat(m[1] ?? "0"),
    Number.parseFloat(m[2] ?? "0"),
    Number.parseFloat(m[3] ?? "612"),
    Number.parseFloat(m[4] ?? "792"),
  ] as const;
}

function collectPageObjNums(objMap: Map<number, string>, rootRef: string): number[] {
  const rootNum = Number.parseInt(rootRef, 10);
  const rootDict = objMap.get(rootNum) ?? "";
  const pagesRef = /\/Pages\s+(\d+)\s+\d+\s+R/.exec(rootDict)?.[1];
  const ordered: number[] = [];
  const visited = new Set<number>();

  const walk = (objNum: number) => {
    if (visited.has(objNum)) return;
    visited.add(objNum);
    const dict = objMap.get(objNum);
    if (!dict) return;
    if (/\/Type\s*\/Page(?!s)\b/.test(dict)) {
      ordered.push(objNum);
      return;
    }
    const kidsMatch = /\/Kids\s*\[([^\]]*)\]/.exec(dict);
    if (!kidsMatch?.[1]) return;
    for (const ref of kidsMatch[1].matchAll(/(\d+)\s+\d+\s+R/g)) {
      const id = Number.parseInt(ref[1] ?? "", 10);
      if (Number.isFinite(id)) walk(id);
    }
  };

  if (pagesRef) walk(Number.parseInt(pagesRef, 10));
  if (ordered.length > 0) return ordered;
  for (const [id, dict] of objMap.entries()) {
    if (/\/Type\s*\/Page(?!s)\b/.test(dict)) ordered.push(id);
  }
  return ordered.sort((a, b) => a - b);
}

interface DrawItem {
  text: string;
  x: number;
  y: number;
}

function estimateTextWidth(text: string, fontSize: number): number {
  let w = 0;
  for (const ch of text) w += ch.charCodeAt(0) > 0xff ? fontSize * 0.98 : fontSize * 0.52;
  return w;
}

function buildPageDrawItems(
  box: readonly [number, number, number, number],
  pageIdx: number,
  total: number,
  bates: string,
  options: BatesStampOptions,
): DrawItem[] {
  const [x0, y0, x1, y1] = box;
  const fontSize = options.fontSize ?? 9;
  const margin = options.marginPt ?? 24;
  const topY = y1 - margin;
  const botY = y0 + margin;
  const cx = (x0 + x1) / 2;
  const fmt = (raw?: string) => (raw ? interpolateStampTokens(raw, pageIdx + 1, total, bates) : "");
  const items: DrawItem[] = [];
  const pushAligned = (text: string, align: "left" | "center" | "right", y: number) => {
    if (!text) return;
    const tw = estimateTextWidth(text, fontSize);
    const x = align === "left" ? x0 + margin : align === "center" ? cx - tw / 2 : x1 - margin - tw;
    items.push({ text, x, y });
  };
  pushAligned(fmt(options.headerLeft), "left", topY);
  pushAligned(fmt(options.headerCenter), "center", topY);
  pushAligned(fmt(options.headerRight), "right", topY);
  pushAligned(fmt(options.footerLeft), "left", botY);
  pushAligned(fmt(options.footerCenter), "center", botY);
  pushAligned(fmt(options.footerRight), "right", botY);
  if (bates) {
    const pos = options.position ?? "bottom-right";
    const y = pos.startsWith("top") ? topY : botY;
    const align = pos.endsWith("left") ? "left" : "right";
    pushAligned(bates, align, y);
  }
  return items;
}

function injectFontIntoResources(
  pageDict: string,
  fontObjNum: number,
  objMap: Map<number, string>,
  updated: Map<number, string>,
): string {
  const entry = `/VBates ${fontObjNum} 0 R`;
  const indirectRes = /\/Resources\s+(\d+)\s+\d+\s+R/.exec(pageDict);
  if (indirectRes?.[1]) {
    const resNum = Number.parseInt(indirectRes[1], 10);
    const resDict = updated.get(resNum) ?? objMap.get(resNum) ?? "<< >>";
    const patched = /\/Font\s*<</.test(resDict)
      ? resDict.replace(/\/Font\s*<</, `/Font << ${entry} `)
      : resDict.replace(/>>\s*$/, ` /Font << ${entry} >> >>`);
    updated.set(resNum, patched);
    return pageDict;
  }
  if (/\/Font\s*<</.test(pageDict)) {
    return pageDict.replace(/\/Font\s*<</, `/Font << ${entry} `);
  }
  if (/\/Resources\s*<</.test(pageDict)) {
    return pageDict.replace(/\/Resources\s*<</, `/Resources << /Font << ${entry} >> `);
  }
  return pageDict.replace(/>>\s*$/, ` /Resources << /Font << ${entry} >> >> >>`);
}

function appendContentsRef(pageDict: string, streamObjNum: number): string {
  const arrMatch = /\/Contents\s*\[([^\]]*)\]/.exec(pageDict);
  if (arrMatch) {
    return pageDict.replace(
      /\/Contents\s*\[([^\]]*)\]/,
      `/Contents [${arrMatch[1]?.trim() ?? ""} ${streamObjNum} 0 R]`,
    );
  }
  const refMatch = /\/Contents\s+(\d+\s+\d+\s+R)/.exec(pageDict);
  if (refMatch?.[1]) {
    return pageDict.replace(
      /\/Contents\s+\d+\s+\d+\s+R/,
      `/Contents [${refMatch[1]} ${streamObjNum} 0 R]`,
    );
  }
  return pageDict.replace(/>>\s*$/, ` /Contents [${streamObjNum} 0 R] >>`);
}

function buildOverlayStream(
  items: readonly DrawItem[],
  fontSize: number,
  colorRgb: readonly [number, number, number],
  ttfMetrics: EmbeddedTtfMetrics | null,
  gidToUnicode: Map<number, number>,
  missingChars: Set<string>,
): string {
  const [r, g, b] = colorRgb;
  const lines = [
    "q",
    `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`,
    "BT",
    `/VBates ${fontSize} Tf`,
  ];
  for (const item of items) {
    const encoded = ttfMetrics
      ? encodeTextWithTtf(item.text, ttfMetrics, gidToUnicode, missingChars)
      : `(${escapePdfLiteral(item.text)})`;
    lines.push(`1 0 0 1 ${item.x.toFixed(2)} ${item.y.toFixed(2)} Tm ${encoded} Tj`);
  }
  lines.push("ET", "Q");
  return lines.join("\n");
}

function buildIncrementalTrailer(
  originalBytes: Uint8Array,
  newObjects: readonly { id: number; bytes: Uint8Array }[],
  nextSize: number,
  trailer: ParsedTrailer,
): Uint8Array {
  const chunks: Uint8Array[] = [originalBytes];
  const needsNewline = originalBytes[originalBytes.length - 1] !== 0x0a;
  let offset = originalBytes.length;
  const push = (buf: Uint8Array) => {
    chunks.push(buf);
    offset += buf.byteLength;
  };
  if (needsNewline) push(ASCII_ENC.encode("\n"));

  const entries: { id: number; off: number }[] = [];
  for (const obj of newObjects) {
    entries.push({ id: obj.id, off: offset });
    push(obj.bytes);
  }
  entries.sort((a, b) => a.id - b.id);

  const xrefOffset = offset;
  let xref = "xref\n";
  let i = 0;
  while (i < entries.length) {
    const startId = entries[i]?.id ?? 0;
    let j = i + 1;
    while (j < entries.length && entries[j]?.id === (entries[j - 1]?.id ?? 0) + 1) j += 1;
    xref += `${startId} ${j - i}\n`;
    for (let k = i; k < j; k++) {
      xref += `${String(entries[k]?.off ?? 0).padStart(10, "0")} 00000 n \n`;
    }
    i = j;
  }
  xref += `trailer\n<< /Size ${nextSize} /Root ${trailer.rootRef} /Prev ${trailer.prevXref} >>\n`;
  xref += `startxref\n${xrefOffset}\n%%EOF\n`;
  push(ASCII_ENC.encode(xref));

  const out = new Uint8Array(offset);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.byteLength;
  }
  return out;
}

function createIncrementalObjBuilder(startId: number) {
  let nextId = startId;
  const newObjects: { id: number; bytes: Uint8Array }[] = [];
  const addTextObj = (content: string): number => {
    const id = nextId++;
    newObjects.push({ id, bytes: encodeRawLatin1(`${id} 0 obj\n${content}\nendobj\n`) });
    return id;
  };
  const addStreamObj = (dict: string, data: Uint8Array): number => {
    const id = nextId++;
    const head = encodeRawLatin1(`${id} 0 obj\n${dict}\nstream\n`);
    const tail = encodeRawLatin1("\nendstream\nendobj\n");
    const buf = new Uint8Array(head.byteLength + data.byteLength + tail.byteLength);
    buf.set(head, 0);
    buf.set(data, head.byteLength);
    buf.set(tail, head.byteLength + data.byteLength);
    newObjects.push({ id, bytes: buf });
    return id;
  };
  return { newObjects, addTextObj, addStreamObj, getNextId: () => nextId };
}

/**
 * Stamps headers, footers, and zero-padded Bates numbers onto every PDF page
 * using a non-destructive incremental PDF update (#737).
 */
export function applyHeadersFootersAndBates(
  pdfBytes: Uint8Array,
  options: BatesStampOptions = {},
): BatesStampResult {
  const trailer = parseTrailerInfo(pdfBytes);
  const objMap = new Map<number, string>();
  for (const o of parseIndirectObjects(pdfBytes)) {
    objMap.set(o.objectNumber, decodeLatin1Fast(o.bodyBytes));
  }
  const pageNums = collectPageObjNums(objMap, trailer.rootRef);
  const warnings: string[] = [];
  const ttfMetrics = options.ttfFontBytes ? parseTrueTypeMetrics(options.ttfFontBytes) : null;
  if (options.ttfFontBytes && !ttfMetrics) {
    warnings.push("Provided TrueType font could not be parsed; falling back to Helvetica.");
  }

  const builder = createIncrementalObjBuilder(
    Math.max(trailer.size, ...pageNums.map((n) => n + 1)),
  );
  const gidToUnicode = new Map<number, number>();
  const missingChars = new Set<string>();
  const batesLabels: string[] = [];
  const updatedDicts = new Map<number, string>();
  const fontSize = options.fontSize ?? 9;
  const colorRgb = options.colorRgb ?? [0.15, 0.2, 0.3];
  const hasBates = Boolean(options.prefix || options.suffix || options.startNumber !== undefined);

  const pageStreams = pageNums.map((pageNum, i) => {
    const rawDict = objMap.get(pageNum) ?? "<< /Type /Page >>";
    const box = parseMediaBox(rawDict, [0, 0, 612, 792]);
    const bates = hasBates ? formatBatesNumber(i, options) : "";
    if (bates) batesLabels.push(bates);
    const items = buildPageDrawItems(box, i, pageNums.length, bates, options);
    const data = encodeRawLatin1(
      buildOverlayStream(items, fontSize, colorRgb, ttfMetrics, gidToUnicode, missingChars),
    );
    const streamId = builder.addStreamObj(`<< /Length ${data.byteLength} >>`, data);
    return { pageNum, streamId };
  });

  const fontObjId = ttfMetrics
    ? embedTrueTypeFontPdf(
        ttfMetrics,
        gidToUnicode,
        builder.addTextObj,
        builder.addStreamObj,
        ASCII_ENC,
      )
    : builder.addTextObj(
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
      );

  if (missingChars.size > 0) {
    warnings.push(`Embedded font missing glyphs: ${[...missingChars].join("")}`);
  }

  for (const { pageNum, streamId } of pageStreams) {
    const orig = objMap.get(pageNum) ?? "<< /Type /Page >>";
    const withRes = injectFontIntoResources(orig.trim(), fontObjId, objMap, updatedDicts);
    updatedDicts.set(pageNum, appendContentsRef(withRes, streamId));
  }
  for (const [id, dict] of updatedDicts.entries()) {
    builder.newObjects.push({ id, bytes: encodeRawLatin1(`${id} 0 obj\n${dict}\nendobj\n`) });
  }

  return {
    bytes: buildIncrementalTrailer(pdfBytes, builder.newObjects, builder.getNextId(), trailer),
    pageCount: pageNums.length,
    batesLabels,
    warnings,
  };
}
