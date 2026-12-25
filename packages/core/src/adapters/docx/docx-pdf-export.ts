import { resolveHeaderFooterForPage } from "./docx-header-footer.js";
import {
  type DocxLayoutPage,
  estimateTextWidth,
  type LayoutCell,
  type LayoutLine,
  type LayoutShape,
} from "./docx-layout.js";
import {
  drawChartCmdsPdf,
  drawMissingImagePdfPlaceholder,
  drawRunDecorationsPdf,
  hexToRgb01,
  selectAsciiPdfFont,
} from "./docx-pdf-draw.js";
import { embedImageXObject } from "./docx-pdf-images.js";
import type { DocxParsedDocument } from "./docx-types.js";

const encoder = new TextEncoder();

function isSupportedPdfCodePoint(cp: number): boolean {
  return (
    (cp >= 0x20 && cp <= 0x7e) ||
    (cp >= 0xa0 && cp <= 0xff) ||
    (cp >= 0x0370 && cp <= 0x03ff) ||
    (cp >= 0x1100 && cp <= 0x11ff) ||
    (cp >= 0x2000 && cp <= 0x206f) ||
    (cp >= 0x2150 && cp <= 0x21ff) ||
    (cp >= 0x2200 && cp <= 0x22ff) ||
    (cp >= 0x2460 && cp <= 0x26ff) ||
    (cp >= 0x3000 && cp <= 0x303f) ||
    (cp >= 0x3130 && cp <= 0x318f) ||
    (cp >= 0x3300 && cp <= 0x33ff) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xff00 && cp <= 0xffef)
  );
}

function pdfEscapeAscii(input: string): string {
  let out = "";
  for (const ch of input) {
    if (ch === "\\" || ch === "(" || ch === ")") out += `\\${ch}`;
    else out += ch;
  }
  return out;
}

function pdfHexUtf16Be(input: string, withBom: boolean): string {
  let hex = withBom ? "FEFF" : "";
  for (let i = 0; i < input.length; i++) {
    hex += input.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return `<${hex}>`;
}

function sanitizePdfText(raw: string): string {
  const clean = raw.replaceAll("\t", "    ").replace(/[\r\n]/g, "");
  let out = "";
  for (const ch of clean) {
    const cp = ch.codePointAt(0) ?? 0;
    out += isSupportedPdfCodePoint(cp) ? ch : "?";
  }
  return out;
}

function encodePdfTextRun(raw: string): { font: "/F1" | "/F2"; literal: string } {
  const clean = sanitizePdfText(raw);
  let asciiOnly = true;
  for (const ch of clean) {
    if ((ch.codePointAt(0) ?? 0) > 0x7e) {
      asciiOnly = false;
      break;
    }
  }
  if (asciiOnly) {
    return { font: "/F1", literal: `(${pdfEscapeAscii(clean)})` };
  }
  return { font: "/F2", literal: pdfHexUtf16Be(clean, false) };
}

function splitMixedRunChunks(raw: string): Array<{ text: string; ascii: boolean }> {
  const clean = sanitizePdfText(raw);
  const chunks: Array<{ text: string; ascii: boolean }> = [];
  for (const ch of clean) {
    const ascii = (ch.codePointAt(0) ?? 0) <= 0x7e;
    const prev = chunks.at(-1);
    if (prev && prev.ascii === ascii) prev.text += ch;
    else chunks.push({ text: ch, ascii });
  }
  return chunks;
}

function emitStyledPdfRun(
  cmds: string[],
  run: LayoutLine["runs"][number],
  rx: number,
  y: number,
): void {
  const isLink = Boolean(run.hyperlink);
  drawRunDecorationsPdf(cmds, rx, y, run.width, run.style, isLink, pdfEscapeAscii);
  const [r, g, b] = hexToRgb01(isLink ? "#2563eb" : run.style.color);
  const asciiFont = selectAsciiPdfFont(run.style);
  let cursorX = rx;
  for (const chunk of splitMixedRunChunks(run.text)) {
    const font = chunk.ascii ? asciiFont : "/F2";
    const literal = chunk.ascii
      ? `(${pdfEscapeAscii(chunk.text)})`
      : pdfHexUtf16Be(chunk.text, false);
    const boldCjk = !chunk.ascii && run.style.bold;
    cmds.push(
      `BT ${font} ${run.style.fontSize.toFixed(1)} Tf ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg ${boldCjk ? "2 Tr 0.35 w " : ""}1 0 0 1 ${cursorX.toFixed(2)} ${y.toFixed(2)} Tm ${literal} Tj${boldCjk ? " 0 Tr" : ""} ET`,
    );
    cursorX += estimateTextWidth(chunk.text, run.style);
  }
}

function drawLineCmds(cmds: string[], line: LayoutLine, pageH: number): void {
  if (line.listMarker) {
    const marker = encodePdfTextRun(line.listMarker);
    const fontSize = line.runs[0]?.style.fontSize ?? 11;
    const mx = Math.max(12, line.x - (line.listMarkerOffset ?? 16));
    const my = pageH - line.y - fontSize;
    cmds.push(
      `BT ${marker.font} ${fontSize.toFixed(1)} Tf 0.000 0.000 0.000 rg 1 0 0 1 ${mx.toFixed(2)} ${my.toFixed(2)} Tm ${marker.literal} Tj ET`,
    );
  }
  for (const run of line.runs) {
    emitStyledPdfRun(cmds, run, line.x + run.x, pageH - line.y - run.style.fontSize);
  }
}

function drawCellCmds(cmds: string[], cell: LayoutCell, pageH: number): void {
  const y = pageH - cell.y - cell.height;
  if (cell.shading) {
    const [r, g, b] = hexToRgb01(cell.shading);
    cmds.push(
      `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg ${cell.x.toFixed(2)} ${y.toFixed(2)} ${cell.width.toFixed(2)} ${cell.height.toFixed(2)} re f`,
    );
  }
  cmds.push(
    `0.796 0.835 0.882 RG 0.75 w ${cell.x.toFixed(2)} ${y.toFixed(2)} ${cell.width.toFixed(2)} ${cell.height.toFixed(2)} re S`,
  );
  for (const line of cell.lines) drawLineCmds(cmds, line, pageH);
}

function drawShapeCmds(cmds: string[], shape: LayoutShape, pageH: number): void {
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
    const encoded = encodePdfTextRun(shape.text);
    cmds.push(
      `BT ${encoded.font} 10 Tf 0 0 0 rg 1 0 0 1 ${(shape.x + 8).toFixed(2)} ${(y + shape.height / 2 - 4).toFixed(2)} Tm ${encoded.literal} Tj ET`,
    );
  }
}

