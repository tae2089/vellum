import {
  type EmbeddedTtfMetrics,
  embedTrueTypeFontPdf,
  encodeTextWithTtf,
  parseTrueTypeMetrics,
} from "./adapters/docx/docx-pdf-font.js";
import {
  appendIncrementalPdfUpdate,
  encodePdfStreamObject,
  type InheritedResources,
  loadEditablePdfContext,
  type PdfBoxTuple,
  type PdfPageRotation,
  wrapPageContentsWithOverlay,
} from "./pdf-page-tree.js";
import { extractBalancedDictSpan } from "./pdf-page-tree-parse.js";
import { encodeRawLatin1, hasNonAsciiText } from "./pdf-raw-latin1.js";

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

function pickUniqueFontName(fontDicts: readonly string[]): string {
  const isUsed = (name: string) =>
    fontDicts.some((d) => new RegExp(`\\/${name}(?![A-Za-z0-9_])`).test(d));
  if (!isUsed("VBates")) return "VBates";
  let idx = 1;
  while (isUsed(`VBates${idx}`)) idx += 1;
  return `VBates${idx}`;
}

function resolvePageFontDicts(
  pageDict: string,
  inheritedResources: InheritedResources,
  objMap: ReadonlyMap<number, string>,
): string[] {
  const dicts: string[] = [];
  const inspectRes = (resDict: string) => {
    const indFont = /\/Font\s+(\d+)\s+\d+\s+R\b/.exec(resDict)?.[1];
    if (indFont) {
      const f = objMap.get(Number.parseInt(indFont, 10));
      if (f) dicts.push(f);
      return;
    }
    const fontKey = /\/Font\s*/.exec(resDict);
    if (fontKey) {
      const span = extractBalancedDictSpan(resDict, fontKey.index + fontKey[0].length);
      if (span) dicts.push(span.text);
    }
  };
  const indRes = /\/Resources\s+(\d+)\s+\d+\s+R\b/.exec(pageDict)?.[1];
  if (indRes) {
    const r = objMap.get(Number.parseInt(indRes, 10));
    if (r) inspectRes(r);
  } else {
    const resKey = /\/Resources\s*/.exec(pageDict);
    const span = resKey ? extractBalancedDictSpan(pageDict, resKey.index + resKey[0].length) : null;
    if (span) inspectRes(span.text);
    else if (inheritedResources.indirectObjNum !== null) {
      const r = objMap.get(inheritedResources.indirectObjNum);
      if (r) inspectRes(r);
    } else if (inheritedResources.inlineDict) inspectRes(inheritedResources.inlineDict);
  }
  return dicts;
}

function mergeFontIntoResourcesDict(
  resDict: string,
  entry: string,
  objMap: ReadonlyMap<number, string>,
  updated: Map<number, string>,
): string {
  const indirectFont = /\/Font\s+(\d+)\s+\d+\s+R\b/.exec(resDict);
  if (indirectFont?.[1]) {
    const fontDictNum = Number.parseInt(indirectFont[1], 10);
    const fontDict = updated.get(fontDictNum) ?? objMap.get(fontDictNum) ?? "<< >>";
    if (!fontDict.includes(entry)) {
      updated.set(fontDictNum, fontDict.replace(/<<\s*/, `<< ${entry} `));
    }
    return resDict;
  }
  if (/\/Font\s*<</.test(resDict)) {
    return resDict.includes(entry) ? resDict : resDict.replace(/\/Font\s*<</, `/Font << ${entry} `);
  }
  return resDict.replace(/>>\s*$/, ` /Font << ${entry} >> >>`);
}

function injectFontIntoResources(
  pageDict: string,
  inheritedResources: InheritedResources,
  fontObjNum: number,
  fontName: string,
  objMap: ReadonlyMap<number, string>,
  updated: Map<number, string>,
): string {
  const entry = `/${fontName} ${fontObjNum} 0 R`;
  const indirectRes = /\/Resources\s+(\d+)\s+\d+\s+R\b/.exec(pageDict);
  if (indirectRes?.[1]) {
    const resNum = Number.parseInt(indirectRes[1], 10);
    const resDict = updated.get(resNum) ?? objMap.get(resNum) ?? "<< >>";
    updated.set(resNum, mergeFontIntoResourcesDict(resDict, entry, objMap, updated));
    return pageDict;
  }
  const resKey = /\/Resources\s*/.exec(pageDict);
  if (resKey) {
    const dictStart = resKey.index + resKey[0].length;
    const span = extractBalancedDictSpan(pageDict, dictStart);
    if (span) {
      const merged = mergeFontIntoResourcesDict(span.text, entry, objMap, updated);
      return pageDict.slice(0, dictStart) + merged + pageDict.slice(span.end);
    }
  }
  if (inheritedResources.indirectObjNum !== null) {
    const resNum = inheritedResources.indirectObjNum;
    const resDict = updated.get(resNum) ?? objMap.get(resNum) ?? "<< >>";
    updated.set(resNum, mergeFontIntoResourcesDict(resDict, entry, objMap, updated));
    return pageDict;
  }
  if (inheritedResources.inlineDict) {
    const merged = mergeFontIntoResourcesDict(
      inheritedResources.inlineDict,
      entry,
      objMap,
      updated,
    );
    return pageDict.replace(/>>\s*$/, ` /Resources ${merged} >>`);
  }
  return pageDict.replace(/>>\s*$/, ` /Resources << /Font << ${entry} >> >> >>`);
}

