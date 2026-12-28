import { resolveHeaderFooterForPage } from "./docx-header-footer.js";
import type { DocxLayoutPage, LayoutCell, LayoutLine, LayoutShape } from "./docx-layout.js";
import { getEffectiveFontSize, getVertAlignPdfOffset } from "./docx-metrics.js";
import {
  clipShapePdf,
  drawChartCmdsPdf,
  drawShapePathPdf,
  hexToRgb01,
  openShapePdf,
  type PdfImageLayer,
  pushColumnRulesPdf,
  pushEachClipped,
  pushFootnoteDividerPdf,
  pushImagePdf,
  pushImagesPdf,
  pushPageBackgroundPdf,
  pushParagraphBoxesPdf,
  pushPdfRunText,
  pushUniqueDocWarning,
} from "./docx-pdf-draw.js";
import { embedTrueTypeFontPdf, hasCanvas2dRuntime, parseTrueTypeMetrics } from "./docx-pdf-font.js";
import {
  collectEmbeddedImages,
  drawRunDecorationsPdf,
  pushLineNumbersPdf,
  pushRunBoxPdf,
} from "./docx-pdf-images.js";
import {
  buildFallbackCjkFontPdf,
  emitMixedPdfText,
  emitSimplePdfText,
  encodePdfTextRun,
  type PdfExportCtx,
  pdfEscapeAscii,
  pdfHexUtf16Be,
  serializePdfObjects,
} from "./docx-pdf-text.js";
import { isVerticalTextDirection, pushCellBordersPdf } from "./docx-table-borders.js";
import type { DocxParsedDocument } from "./docx-types.js";

const encoder = new TextEncoder();

export interface DocxPdfExportOptions {
  fontBytes?: Uint8Array;
  /** Maximum cumulative decoded image bytes allowed for this export (#1709). */
  maxTotalImageDecodedBytes?: number;
  /**
   * Opt-in: export external hyperlinks as plain text without emitting PDF `/URI` link
   * annotations (#1254). Default `false` preserves default output and source DOCX.
   * Display text, line wrapping, and page layout are preserved.
   *
   * Note: URLs written literally inside the visible display text itself remain visible.
   */
  flattenExternalLinks?: boolean;
}

function emitStyledPdfRun(
  cmds: string[],
  run: LayoutLine["runs"][number],
  rx: number,
  y: number,
  ctx: PdfExportCtx,
): number {
  const isLink = Boolean(run.hyperlink) && !ctx.flattenExternalLinks;
  const colorHex = isLink ? "#2563eb" : run.style.color;
  const effSize = getEffectiveFontSize(run.style);
  const vy = y + getVertAlignPdfOffset(run.style);
  const runCmds: string[] = [];
  const actualWidth = pushPdfRunText(
    runCmds,
    run,
    rx,
    vy,
    effSize,
    (own, text, piece, tx, ty, size) =>
      emitMixedPdfText(own, text, piece, tx, ty, size, colorHex, ctx),
  );
  const width = Math.max(run.width, actualWidth);
  pushRunBoxPdf(cmds, rx, y, width, effSize, run.style, ctx);
  drawRunDecorationsPdf(cmds, rx, y, width, run.style, isLink);
  cmds.push(...runCmds);
  return actualWidth;
}

/** A chart label, written as body text is so that Korean shows and can be found. */
function writeChartText(
  cmds: string[],
  text: string,
  look: { size: number; bold: boolean; color: string },
  ctx: PdfExportCtx,
): void {
  emitSimplePdfText(cmds, text, 0, 0, look.size, look.color, ctx, look.bold);
}

function drawLineCmds(cmds: string[], line: LayoutLine, pageH: number, ctx: PdfExportCtx): void {
  if (line.listMarker) {
    const fontSize = line.runs[0]?.style.fontSize ?? 11;
    const mx = Math.max(12, line.x - (line.listMarkerOffset ?? 16));
    const my = pageH - line.y - fontSize;
    emitSimplePdfText(cmds, line.listMarker, mx, my, fontSize, "#000000", ctx);
  }
  let prevLayoutEndX: number | undefined;
  let prevPdfEndX: number | undefined;
  for (const run of line.runs) {
    const layoutRx = line.x + run.x;
    const rx =
      prevLayoutEndX !== undefined &&
      prevPdfEndX !== undefined &&
      Math.abs(layoutRx - prevLayoutEndX) < 0.05
        ? Math.max(layoutRx, prevPdfEndX)
        : layoutRx;
    const drawnW = emitStyledPdfRun(cmds, run, rx, pageH - line.y - run.style.fontSize, ctx);
    prevLayoutEndX = layoutRx + run.width;
    prevPdfEndX = rx + drawnW;
  }
}