function drawHeaderFooterCmds(
  cmds: string[],
  page: DocxLayoutPage,
  doc: DocxParsedDocument,
  totalPages: number,
): void {
  const ps = page.pageSetup ?? doc.pageSetup;
  const pageNo = page.pageIndex + 1;
  const header = resolveHeaderFooterForPage(doc.headers, doc.headerText, pageNo, totalPages);
  const footer = resolveHeaderFooterForPage(doc.footers, doc.footerText, pageNo, totalPages);
  if (header) {
    const encoded = encodePdfTextRun(header);
    const hy = page.height - Math.max(16, ps.marginTop * 0.4) - 9;
    cmds.push(
      `BT ${encoded.font} 9 Tf 0.420 0.447 0.502 rg 1 0 0 1 ${ps.marginLeft.toFixed(2)} ${hy.toFixed(2)} Tm ${encoded.literal} Tj ET`,
    );
  }
  if (footer) {
    const encoded = encodePdfTextRun(footer);
    const fy = Math.max(12, ps.marginBottom * 0.5) - 9;
    cmds.push(
      `BT ${encoded.font} 9 Tf 0.420 0.447 0.502 rg 1 0 0 1 ${ps.marginLeft.toFixed(2)} ${fy.toFixed(2)} Tm ${encoded.literal} Tj ET`,
    );
  }
}

function buildPageStream(
  page: DocxLayoutPage,
  doc: DocxParsedDocument,
  totalPages: number,
  imageNames: Map<string, string>,
): string {
  const cmds: string[] = [];
  drawHeaderFooterCmds(cmds, page, doc, totalPages);
  for (const cell of page.cells) drawCellCmds(cmds, cell, page.height);
  for (const shape of page.shapes) drawShapeCmds(cmds, shape, page.height);
  for (const ch of page.charts ?? []) drawChartCmdsPdf(cmds, ch, page.height, encodePdfTextRun);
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
  for (const line of page.lines) drawLineCmds(cmds, line, page.height);
  return cmds.join("\n");
}

