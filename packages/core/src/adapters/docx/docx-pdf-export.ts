import { resolveHeaderFooterForPage } from "./docx-header-footer.js";
import {
  type DocxLayoutPage,
  estimateTextWidth,
  type LayoutCell,
  type LayoutLine,
  type LayoutShape,
} from "./docx-layout.js";
import { getEffectiveFontSize, getRunDisplayText, getVertAlignPdfOffset } from "./docx-metrics.js";
import {
  drawChartCmdsPdf,
  drawMissingImagePdfPlaceholder,
  drawRunDecorationsPdf,
  hexToRgb01,
  selectAsciiPdfFont,
} from "./docx-pdf-draw.js";
import { embedTrueTypeFontPdf, hasCanvas2dRuntime, parseTrueTypeMetrics } from "./docx-pdf-font.js";
import { embedImageXObject } from "./docx-pdf-images.js";
import {
  emitNonAsciiPdfChunk,
  encodePdfTextRun,
  type PdfExportCtx,
  pdfEscapeAscii,
  pdfHexUtf16Be,
  serializePdfObjects,
  splitMixedRunChunks,
} from "./docx-pdf-text.js";
import { isVerticalTextDirection, pushCellBordersPdf } from "./docx-table-borders.js";
import type { DocxParsedDocument, DocxRunStyle } from "./docx-types.js";

const encoder = new TextEncoder();

export interface DocxPdfExportOptions {
  fontBytes?: Uint8Array;
}

function emitStyledPdfRun(
  cmds: string[],
  run: LayoutLine["runs"][number],
  rx: number,
  y: number,
  ctx: PdfExportCtx,
): void {
  const isLink = Boolean(run.hyperlink);
  const colorHex = isLink ? "#2563eb" : run.style.color;
  drawRunDecorationsPdf(cmds, rx, y, run.width, run.style, isLink, pdfEscapeAscii);
  const [r, g, b] = hexToRgb01(colorHex);
  const asciiFont = selectAsciiPdfFont(run.style);
  const effSize = getEffectiveFontSize(run.style);
  const vy = y + getVertAlignPdfOffset(run.style);
  const display = getRunDisplayText(run.text, run.style);
  let cursorX = rx;
  for (const chunk of splitMixedRunChunks(display, ctx.missingChars)) {
    if (chunk.ascii) {
      cmds.push(
        `BT ${asciiFont} ${effSize.toFixed(1)} Tf ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg 1 0 0 1 ${cursorX.toFixed(2)} ${vy.toFixed(2)} Tm (${pdfEscapeAscii(chunk.text)}) Tj ET`,
      );
    } else {
      emitNonAsciiPdfChunk(cmds, chunk.text, run, cursorX, vy, effSize, colorHex, ctx);
    }
    cursorX += estimateTextWidth(chunk.text, run.style);
  }
}

function emitSimplePdfText(
  cmds: string[],
  raw: string,
  x: number,
  y: number,
  fontSize: number,
  colorHex: string,
  ctx: PdfExportCtx,
): void {
  const [r, g, b] = hexToRgb01(colorHex);
  const style: DocxRunStyle = {
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    fontSize,
    color: colorHex,
    highlight: null,
    fontFamily: "sans-serif",
  };
  let cursorX = x;
  for (const chunk of splitMixedRunChunks(raw, ctx.missingChars)) {
    if (chunk.ascii) {
      cmds.push(
        `BT /F1 ${fontSize.toFixed(1)} Tf ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg 1 0 0 1 ${cursorX.toFixed(2)} ${y.toFixed(2)} Tm (${pdfEscapeAscii(chunk.text)}) Tj ET`,
      );
    } else {
      const synRun = { text: chunk.text, x: 0, width: 0, style };
      emitNonAsciiPdfChunk(cmds, chunk.text, synRun, cursorX, y, fontSize, colorHex, ctx);
    }
    cursorX += estimateTextWidth(chunk.text, style);
  }
}

function drawLineCmds(cmds: string[], line: LayoutLine, pageH: number, ctx: PdfExportCtx): void {
  if (line.listMarker) {
    const fontSize = line.runs[0]?.style.fontSize ?? 11;
    const mx = Math.max(12, line.x - (line.listMarkerOffset ?? 16));
    const my = pageH - line.y - fontSize;
    emitSimplePdfText(cmds, line.listMarker, mx, my, fontSize, "#000000", ctx);
  }
  for (const run of line.runs) {
    emitStyledPdfRun(cmds, run, line.x + run.x, pageH - line.y - run.style.fontSize, ctx);
  }
}

