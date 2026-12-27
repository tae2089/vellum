import { resolveOrderedPageObjNums } from "../form-pdf-geometry.js";
import {
  assertPdfObjectNumber,
  buildClassicTrailer,
  readIncrementalSource,
  xrefReference,
} from "../pdf-classic-xref.js";
import { encodePdfUnicodeString } from "../pdf-dict-strip.js";
import { editDictionary, updateDictionary } from "../pdf-edit-array.js";
import { joinPdfEdit } from "../pdf-edit-budget.js";
import { isPdfEncryptedOrUnknown } from "../pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";

export interface ChoiceAppearanceTarget {
  pageIndex: number;
  annotIndex: number;
  fieldName?: string;
  displayLabel: string;
  exportValue?: string;
  exportValues?: readonly string[];
}

interface TextRun {
  text: string;
  ascii: boolean;
}

const ASCII_PRINTABLE = /^[\x20-\x7e]+$/;

function escapePdfLiteralString(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function encodeUtf16BeHex(text: string): string {
  let hex = "";
  for (let i = 0; i < text.length; i++) {
    hex += text.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return hex;
}

function splitTextRuns(text: string): TextRun[] {
  const runs: TextRun[] = [];
  for (const ch of text) {
    const ascii = ASCII_PRINTABLE.test(ch);
    const prev = runs[runs.length - 1];
    if (prev && prev.ascii === ascii) {
      prev.text += ch;
    } else {
      runs.push({ text: ch, ascii });
    }
  }
  return runs;
}

function formatTextDrawOps(label: string, fontSize: number): string[] {
  if (!label) return [];
  const runs = splitTextRuns(label);
  const ops: string[] = [];
  for (const run of runs) {
    if (run.ascii) {
      ops.push(`/Helv ${fontSize} Tf`);
      ops.push(`(${escapePdfLiteralString(run.text)}) Tj`);
    } else {
      ops.push(`/KFont ${fontSize} Tf`);
      ops.push(`<${encodeUtf16BeHex(run.text)}> Tj`);
    }
  }
  return ops;
}

/**
 * Builds a pure-ASCII PDF normal appearance stream drawing `label` in local widget coords
 * `[0 0 w h]` (#552, #1521). Non-ASCII characters (e.g. Korean) emit UTF-16BE hex strings
 * for `/KFont` (`/UniKS-UTF16-H`) so PDFium never encodes the whole stream as UTF-16BE.
 */
export function buildChoiceAppearanceStream(label: string, width: number, height: number): string {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const fontSize = Math.max(6, Math.min(12, Math.floor(h * 0.6)));
  const baseline = Math.max(2, (h - fontSize) / 2 + 1);
  const textOps = formatTextDrawOps(label, fontSize);
  return [
    "q",
    "1 1 1 rg",
    `0 0 ${w.toFixed(2)} ${h.toFixed(2)} re f`,
    "0 g",
    `0 0 ${w.toFixed(2)} ${h.toFixed(2)} re S`,
    "BT",
    ...(textOps.length > 0 ? [textOps[0], `2 ${baseline.toFixed(2)} Td`, ...textOps.slice(1)] : []),
    "ET",
    "Q",
  ].join("\n");
}

function parseRectDimensions(dict: string): { width: number; height: number } {
  const m =
    /\/Rect\s*\[\s*([-+]?\d*\.?\d+)\s+([-+]?\d*\.?\d+)\s+([-+]?\d*\.?\d+)\s+([-+]?\d*\.?\d+)\s*\]/.exec(
      dict,
    );
  if (!m) return { width: 120, height: 20 };
  const x1 = Number(m[1]);
  const y1 = Number(m[2]);
  const x2 = Number(m[3]);
  const y2 = Number(m[4]);
  return {
    width: Math.max(1, Math.abs(x2 - x1)),
    height: Math.max(1, Math.abs(y2 - y1)),
  };
}

function readPageAnnotRefs(pageBody: string, objMap: ReadonlyMap<number, string>): number[] {
  const direct = /\/Annots\s*\[([\s\S]*?)\]/.exec(pageBody);
  let body = direct?.[1];
  if (body === undefined) {
    const indirect = /\/Annots\s+(\d+)\s+\d+\s+R\b/.exec(pageBody);
    const refObj = indirect?.[1] ? objMap.get(Number.parseInt(indirect[1], 10)) : undefined;
    const arrMatch = refObj ? /\[([\s\S]*?)\]/.exec(refObj) : null;
    body = arrMatch?.[1];
  }
  if (!body) return [];
  return [...body.matchAll(/(\d+)\s+\d+\s+R\b/g)].map((m) => Number.parseInt(m[1] ?? "0", 10));
}

function isChoiceWidgetDict(widgetBody: string, objMap: ReadonlyMap<number, string>): boolean {
  if (/\/FT\s*\/Ch\b/.test(widgetBody)) return true;
  const parent = /\/Parent\s+(\d+)\s+\d+\s+R\b/.exec(widgetBody);
  if (!parent?.[1]) return false;
  const parentBody = objMap.get(Number.parseInt(parent[1], 10));
  return Boolean(parentBody && /\/FT\s*\/Ch\b/.test(parentBody));
}

function locateChoiceWidgetObjNum(
  rootObjNum: number,
  objMap: ReadonlyMap<number, string>,
  target: ChoiceAppearanceTarget,
): number | null {
  try {
    const pageObjNums = resolveOrderedPageObjNums(rootObjNum, objMap);
    const pageObjNum = pageObjNums[target.pageIndex];
    const pageBody = pageObjNum !== undefined ? objMap.get(pageObjNum) : undefined;
    if (pageBody) {
      const refs = readPageAnnotRefs(pageBody, objMap);
      const ref = refs[target.annotIndex];
      const body = ref !== undefined ? objMap.get(ref) : undefined;
      if (ref !== undefined && body && isChoiceWidgetDict(body, objMap)) return ref;
    }
  } catch {
    // Fall back to direct object lookup when page tree cannot be resolved.
  }
  return null;
}

function findOrCreateHelvFont(
  objMap: ReadonlyMap<number, string>,
  allocObjNum: () => number,
  pushObj: (objNum: number, body: string) => void,
): number {
  for (const [objNum, body] of objMap) {
    if (/\/Type\s*\/Font\b/.test(body) && /\/BaseFont\s*\/Helvetica\b/.test(body)) {
      return objNum;
    }
  }
  const objNum = allocObjNum();
  pushObj(objNum, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  return objNum;
}

function findOrCreateKoreanFont(
  objMap: ReadonlyMap<number, string>,
  allocObjNum: () => number,
  pushObj: (objNum: number, body: string) => void,
): number {
  for (const [objNum, body] of objMap) {
    if (
      /\/Subtype\s*\/Type0\b/.test(body) &&
      /\/Encoding\s*\/UniKS-UTF16-H\b/.test(body) &&
      /\/DescendantFonts\b/.test(body)
    ) {
      return objNum;
    }
  }
  const descObj = allocObjNum();
  pushObj(
    descObj,
    "<< /Type /FontDescriptor /FontName /HYGoThic-Medium /Flags 4 /FontBBox [-60 -200 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 750 /StemV 80 >>",
  );
  const cidObj = allocObjNum();
  pushObj(
    cidObj,
    `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HYGoThic-Medium /CIDSystemInfo << /Registry (Adobe) /Ordering (Korea1) /Supplement 2 >> /FontDescriptor ${descObj} 0 R /DW 1000 >>`,
  );
  const fontObj = allocObjNum();
  pushObj(
    fontObj,
    `<< /Type /Font /Subtype /Type0 /BaseFont /HYGoThic-Medium /Encoding /UniKS-UTF16-H /DescendantFonts [${cidObj} 0 R] >>`,
  );
  return fontObj;
}

/**
 * Incrementally replaces a choice widget's `/AP /N` stream with a spec-compliant Form XObject
 * having local `/BBox [0 0 w h]`, self-contained font `/Resources` (`/Helv` and `/KFont` for
 * Korean `/UniKS-UTF16-H`), and pure-ASCII content encoding (#1521).
 */
export function repairChoiceAppearanceInPdf(
  pdfBytes: Uint8Array,
  target: ChoiceAppearanceTarget,
): Uint8Array {
  if (pdfBytes.byteLength === 0 || isPdfEncryptedOrUnknown(pdfBytes)) return pdfBytes;
  let source: ReturnType<typeof readIncrementalSource>;
  try {
    source = readIncrementalSource(pdfBytes);
  } catch {
    return pdfBytes;
  }
  const { objects, rootObjNum, generations, size, trailer } = source;
  const objMap = new Map(objects.map((obj) => [obj.objectNumber, decodeRawLatin1(obj.bodyBytes)]));
  const widgetObjNum = locateChoiceWidgetObjNum(rootObjNum, objMap, target);
  if (widgetObjNum === null) return pdfBytes;
  const widgetBody = objMap.get(widgetObjNum);
  if (!widgetBody) return pdfBytes;

  const { width, height } = parseRectDimensions(widgetBody);
  const stream = buildChoiceAppearanceStream(target.displayLabel, width, height);
  const streamBytes = encodeRawLatin1(stream);
  const needsHelv = stream.includes("/Helv ");
  const needsKFont = stream.includes("/KFont ");

  let nextObjNum = size;
  const allocObjNum = () => nextObjNum++;
  const chunks: Uint8Array[] = [pdfBytes];
  let cursor = pdfBytes.byteLength;
  const offsets = new Map<number, number>();
  if (pdfBytes[pdfBytes.length - 1] !== 0x0a) {
    chunks.push(encodeRawLatin1("\n"));
    cursor += 1;
  }
  const pushObj = (objNum: number, body: string): void => {
    assertPdfObjectNumber(objNum);
    const gen = generations.get(objNum) ?? 0;
    const raw = encodeRawLatin1(`${objNum} ${gen} obj\n${body}\nendobj\n`);
    offsets.set(objNum, cursor);
    chunks.push(raw);
    cursor += raw.byteLength;
  };

  const fontEntries: string[] = [];
  if (needsHelv || !needsKFont) {
    const helvObj = findOrCreateHelvFont(objMap, allocObjNum, pushObj);
    fontEntries.push(`/Helv ${xrefReference(helvObj, generations)}`);
  }
  if (needsKFont) {
    const kFontObj = findOrCreateKoreanFont(objMap, allocObjNum, pushObj);
    fontEntries.push(`/KFont ${xrefReference(kFontObj, generations)}`);
  }

  const apObj = allocObjNum();
  pushObj(
    apObj,
    `<< /Type /XObject /Subtype /Form /FormType 1 /BBox [0 0 ${width.toFixed(2)} ${height.toFixed(2)}] /Resources << /Font << ${fontEntries.join(" ")} >> >> /Length ${streamBytes.byteLength} >>\nstream\n${stream}\nendstream`,
  );

  const updates = new Map<string, string>([["AP", `<< /N ${apObj} 0 R >>`]]);
  if (target.exportValues && target.exportValues.length > 1) {
    const encoded = target.exportValues.map((v) => encodePdfUnicodeString(v)).join(" ");
    updates.set("V", `[${encoded}]`);
  } else if (target.exportValue !== undefined && !/\/Parent\b/.test(widgetBody)) {
    updates.set("V", encodePdfUnicodeString(target.exportValue));
  }
  pushObj(widgetObjNum, updateDictionary(editDictionary(widgetBody), updates));
  chunks.push(buildClassicTrailer(offsets, generations, cursor, { ...trailer, size: nextObjNum }));
  return joinPdfEdit(chunks);
}