function serializePdfObjects(objects: Uint8Array[], infoObjId: number): Uint8Array {
  const parts: Uint8Array[] = [encoder.encode("%PDF-1.4\n")];
  let byteLen = parts[0]?.byteLength ?? 0;
  const offsets: number[] = [0];

  for (let i = 0; i < objects.length; i++) {
    offsets.push(byteLen);
    const prefix = encoder.encode(`${i + 1} 0 obj\n`);
    const objBytes = objects[i] ?? new Uint8Array(0);
    const suffix = encoder.encode("\nendobj\n");
    parts.push(prefix, objBytes, suffix);
    byteLen += prefix.byteLength + objBytes.byteLength + suffix.byteLength;
  }

  const xrefOffset = byteLen;
  let xref = `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${offsets.length} /Root 1 0 R /Info ${infoObjId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  const tail = encoder.encode(xref + trailer);
  parts.push(tail);
  byteLen += tail.byteLength;

  const out = new Uint8Array(byteLen);
  let cursor = 0;
  for (const part of parts) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }
  return out;
}

function buildPageObject(
  page: DocxLayoutPage,
  doc: DocxParsedDocument,
  totalPages: number,
  fontRefs: string,
  imageObjMap: Map<string, { name: string; objId: number }>,
  addTextObj: (content: string) => number,
  addStreamObj: (dict: string, data: Uint8Array) => number,
): number {
  const pageImgNames = new Map<string, string>();
  const xObjectRefs: string[] = [];
  for (const img of page.images) {
    const entry = imageObjMap.get(img.mediaPath);
    if (entry && !pageImgNames.has(img.mediaPath)) {
      pageImgNames.set(img.mediaPath, entry.name);
      xObjectRefs.push(`/${entry.name} ${entry.objId} 0 R`);
    }
  }
  const streamBytes = encoder.encode(buildPageStream(page, doc, totalPages, pageImgNames));
  const contentId = addStreamObj(`<< /Length ${streamBytes.byteLength} >>`, streamBytes);
  const annotIds: number[] = [];
  for (const link of page.links) {
    if (!link.uri) continue;
    const x1 = link.rect.left * page.width;
    const x2 = (link.rect.left + link.rect.width) * page.width;
    const y1 = page.height - (link.rect.top + link.rect.height) * page.height;
    const y2 = page.height - link.rect.top * page.height;
    annotIds.push(
      addTextObj(
        `<< /Type /Annot /Subtype /Link /Rect [${x1.toFixed(2)} ${y1.toFixed(2)} ${x2.toFixed(2)} ${y2.toFixed(2)}] /Border [0 0 0] /A << /S /URI /URI (${pdfEscapeAscii(link.uri)}) >> >>`,
      ),
    );
  }
  const xObjEntry = xObjectRefs.length > 0 ? ` /XObject << ${xObjectRefs.join(" ")} >>` : "";
  const annotsEntry =
    annotIds.length > 0 ? ` /Annots [${annotIds.map((id) => `${id} 0 R`).join(" ")}]` : "";
  return addTextObj(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.width.toFixed(2)} ${page.height.toFixed(2)}] /Resources << /Font << ${fontRefs} >>${xObjEntry} >> /Contents ${contentId} 0 R${annotsEntry} >>`,
  );
}

function recordUnembeddableImageWarning(doc: DocxParsedDocument, mediaPath: string): void {
  if (!doc.warnings) doc.warnings = [];
  const msg = `PDF export skipped unembeddable image: ${mediaPath}`;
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
    else recordUnembeddableImageWarning(doc, img.mediaPath);
  }
  return imageObjMap;
}

export async function exportDocxLayoutToPdf(
  pages: DocxLayoutPage[],
  doc: DocxParsedDocument,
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
  const descId = addTextObj(
    "<< /Type /FontDescriptor /FontName /HYGoThic-Medium /Flags 4 /FontBBox [-60 -200 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 750 /StemV 80 >>",
  );
  const cidId = addTextObj(
    `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HYGoThic-Medium /CIDSystemInfo << /Registry (Adobe) /Ordering (Korea1) /Supplement 2 >> /FontDescriptor ${descId} 0 R /DW 1000 >>`,
  );
  const f2Id = addTextObj(
    `<< /Type /Font /Subtype /Type0 /BaseFont /HYGoThic-Medium /Encoding /UniKS-UTF16-H /DescendantFonts [${cidId} 0 R] >>`,
  );
  const fontRefs = `/F1 ${f1Id} 0 R /F1B ${f1BId} 0 R /F1I ${f1IId} 0 R /F1BI ${f1BIId} 0 R /F2 ${f2Id} 0 R`;

  const imageObjMap = await collectEmbeddedImages(pages, doc, addStreamObj);
  const pageIds = pages.map((page) =>
    buildPageObject(page, doc, pages.length, fontRefs, imageObjMap, addTextObj, addStreamObj),
  );
  const infoObjId = addTextObj(
    `<< /Title ${pdfHexUtf16Be(doc.title, true)} /Producer (Vellum DOCX) >>`,
  );
  objects[0] = encoder.encode("<< /Type /Catalog /Pages 2 0 R >>");
  objects[1] = encoder.encode(
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`,
  );
  return serializePdfObjects(objects, infoObjId);
}