function getVisualBoxAndMatrix(
  cropBox: PdfBoxTuple,
  rotate: PdfPageRotation,
): { vw: number; vh: number; cm: readonly [number, number, number, number, number, number] } {
  const [x0, y0, x1, y1] = cropBox;
  const w = x1 - x0;
  const h = y1 - y0;
  if (rotate === 90) return { vw: h, vh: w, cm: [0, 1, -1, 0, x1, y0] };
  if (rotate === 180) return { vw: w, vh: h, cm: [-1, 0, 0, -1, x1, y1] };
  if (rotate === 270) return { vw: h, vh: w, cm: [0, -1, 1, 0, x0, y1] };
  return { vw: w, vh: h, cm: [1, 0, 0, 1, x0, y0] };
}

function buildOverlayStream(
  items: readonly DrawItem[],
  cm: readonly [number, number, number, number, number, number],
  fontName: string,
  fontSize: number,
  colorRgb: readonly [number, number, number],
  ttfMetrics: EmbeddedTtfMetrics | null,
  gidToUnicode: Map<number, number>,
  missingChars: Set<string>,
): string {
  const [r, g, b] = colorRgb;
  const lines = [
    "q",
    `${cm.map((v) => v.toFixed(3)).join(" ")} cm`,
    `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`,
    "BT",
    `/${fontName} ${fontSize} Tf`,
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
    newObjects.push({ id, bytes: encodePdfStreamObject(id, dict, data) });
    return id;
  };
  return { newObjects, addTextObj, addStreamObj, getNextId: () => nextId };
}

/**
 * Stamps headers, footers, and zero-padded Bates numbers onto every PDF page
 * using a non-destructive incremental PDF update that respects page-tree order,
 * inherited resources/boxes, `/CropBox`, `/Rotate`, indirect `/Contents`, and
 * graphics-state isolation (#737, #797, #808-#812, #826).
 */
export function applyHeadersFootersAndBates(
  pdfBytes: Uint8Array,
  options: BatesStampOptions = {},
): BatesStampResult {
  const ctx = loadEditablePdfContext(pdfBytes, "Bates stamp");
  const warnings: string[] = [];
  const ttfMetrics = options.ttfFontBytes ? parseTrueTypeMetrics(options.ttfFontBytes) : null;
  if (options.ttfFontBytes && !ttfMetrics) {
    warnings.push("Provided TrueType font could not be parsed; falling back to Helvetica.");
  }

  const builder = createIncrementalObjBuilder(ctx.nextId);
  const qStreamId = builder.addStreamObj("<< >>", encodeRawLatin1("q\n"));
  const bigQStreamId = builder.addStreamObj("<< >>", encodeRawLatin1("\nQ\n"));
  const gidToUnicode = new Map<number, number>();
  const missingChars = new Set<string>();
  const batesLabels: string[] = [];
  const updatedDicts = new Map<number, string>();
  const fontSize = options.fontSize ?? 9;
  const colorRgb = options.colorRgb ?? [0.15, 0.2, 0.3];
  const hasBates = Boolean(options.prefix || options.suffix || options.startNumber !== undefined);

  const allFontDicts = ctx.pages.flatMap((p) =>
    resolvePageFontDicts(ctx.objMap.get(p.objNum) ?? "", p.inheritedResources, ctx.objMap),
  );
  const fontName = pickUniqueFontName(allFontDicts);

  const pageStreams = ctx.pages.map((page, i) => {
    const { vw, vh, cm } = getVisualBoxAndMatrix(page.cropBox, page.rotate);
    const bates = hasBates ? formatBatesNumber(i, options) : "";
    if (bates) batesLabels.push(bates);
    const items = buildPageDrawItems([0, 0, vw, vh], i, ctx.pages.length, bates, options);
    if (!ttfMetrics && items.some((it) => hasNonAsciiText(it.text))) {
      const msg =
        "Non-ASCII Bates/header/footer text requires ttfFontBytes; Helvetica cannot render these characters accurately.";
      if (!warnings.includes(msg)) warnings.push(msg);
    }
    const data = encodeRawLatin1(
      buildOverlayStream(
        items,
        cm,
        fontName,
        fontSize,
        colorRgb,
        ttfMetrics,
        gidToUnicode,
        missingChars,
      ),
    );
    const streamId = builder.addStreamObj("<< >>", data);
    return { page, streamId };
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

  for (const { page, streamId } of pageStreams) {
    const orig = (ctx.objMap.get(page.objNum) ?? "<< /Type /Page >>").trim();
    const withRes = injectFontIntoResources(
      orig,
      page.inheritedResources,
      fontObjId,
      fontName,
      ctx.objMap,
      updatedDicts,
    );
    updatedDicts.set(
      page.objNum,
      wrapPageContentsWithOverlay(withRes, ctx.objMap, streamId, qStreamId, bigQStreamId),
    );
  }
  for (const [id, dict] of updatedDicts.entries()) {
    builder.newObjects.push({ id, bytes: encodeRawLatin1(`${id} 0 obj\n${dict}\nendobj\n`) });
  }

  return {
    bytes: appendIncrementalPdfUpdate(
      pdfBytes,
      builder.newObjects,
      builder.getNextId(),
      ctx,
      "Bates stamp",
    ),
    pageCount: ctx.pages.length,
    batesLabels,
    warnings,
  };
}
