import type { DocxLayoutPage, LayoutCell, LayoutLine, LayoutShape } from "./docx-layout.js";
import type { DocxParsedDocument } from "./docx-types.js";

const encoder = new TextEncoder();

function hexToRgb01(hex?: string): [number, number, number] {
  const clean = (hex ?? "#000000").replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return [0, 0, 0];
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  return [r, g, b];
}

function pdfEscapeAscii(input: string): string {
  let out = "";
  for (const ch of input) {
    const code = ch.charCodeAt(0);
    if (ch === "\\" || ch === "(" || ch === ")") out += `\\${ch}`;
    else if (code >= 0x20 && code <= 0x7e) out += ch;
    else out += "?";
  }
  return out;
}

function pdfHexUtf16Be(input: string): string {
  let hex = "FEFF";
  for (let i = 0; i < input.length; i++) {
    hex += input.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return `<${hex}>`;
}

function drawLineCmds(cmds: string[], line: LayoutLine, pageH: number): void {
  for (const run of line.runs) {
    const x = line.x + run.x;
    const y = pageH - line.y - run.style.fontSize;
    const [r, g, b] = hexToRgb01(run.hyperlink ? "#2563eb" : run.style.color);
    cmds.push(
      `BT /F1 ${run.style.fontSize.toFixed(1)} Tf ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg 1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm (${pdfEscapeAscii(run.text)}) Tj ET`,
    );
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
    cmds.push(
      `BT /F1 10 Tf 0 0 0 rg 1 0 0 1 ${(shape.x + 8).toFixed(2)} ${(y + shape.height / 2 - 4).toFixed(2)} Tm (${pdfEscapeAscii(shape.text)}) Tj ET`,
    );
  }
}

function buildPageStream(page: DocxLayoutPage): string {
  const cmds: string[] = [];
  for (const cell of page.cells) drawCellCmds(cmds, cell, page.height);
  for (const shape of page.shapes) drawShapeCmds(cmds, shape, page.height);
  if (page.footnoteDividerY !== undefined) {
    const dy = page.height - page.footnoteDividerY;
    cmds.push(`0.58 0.64 0.72 RG 0.75 w 54 ${dy.toFixed(2)} m 194 ${dy.toFixed(2)} l S`);
  }
  for (const line of page.lines) drawLineCmds(cmds, line, page.height);
  return cmds.join("\n");
}

function serializePdfObjects(objects: string[], infoObjId: number): Uint8Array {
  let body = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(encoder.encode(body).byteLength);
    body += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefOffset = encoder.encode(body).byteLength;
  let xref = `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${offsets.length} /Root 1 0 R /Info ${infoObjId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return encoder.encode(body + xref + trailer);
}

export function exportDocxLayoutToPdf(
  pages: DocxLayoutPage[],
  doc: DocxParsedDocument,
): Uint8Array {
  const objects: string[] = [];
  const addObject = (content: string): number => {
    objects.push(content);
    return objects.length;
  };

  // Reserve 1=Catalog, 2=Pages, 3=Font
  addObject("");
  addObject("");
  const fontObjId = addObject("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const pageIds: number[] = [];

  for (const page of pages) {
    const stream = buildPageStream(page);
    const streamLen = encoder.encode(stream).byteLength;
    const contentId = addObject(`<< /Length ${streamLen} >>\nstream\n${stream}\nendstream`);
    const annotIds: number[] = [];
    for (const link of page.links) {
      if (!link.uri) continue;
      const x1 = link.rect.left * page.width;
      const x2 = (link.rect.left + link.rect.width) * page.width;
      const y1 = page.height - (link.rect.top + link.rect.height) * page.height;
      const y2 = page.height - link.rect.top * page.height;
      annotIds.push(
        addObject(
          `<< /Type /Annot /Subtype /Link /Rect [${x1.toFixed(2)} ${y1.toFixed(2)} ${x2.toFixed(2)} ${y2.toFixed(2)}] /Border [0 0 0] /A << /S /URI /URI (${pdfEscapeAscii(link.uri)}) >> >>`,
        ),
      );
    }
    const annotsEntry =
      annotIds.length > 0 ? ` /Annots [${annotIds.map((id) => `${id} 0 R`).join(" ")}]` : "";
    pageIds.push(
      addObject(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.width.toFixed(2)} ${page.height.toFixed(2)}] /Resources << /Font << /F1 ${fontObjId} 0 R >> >> /Contents ${contentId} 0 R${annotsEntry} >>`,
      ),
    );
  }

  const infoObjId = addObject(`<< /Title ${pdfHexUtf16Be(doc.title)} /Producer (Vellum DOCX) >>`);
  objects[0] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  return serializePdfObjects(objects, infoObjId);
}
