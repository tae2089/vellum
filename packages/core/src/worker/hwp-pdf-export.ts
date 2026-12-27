const MARGIN_X = 48;
const MARGIN_TOP = 56;
const MARGIN_BOTTOM = 48;
const FONT_SIZE = 11;
const LINE_HEIGHT = 14;

function isCjk(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x11ff) ||
    (cp >= 0x2e80 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xff00 && cp <= 0xffef)
  );
}

function charWidthPt(ch: string, fontSize: number): number {
  const cp = ch.codePointAt(0) ?? 32;
  if (isCjk(cp)) return fontSize * 0.96;
  if (ch === " ") return fontSize * 0.28;
  if ("ilIj.,:;|!()[]".includes(ch)) return fontSize * 0.34;
  if ("MWmw@%".includes(ch)) return fontSize * 0.86;
  return fontSize * 0.58;
}

function measureLineWidth(text: string, fontSize: number): number {
  let w = 0;
  for (const ch of text) w += charWidthPt(ch, fontSize);
  return w;
}

function pushHardWrappedToken(
  token: string,
  maxWidth: number,
  fontSize: number,
  out: string[],
): string {
  let cur = "";
  let curW = 0;
  for (const ch of token) {
    const cw = charWidthPt(ch, fontSize);
    if (cur && curW + cw > maxWidth) {
      out.push(cur);
      cur = ch;
      curW = cw;
    } else {
      cur += ch;
      curW += cw;
    }
  }
  return cur;
}

function wrapSingleHwpLine(
  rawLine: string,
  safeMax: number,
  fontSize: number,
  out: string[],
): void {
  if (!rawLine) {
    out.push("");
    return;
  }
  let cur = "";
  let curW = 0;
  for (const token of rawLine.match(/\S+|\s+/g) ?? [rawLine]) {
    const isSpace = /^\s+$/.test(token);
    if (!cur && isSpace) continue;
    const tw = measureLineWidth(token, fontSize);
    if (curW + tw <= safeMax) {
      cur += token;
      curW += tw;
      continue;
    }
    if (cur) {
      out.push(cur.trimEnd());
      cur = "";
      curW = 0;
    }
    if (isSpace) continue;
    cur = tw <= safeMax ? token : pushHardWrappedToken(token, safeMax, fontSize, out);
    curW = measureLineWidth(cur, fontSize);
  }
  out.push(cur.trimEnd());
}

/** Wraps a paragraph to `maxWidth`, breaking long unbroken tokens cleanly (#1124). */
export function wrapHwpPdfLines(text: string, maxWidth: number, fontSize = FONT_SIZE): string[] {
  const safeMax = Math.max(fontSize * 2, maxWidth);
  const out: string[] = [];
  for (const rawLine of text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n")) {
    wrapSingleHwpLine(rawLine, safeMax, fontSize, out);
  }
  return out.length > 0 ? out : [""];
}

export interface PaginatedHwpPdfPage {
  width: number;
  height: number;
  lines: string[];
}

/** Wraps and paginates HWP pages without dropping lines beyond 60 (#1122, #1124). */
export function paginateHwpPdfPages(
  pages: readonly { width: number; height: number; text: string }[],
): PaginatedHwpPdfPage[] {
  const safePages = pages.length > 0 ? pages : [{ width: 595, height: 842, text: "" }];
  const out: PaginatedHwpPdfPage[] = [];
  for (const page of safePages) {
    const w = Math.max(120, Math.round(page.width));
    const h = Math.max(140, Math.round(page.height));
    const maxLineW = Math.max(40, w - MARGIN_X * 2);
    const wrapped = wrapHwpPdfLines(page.text, maxLineW, FONT_SIZE);
    const linesPerPage = Math.max(1, Math.floor((h - MARGIN_TOP - MARGIN_BOTTOM) / LINE_HEIGHT));
    for (let i = 0; i < wrapped.length; i += linesPerPage) {
      out.push({ width: w, height: h, lines: wrapped.slice(i, i + linesPerPage) });
    }
  }
  return out;
}

