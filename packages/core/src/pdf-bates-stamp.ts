import {
  type EmbeddedTtfMetrics,
  embedTrueTypeFontPdf,
  encodeTextWithTtf,
  parseTrueTypeMetrics,
} from "./adapters/docx/docx-pdf-font.js";
import { prepareBatesFonts } from "./pdf-bates-fonts.js";
import { PdfEditBudget } from "./pdf-edit-budget.js";
import {
  appendIncrementalPdfUpdate,
  editedObject,
  encodePdfStreamObject,
  loadEditablePdfContext,
  type PdfBoxTuple,
  type PdfPageRotation,
  wrapPageContentsWithOverlay,
} from "./pdf-page-tree.js";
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
  /** Maximum size in points. Lines wider than the space between the margins scale down uniformly. */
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

import {
  fitStampText,
  formatBatesNumber,
  hasBatesNumbering,
  helveticaStampText,
  interpolateStampTokens,
  resolveBatesPosition,
} from "./pdf-bates-helpers.js";

export { formatBatesNumber, interpolateStampTokens };

const ASCII_ENC = new TextEncoder();

function escapePdfLiteral(text: string): string {
  return text.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

interface DrawItem {
  text: string;
  x: number;
  y: number;
  scale: number;
}

function buildPageDrawItems(
  box: readonly [number, number, number, number],
  pageIdx: number,
  total: number,
  bates: string,
  options: BatesStampOptions,
  ttfMetrics: EmbeddedTtfMetrics | null,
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
    const { width: tw, scale } = fitStampText(text, fontSize, x1 - x0 - 2 * margin, ttfMetrics);
    const x = align === "left" ? x0 + margin : align === "center" ? cx - tw / 2 : x1 - margin - tw;
    items.push({ text, x, y, scale });
  };
  pushAligned(fmt(options.headerLeft), "left", topY);
  pushAligned(fmt(options.headerCenter), "center", topY);
  pushAligned(fmt(options.headerRight), "right", topY);
  pushAligned(fmt(options.footerLeft), "left", botY);
  pushAligned(fmt(options.footerCenter), "center", botY);
  pushAligned(fmt(options.footerRight), "right", botY);
  if (bates) {
    const resolved = resolveBatesPosition(options, topY, botY, fontSize);
    if (resolved) pushAligned(bates, resolved.align, resolved.y);
  }
  return items;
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
      : `(${escapePdfLiteral(helveticaStampText(item.text))})`;
    const scale = item.scale === 1 ? "1" : item.scale.toFixed(9);
    lines.push(`${scale} 0 0 ${scale} ${item.x.toFixed(2)} ${item.y.toFixed(2)} Tm ${encoded} Tj`);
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
  const hasBates = hasBatesNumbering(options);

  const { fontName, inject } = prepareBatesFonts(ctx);

  const pageStreams = ctx.pages.map((page, i) => {
    const { vw, vh, cm } = getVisualBoxAndMatrix(page.cropBox, page.rotate);
    const bates = hasBates ? formatBatesNumber(i, options) : "";
    if (bates) batesLabels.push(bates);
    const items = buildPageDrawItems(
      [0, 0, vw, vh],
      i,
      ctx.pages.length,
      bates,
      options,
      ttfMetrics,
    );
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

  // encodeTextWithTtf substitutes '?' for a missing character, so include its
  // actual advance in /W even if the original string contained no question mark.
  const fallbackGid = ttfMetrics?.cmap.get(0x3f);
  if (missingChars.size && fallbackGid !== undefined && !gidToUnicode.has(fallbackGid)) {
    gidToUnicode.set(fallbackGid, 0x3f);
  }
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

  const budget = new PdfEditBudget(pdfBytes.length, ctx.pages.length);
  const retainShared = (value: string) => {
    budget.retain(value);
    return builder.addTextObj(value);
  };
  const pages = new Set(ctx.pages.map((page) => page.objNum));
  for (const { page, streamId } of pageStreams) {
    const withRes = inject(page, fontObjId, updatedDicts, retainShared);
    const edited = wrapPageContentsWithOverlay(
      withRes,
      ctx.objMap,
      streamId,
      qStreamId,
      bigQStreamId,
      ctx.generations,
    );
    budget.retain(edited);
    updatedDicts.set(page.objNum, edited);
  }
  for (const [id, dict] of updatedDicts.entries()) {
    if (!pages.has(id)) budget.retain(dict);
    builder.newObjects.push(editedObject(ctx, id, dict));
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