function drawVerticalCellLinesPdf(
  cmds: string[],
  cell: LayoutCell,
  pageH: number,
  ctx: PdfExportCtx,
): void {
  const pad = 6;
  const dir = cell.textDirection;
  const baseLineY = cell.lines[0]?.y ?? cell.y + pad;
  for (const line of cell.lines) {
    const colOffset = line.y - baseLineY;
    for (const run of line.runs) {
      const effSize = getEffectiveFontSize(run.style);
      const [r, g, b] = hexToRgb01(run.hyperlink ? "#2563eb" : run.style.color);
      const tm =
        dir === "btLr"
          ? `0 1 -1 0 ${(cell.x + pad + colOffset + effSize).toFixed(2)} ${(pageH - cell.y - cell.height + pad + run.x).toFixed(2)}`
          : `0 -1 1 0 ${(cell.x + cell.width - pad - colOffset - effSize).toFixed(2)} ${(pageH - cell.y - pad - run.x).toFixed(2)}`;
      const display = getRunDisplayText(run.text, run.style);
      const font = selectAsciiPdfFont(run.style);
      const isAscii = /^[\x20-\x7e]*$/.test(display);
      const body = isAscii
        ? `${font} ${effSize.toFixed(1)} Tf ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg ${tm} Tm (${pdfEscapeAscii(display)}) Tj`
        : `/F2 ${effSize.toFixed(1)} Tf ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg ${tm} Tm ${encodePdfTextRun(display, ctx)}`;
      cmds.push(`BT ${body} ET`);
    }
  }
}

function drawCellCmds(cmds: string[], cell: LayoutCell, pageH: number, ctx: PdfExportCtx): void {
  const y = pageH - cell.y - cell.height;
  if (cell.shading) {
    const [r, g, b] = hexToRgb01(cell.shading);
    cmds.push(
      `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg ${cell.x.toFixed(2)} ${y.toFixed(2)} ${cell.width.toFixed(2)} ${cell.height.toFixed(2)} re f`,
    );
  }
  pushCellBordersPdf(cmds, cell, pageH, hexToRgb01);
  if (isVerticalTextDirection(cell.textDirection)) {
    drawVerticalCellLinesPdf(cmds, cell, pageH, ctx);
  } else {
    for (const line of cell.lines) drawLineCmds(cmds, line, pageH, ctx);
  }
}

function drawShapeCmds(cmds: string[], shape: LayoutShape, pageH: number, ctx: PdfExportCtx): void {
  const y = pageH - shape.y - shape.height;
  if (shape.fill) {
    const [r, g, b] = hexToRgb01(shape.fill);
    cmds.push(
      `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg ${shape.x.toFixed(2)} ${y.toFixed(2)} ${shape.width.toFixed(2)} ${shape.height.toFixed(2)} re f`,
    );
  }
  if (shape.stroke) {
    const [r, g, b] = hexToRgb01(shape.stroke);
    cmds.push(
      `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} RG 1 w ${shape.x.toFixed(2)} ${y.toFixed(2)} ${shape.width.toFixed(2)} ${shape.height.toFixed(2)} re S`,
    );
  }
  if (shape.text) {
    emitSimplePdfText(cmds, shape.text, shape.x + 8, y + shape.height / 2 - 4, 10, "#000000", ctx);
  }
}

function drawHeaderFooterCmds(
  cmds: string[],
  page: DocxLayoutPage,
  doc: DocxParsedDocument,
  totalPages: number,
  ctx: PdfExportCtx,
): void {
  const ps = page.pageSetup ?? doc.pageSetup;
  const pageNo = page.pageIndex + 1;
  const secPageNo = page.sectionPageNumber ?? pageNo;
  const header = resolveHeaderFooterForPage(
    ps.headers ?? doc.headers,
    doc.headerText,
    pageNo,
    totalPages,
    secPageNo,
  );
  const footer = resolveHeaderFooterForPage(
    ps.footers ?? doc.footers,
    doc.footerText,
    pageNo,
    totalPages,
    secPageNo,
  );
  if (header) {
    const hy = page.height - Math.max(16, ps.marginTop * 0.4) - 9;
    emitSimplePdfText(cmds, header, ps.marginLeft, hy, 9, "#6b7280", ctx);
  }
  if (footer) {
    const fy = Math.max(12, ps.marginBottom * 0.5) - 9;
    emitSimplePdfText(cmds, footer, ps.marginLeft, fy, 9, "#6b7280", ctx);
  }
}