function escapePdfLiteral(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function utf16BeHex(text: string): string {
  let hex = "";
  for (let i = 0; i < text.length; i++) {
    hex += text.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return `<${hex}>`;
}

function splitAsciiChunks(line: string): Array<{ text: string; ascii: boolean }> {
  const chunks: Array<{ text: string; ascii: boolean }> = [];
  for (const ch of line) {
    const cp = ch.codePointAt(0) ?? 32;
    const ascii = cp >= 0x20 && cp <= 0x7e;
    const prev = chunks.at(-1);
    if (prev && prev.ascii === ascii) prev.text += ch;
    else chunks.push({ text: ch, ascii });
  }
  return chunks;
}

function encodeLineCommands(line: string, y: number): string {
  if (!line) return "";
  const chunks = splitAsciiChunks(line);
  let x = MARGIN_X;
  const cmds: string[] = [];
  for (const chunk of chunks) {
    if (chunk.ascii) {
      cmds.push(
        `BT /F1 ${FONT_SIZE} Tf 1 0 0 1 ${x.toFixed(2)} ${y} Tm (${escapePdfLiteral(chunk.text)}) Tj ET`,
      );
    } else {
      cmds.push(
        `BT /F2 ${FONT_SIZE} Tf 1 0 0 1 ${x.toFixed(2)} ${y} Tm ${utf16BeHex(chunk.text)} Tj ET`,
      );
    }
    x += measureLineWidth(chunk.text, FONT_SIZE);
  }
  return cmds.join("\n");
}

function assemblePdf(objects: readonly string[]): Uint8Array {
  const encoder = new TextEncoder();
  const parts = ["%PDF-1.4\n", ...objects];
  let offset = 0;
  const offsets = parts.map((part) => {
    offset += encoder.encode(part).byteLength;
    return offset;
  });
  const size = objects.length + 1;
  parts.push(
    `xref\n0 ${size}\n0000000000 65535 f \n`,
    ...offsets.slice(0, -1).map((at) => `${String(at).padStart(10, "0")} 00000 n \n`),
    `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`,
  );
  return encoder.encode(parts.join(""));
}

/**
 * Converts extracted HWP/HWPX pages into a valid multi-page PDF 1.4 binary with line
 * wrapping, dynamic overflow pagination, and `/UniKS-UTF16-H` Korean text support
 * (#1048, #1122, #1123, #1124).
 */
export function convertHwpPagesToPdfBytes(
  pages: readonly { width: number; height: number; text: string }[],
): Uint8Array {
  const encoder = new TextEncoder();
  const paginated = paginateHwpPdfPages(pages);
  const objects: string[] = [
    "",
    "",
    "3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    "4 0 obj\n<< /Type /FontDescriptor /FontName /HYGoThic-Medium /Flags 4 /FontBBox [-60 -200 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 750 /StemV 80 >>\nendobj\n",
    "5 0 obj\n<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HYGoThic-Medium /CIDSystemInfo << /Registry (Adobe) /Ordering (Korea1) /Supplement 2 >> /FontDescriptor 4 0 R /DW 1000 >>\nendobj\n",
    "6 0 obj\n<< /Type /Font /Subtype /Type0 /BaseFont /HYGoThic-Medium /Encoding /UniKS-UTF16-H /DescendantFonts [5 0 R] >>\nendobj\n",
  ];
  const kidsRefs: string[] = [];

  for (const page of paginated) {
    const pageObjId = objects.length + 1;
    const contentObjId = pageObjId + 1;
    const stream = page.lines
      .map((line, i) =>
        encodeLineCommands(
          line,
          Math.max(MARGIN_BOTTOM, page.height - MARGIN_TOP - i * LINE_HEIGHT),
        ),
      )
      .filter(Boolean)
      .join("\n");
    kidsRefs.push(`${pageObjId} 0 R`);
    objects.push(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.width} ${page.height}] /Resources << /Font << /F1 3 0 R /F2 6 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`,
    );
    objects.push(
      `${contentObjId} 0 obj\n<< /Length ${encoder.encode(stream).byteLength} >>\nstream\n${stream}\nendstream\nendobj\n`,
    );
  }

  objects[0] = "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n";
  objects[1] = `2 0 obj\n<< /Type /Pages /Kids [${kidsRefs.join(" ")}] /Count ${kidsRefs.length} >>\nendobj\n`;

  return assemblePdf(objects);
}