function drawVerticalCellLinesPdf(
  cmds: string[],
  cell: LayoutCell,
  pageH: number,
  ctx: PdfExportCtx,
): void {
  const pad = 6;
  const up = cell.textDirection === "btLr";
  const baseLineY = cell.lines[0]?.y ?? cell.y + pad;
  for (const line of cell.lines) {
    const colOffset = line.y - baseLineY;
    for (const run of line.runs) {
      const effSize = getEffectiveFontSize(run.style);
      // `acrossShift` moves the columns the way they stack, as the screen does (#3438).
      const { acrossShift = 0 } = cell as LayoutCell & { acrossShift?: number };
      const across = pad + colOffset + effSize + acrossShift;
      const x = up ? cell.x + across : cell.x + cell.width - across;
      const y = up ? pageH - cell.y - cell.height + pad : pageH - cell.y - pad;
      // A turned frame, so Korean is drawn and made searchable as in upright lines (#2195). The
      // slight lean gives the invisible search text a width, without which PDFium drops it.
      const turn = up ? "0 1 -1 0" : "0 -1 1 0";
      cmds.push(`q ${turn} ${x.toFixed(2)} ${y.toFixed(2)} cm 1 0.01 0 1 0 0 cm`);
      emitStyledPdfRun(cmds, run, run.x, 0, ctx);
      cmds.push("Q");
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
  const vertical = isVerticalTextDirection(cell.textDirection);
  // As on screen: vertical text never leaves its cell (#3490), and neither does text that
  // outgrows an exactly tall row (#2846).
  const clip = vertical || cell.clipContent;
  if (clip)
    cmds.push(
      `q ${cell.x.toFixed(2)} ${y.toFixed(2)} ${cell.width.toFixed(2)} ${cell.height.toFixed(2)} re W n`,
    );
  if (vertical) drawVerticalCellLinesPdf(cmds, cell, pageH, ctx);
  else for (const line of cell.lines) drawLineCmds(cmds, line, pageH, ctx);
  if (clip) cmds.push("Q");
}

function drawShapeCmds(cmds: string[], shape: LayoutShape, pageH: number, ctx: PdfExportCtx): void {
  drawShapePathPdf(cmds, shape, pageH);
  openShapePdf(cmds, shape, pageH);
  if (shape.lines) {
    // A text box's own lines and tables, not the one-line fallback (#3414).
    clipShapePdf(cmds, shape, pageH);
    for (const cell of shape.cells ?? []) drawCellCmds(cmds, cell, pageH, ctx);
    for (const line of shape.lines) drawLineCmds(cmds, line, pageH, ctx);
  } else if (shape.text) {
    const y = pageH - shape.y - shape.height / 2 - 4;
    emitSimplePdfText(cmds, shape.text, shape.x + 8, y, 10, "#000000", ctx);
  }
  cmds.push("Q");
}

function drawHeaderFooterCmds(
  cmds: string[],
  page: DocxLayoutPage,
  doc: DocxParsedDocument,
  totalPages: number,
  ctx: PdfExportCtx,
): void {
  // Placed header and footer lines are drawn with the body's lines, over their pictures (#2511).
  if (page.headerFooter?.length) return;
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
  pushPageBackgroundPdf(cmds, doc.pageBackground, page, page.pageSetup ?? doc.pageSetup);
  drawHeaderFooterCmds(cmds, page, doc, totalPages, ctx);
  const draw = (lines: readonly LayoutLine[]) => {
    for (const line of lines) drawLineCmds(cmds, line, page.height, ctx);
  };
  const paint = (layer: PdfImageLayer) =>
    pushImagesPdf(cmds, page.images, page.height, imageNames, layer, pdfEscapeAscii, ctx);
  const shapes = (behind: boolean) =>
    pushEachClipped(
      cmds,
      page.shapes.filter((shape) => Boolean(shape.behind) === behind),
      page.height,
      (shape) => {
        if (shape.picture)
          pushImagePdf(cmds, shape.picture, page.height, imageNames, pdfEscapeAscii, ctx);
        else drawShapeCmds(cmds, shape, page.height, ctx);
      },
    );
  paint("under"); // The screen's order: header pictures, shading, lines, then behind (#2511).
  pushParagraphBoxesPdf(cmds, page.paraBoxes, page.height, true);
  draw(page.headerFooter ?? []);
  paint("behind");
  pushParagraphBoxesPdf(cmds, page.paraBoxes, page.height);
  shapes(true);
  pushColumnRulesPdf(cmds, page.columnRules, page.height);
  for (const cell of page.cells) drawCellCmds(cmds, cell, page.height, ctx);
  const note = (msg: string) => pushUniqueDocWarning(doc, msg);
  pushEachClipped(cmds, page.charts ?? [], page.height, (ch) =>
    drawChartCmdsPdf(
      cmds,
      ch,
      page.height,
      (raw) => encodePdfTextRun(raw, ctx),
      note,
      (own, raw, look) => writeChartText(own, raw, look, ctx),
    ),
  );
  pushFootnoteDividerPdf(cmds, page, page.pageSetup ?? doc.pageSetup);
  draw(page.lines);
  shapes(false);
  pushLineNumbersPdf(cmds, page, page.pageSetup ?? doc.pageSetup, ctx);
  paint("front");
  return cmds.join("\n");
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
  const pageImgNames = new Map<string, string>();
  const xRefs: string[] = [];
  for (const img of page.images) {
    const entry = imageObjMap.get(img.mediaPath);
    if (entry && !pageImgNames.has(img.mediaPath)) {
      pageImgNames.set(img.mediaPath, entry.name);
      xRefs.push(`/${entry.name} ${entry.objId} 0 R`);
    }
  }
  ctx.pageXObjects = [...xRefs];
  const streamBytes = encoder.encode(buildPageStream(page, doc, totalPages, pageImgNames, ctx));
  const contentId = ctx.addStreamObj(`<< /Length ${streamBytes.byteLength} >>`, streamBytes);
  const annotIds = ctx.flattenExternalLinks
    ? []
    : page.links
        .filter((l) => Boolean(l.uri))
        .map((l) =>
          addTextObj(
            `<< /Type /Annot /Subtype /Link /Rect [${(l.rect.left * page.width).toFixed(2)} ${(page.height - (l.rect.top + l.rect.height) * page.height).toFixed(2)} ${((l.rect.left + l.rect.width) * page.width).toFixed(2)} ${(page.height - l.rect.top * page.height).toFixed(2)}] /Border [0 0 0] /A << /S /URI /URI (${pdfEscapeAscii(l.uri ?? "")}) >> >>`,
          ),
        );
  const allX = ctx.pageXObjects;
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
  let warnedMissing = false;
  const ctx: PdfExportCtx = {
    ttf,
    gidToUnicode: new Map(),
    missingChars: new Set(),
    useCanvasRaster: !ttf && hasCanvas2dRuntime(),
    rasterCounter: 1,
    pageXObjects: [],
    addStreamObj,
    flattenExternalLinks: Boolean(options?.flattenExternalLinks),
    onBeforeSubstitute: () => {
      if (warnedMissing) return;
      warnedMissing = true;
      pushUniqueDocWarning(
        doc,
        "PDF export: unrenderable character(s) will be substituted with '?'.",
      );
    },
  };
  const f2PlaceholderIdx = addTextObj("") - 1;
  const f2Id = f2PlaceholderIdx + 1;
  const fontRefs = `/F1 ${f1Id} 0 R /F1B ${f1BId} 0 R /F1I ${f1IId} 0 R /F1BI ${f1BIId} 0 R /F2 ${f2Id} 0 R`;
  const imageObjMap = await collectEmbeddedImages(
    pages,
    doc,
    addStreamObj,
    pushUniqueDocWarning,
    options?.maxTotalImageDecodedBytes,
  );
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
    objects[f2PlaceholderIdx] = buildFallbackCjkFontPdf(addTextObj, encoder, ctx.useCanvasRaster);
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