function buildPageStream(
  page: DocxLayoutPage,
  doc: DocxParsedDocument,
  totalPages: number,
  imageNames: Map<string, string>,
  ctx: PdfExportCtx,
): string {
  const cmds: string[] = [];
  drawHeaderFooterCmds(cmds, page, doc, totalPages, ctx);
  for (const cell of page.cells) drawCellCmds(cmds, cell, page.height, ctx);
  for (const shape of page.shapes) drawShapeCmds(cmds, shape, page.height, ctx);
  for (const ch of page.charts ?? []) {
    drawChartCmdsPdf(cmds, ch, page.height, (raw) => encodePdfTextRun(raw, ctx));
  }
  for (const img of page.images) {
    const y = page.height - img.y - img.height;
    const name = imageNames.get(img.mediaPath);
    if (!name) {
      drawMissingImagePdfPlaceholder(
        cmds,
        img.x,
        y,
        img.width,
        img.height,
        img.mediaPath,
        pdfEscapeAscii,
      );
      continue;
    }
    cmds.push(
      `q ${img.width.toFixed(2)} 0 0 ${img.height.toFixed(2)} ${img.x.toFixed(2)} ${y.toFixed(2)} cm /${name} Do Q`,
    );
  }
  if (page.footnoteDividerY !== undefined) {
    const ps = page.pageSetup ?? doc.pageSetup;
    const dy = page.height - page.footnoteDividerY;
    cmds.push(
      `0.58 0.64 0.72 RG 0.75 w ${ps.marginLeft.toFixed(2)} ${dy.toFixed(2)} m ${(ps.marginLeft + 140).toFixed(2)} ${dy.toFixed(2)} l S`,
    );
  }
  for (const line of page.lines) drawLineCmds(cmds, line, page.height, ctx);
  return cmds.join("\n");
}

function pushUniqueDocWarning(doc: DocxParsedDocument, msg: string): void {
  if (!doc.warnings) doc.warnings = [];
  if (!doc.warnings.includes(msg)) doc.warnings.push(msg);
}

async function collectEmbeddedImages(
  pages: DocxLayoutPage[],
  doc: DocxParsedDocument,
  addStreamObj: (dict: string, data: Uint8Array) => number,
): Promise<Map<string, { name: string; objId: number }>> {
  const imageObjMap = new Map<string, { name: string; objId: number }>();
  const seen = new Set<string>();
  let imgCounter = 1;
  for (const img of pages.flatMap((p) => p.images)) {
    if (seen.has(img.mediaPath)) continue;
    seen.add(img.mediaPath);
    const raw = doc.media.get(img.mediaPath);
    const objId = raw ? await embedImageXObject(raw, addStreamObj) : null;
    if (objId !== null) imageObjMap.set(img.mediaPath, { name: `Im${imgCounter++}`, objId });
    else pushUniqueDocWarning(doc, `PDF export skipped unembeddable image: ${img.mediaPath}`);
  }
  return imageObjMap;
}

function buildFallbackCjkFont(addTextObj: (content: string) => number): Uint8Array {
  const descId = addTextObj(
    "<< /Type /FontDescriptor /FontName /HYGoThic-Medium /Flags 4 /FontBBox [-60 -200 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 750 /StemV 80 >>",
  );
  const cidId = addTextObj(
    `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HYGoThic-Medium /CIDSystemInfo << /Registry (Adobe) /Ordering (Korea1) /Supplement 2 >> /FontDescriptor ${descId} 0 R /DW 1000 >>`,
  );
  return encoder.encode(
    `<< /Type /Font /Subtype /Type0 /BaseFont /HYGoThic-Medium /Encoding /UniKS-UTF16-H /DescendantFonts [${cidId} 0 R] >>`,
  );
}

function buildPageObjectForExport(
  page: DocxLayoutPage,
  doc: DocxParsedDocument,
  totalPages: number,
  fontRefs: string,
  imageObjMap: Map<string, { name: string; objId: number }>,
  ctx: PdfExportCtx,
  addTextObj: (content: string) => number,
): number {
  ctx.pageXObjects = [];
  const pageImgNames = new Map<string, string>();
  const xRefs: string[] = [];
  for (const img of page.images) {
    const entry = imageObjMap.get(img.mediaPath);
    if (entry && !pageImgNames.has(img.mediaPath)) {
      pageImgNames.set(img.mediaPath, entry.name);
      xRefs.push(`/${entry.name} ${entry.objId} 0 R`);
    }
  }
  const streamBytes = encoder.encode(buildPageStream(page, doc, totalPages, pageImgNames, ctx));
  const contentId = ctx.addStreamObj(`<< /Length ${streamBytes.byteLength} >>`, streamBytes);
  const annotIds = page.links
    .filter((l) => Boolean(l.uri))
    .map((l) =>
      addTextObj(
        `<< /Type /Annot /Subtype /Link /Rect [${(l.rect.left * page.width).toFixed(2)} ${(page.height - (l.rect.top + l.rect.height) * page.height).toFixed(2)} ${((l.rect.left + l.rect.width) * page.width).toFixed(2)} ${(page.height - l.rect.top * page.height).toFixed(2)}] /Border [0 0 0] /A << /S /URI /URI (${pdfEscapeAscii(l.uri ?? "")}) >> >>`,
      ),
    );
  const allX = [...xRefs, ...ctx.pageXObjects];
  const xObj = allX.length > 0 ? ` /XObject << ${allX.join(" ")} >>` : "";
  const annots =
    annotIds.length > 0 ? ` /Annots [${annotIds.map((id) => `${id} 0 R`).join(" ")}]` : "";
  return addTextObj(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.width.toFixed(2)} ${page.height.toFixed(2)}] /Resources << /Font << ${fontRefs} >>${xObj} >> /Contents ${contentId} 0 R${annots} >>`,
  );
}

export async function exportDocxLayoutToPdf(
  pages: DocxLayoutPage[],
  doc: DocxParsedDocument,
  options?: DocxPdfExportOptions,
): Promise<Uint8Array> {
  const objects: Uint8Array[] = [];
  const addTextObj = (content: string): number => {
    objects.push(encoder.encode(content));
    return objects.length;
  };
  const addStreamObj = (dict: string, data: Uint8Array): number => {
    const head = encoder.encode(`${dict}\nstream\n`);
    const tail = encoder.encode("\nendstream");
    const combined = new Uint8Array(head.byteLength + data.byteLength + tail.byteLength);
    combined.set(head, 0);
    combined.set(data, head.byteLength);
    combined.set(tail, head.byteLength + data.byteLength);
    objects.push(combined);
    return objects.length;
  };
  addTextObj("");
  addTextObj("");
  const f1Id = addTextObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const f1BId = addTextObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>");
  const f1IId = addTextObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique >>");
  const f1BIId = addTextObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-BoldOblique >>");
  const ttf = options?.fontBytes ? parseTrueTypeMetrics(options.fontBytes) : null;
  const ctx: PdfExportCtx = {
    ttf,
    gidToUnicode: new Map(),
    missingChars: new Set(),
    useCanvasRaster: !ttf && hasCanvas2dRuntime(),
    rasterCounter: 1,
    pageXObjects: [],
    addStreamObj,
  };
  const f2PlaceholderIdx = addTextObj("") - 1;
  const f2Id = f2PlaceholderIdx + 1;
  const fontRefs = `/F1 ${f1Id} 0 R /F1B ${f1BId} 0 R /F1I ${f1IId} 0 R /F1BI ${f1BIId} 0 R /F2 ${f2Id} 0 R`;
  const imageObjMap = await collectEmbeddedImages(pages, doc, addStreamObj);
  const pageIds = pages.map((page) =>
    buildPageObjectForExport(page, doc, pages.length, fontRefs, imageObjMap, ctx, addTextObj),
  );
  if (ttf) {
    const embeddedId = embedTrueTypeFontPdf(
      ttf,
      ctx.gidToUnicode,
      addTextObj,
      addStreamObj,
      encoder,
    );
    objects[f2PlaceholderIdx] = objects[embeddedId - 1] ?? new Uint8Array(0);
  } else {
    if (!ctx.useCanvasRaster) {
      pushUniqueDocWarning(doc, "PDF export: no embedded CJK font available for non-ASCII text.");
    }
    objects[f2PlaceholderIdx] = buildFallbackCjkFont(addTextObj);
  }
  if (ctx.missingChars.size > 0) {
    pushUniqueDocWarning(
      doc,
      `PDF export: unrenderable character(s) substituted: ${[...ctx.missingChars].slice(0, 12).join("")}`,
    );
  }
  const infoObjId = addTextObj(
    `<< /Title ${pdfHexUtf16Be(doc.title, true)} /Producer (Vellum DOCX) >>`,
  );
  objects[0] = encoder.encode("<< /Type /Catalog /Pages 2 0 R >>");
  objects[1] = encoder.encode(
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`,
  );
  return serializePdfObjects(objects, infoObjId, encoder);
}
