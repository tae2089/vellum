import { resolveOrderedPageObjNums } from "../form-pdf-geometry.js";
import {
  assertPdfObjectNumber,
  buildClassicTrailer,
  readIncrementalSource,
  xrefReference,
} from "../pdf-classic-xref.js";
import {
  getPdfDictArrayInner,
  getPdfDictName,
  getPdfDictRef,
  hasTopLevelPdfDictKey,
} from "../pdf-dict-read.js";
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

import {
  BOPOMOFO_OR_TRAD_COMPAT,
  CJK_FONT_SPECS,
  detectCharScript,
  type PdfFontScript,
  readAcroFormDrFonts,
  type ScriptFontSpec,
  TRADITIONAL_HINT_CHARS,
} from "./pdfium-form-fonts.js";

export type { PdfFontScript, ScriptFontSpec };
export { CJK_FONT_SPECS, detectCharScript, readAcroFormDrFonts };

interface TextRun {
  text: string;
  script: PdfFontScript;
}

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
  const hasJapKana = /[\u3040-\u30ff]/.test(text);
  const hasHangul = /[\uac00-\ud7af\u3130-\u318f]/.test(text);
  const hasTrad = BOPOMOFO_OR_TRAD_COMPAT.test(text) || TRADITIONAL_HINT_CHARS.test(text);
  const runs: TextRun[] = [];
  for (const ch of text) {
    let script = detectCharScript(ch, hasTrad);
    if (script === "zh-cn" || script === "zh-tw") {
      if (hasJapKana && !BOPOMOFO_OR_TRAD_COMPAT.test(text)) script = "japanese";
      else if (hasHangul && !BOPOMOFO_OR_TRAD_COMPAT.test(text) && !hasTrad) script = "korean";
    }
    const prev = runs[runs.length - 1];
    if (prev && prev.script === script) {
      prev.text += ch;
    } else {
      runs.push({ text: ch, script });
    }
  }
  return runs;
}

function formatTextDrawOps(label: string, fontSize: number): string[] {
  if (!label) return [];
  const runs = splitTextRuns(label);
  const ops: string[] = [];
  for (const run of runs) {
    if (run.script === "latin") {
      ops.push(`/Helv ${fontSize} Tf`);
      ops.push(`(${escapePdfLiteralString(run.text)}) Tj`);
    } else {
      const spec = CJK_FONT_SPECS[run.script];
      ops.push(`${spec.resourceName} ${fontSize} Tf`);
      ops.push(`<${encodeUtf16BeHex(run.text)}> Tj`);
    }
  }
  return ops;
}

/**
 * Builds a pure-ASCII PDF normal appearance stream drawing `label` in local widget coords
 * `[0 0 w h]` (#552, #1521). Non-ASCII characters emit UTF-16BE hex strings for the
 * script-appropriate CID/CMap resource (`/KFont`, `/JFont`, `/CFont`, `/TFont`).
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
  const rectInner = getPdfDictArrayInner(dict, "/Rect");
  const nums = rectInner?.trim().split(/\s+/).map(Number) ?? [];
  if (nums.length < 4 || nums.slice(0, 4).some((n) => !Number.isFinite(n))) {
    return { width: 120, height: 20 };
  }
  const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = nums;
  return {
    width: Math.max(1, Math.abs(x2 - x1)),
    height: Math.max(1, Math.abs(y2 - y1)),
  };
}

function readPageAnnotRefs(pageBody: string, objMap: ReadonlyMap<number, string>): number[] {
  let body = getPdfDictArrayInner(pageBody, "/Annots");
  if (body === undefined) {
    const ind = getPdfDictRef(pageBody, "/Annots");
    const refObj = ind !== undefined ? objMap.get(ind) : undefined;
    const arrMatch = refObj ? /\[([\s\S]*?)\]/.exec(refObj) : null;
    body = arrMatch?.[1];
  }
  if (!body) return [];
  return [...body.matchAll(/(\d+)\s+\d+\s+R\b/g)].map((m) => Number.parseInt(m[1] ?? "0", 10));
}

function isChoiceWidgetDict(widgetBody: string, objMap: ReadonlyMap<number, string>): boolean {
  if (getPdfDictName(widgetBody, "/FT") === "/Ch") return true;
  const parent = getPdfDictRef(widgetBody, "/Parent");
  if (parent === undefined) return false;
  const parentBody = objMap.get(parent);
  return Boolean(parentBody && getPdfDictName(parentBody, "/FT") === "/Ch");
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
  drFonts: ReadonlyMap<string, number>,
  allocObjNum: () => number,
  pushObj: (objNum: number, body: string) => void,
): number {
  const drHelv = drFonts.get("/Helv");
  if (drHelv !== undefined) return drHelv;
  for (const objNum of drFonts.values()) {
    const body = objMap.get(objNum);
    if (body && getPdfDictName(body, "/BaseFont") === "/Helvetica") return objNum;
  }
  for (const [objNum, body] of objMap) {
    if (
      getPdfDictName(body, "/Type") === "/Font" &&
      getPdfDictName(body, "/BaseFont") === "/Helvetica"
    ) {
      return objNum;
    }
  }
  const objNum = allocObjNum();
  pushObj(objNum, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  return objNum;
}

function matchesCjkFont(body: string, spec: ScriptFontSpec): boolean {
  return (
    getPdfDictName(body, "/Subtype") === "/Type0" &&
    getPdfDictName(body, "/Encoding") === `/${spec.encoding}` &&
    hasTopLevelPdfDictKey(body, "/DescendantFonts")
  );
}

function findOrCreateCjkFont(
  spec: ScriptFontSpec,
  objMap: ReadonlyMap<number, string>,
  drFonts: ReadonlyMap<string, number>,
  allocObjNum: () => number,
  pushObj: (objNum: number, body: string) => void,
): number {
  const drNamed = drFonts.get(spec.resourceName);
  if (drNamed !== undefined) {
    const body = objMap.get(drNamed);
    if (body && matchesCjkFont(body, spec)) return drNamed;
  }
  for (const objNum of drFonts.values()) {
    const body = objMap.get(objNum);
    if (body && matchesCjkFont(body, spec)) return objNum;
  }
  for (const [objNum, body] of objMap) {
    if (matchesCjkFont(body, spec)) return objNum;
  }
  const baseName = spec.baseFont.slice(1);
  const descObj = allocObjNum();
  pushObj(
    descObj,
    `<< /Type /FontDescriptor /FontName /${baseName} /Flags 4 /FontBBox [-60 -200 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 750 /StemV 80 >>`,
  );
  const cidObj = allocObjNum();
  pushObj(
    cidObj,
    `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /${baseName} /CIDSystemInfo << /Registry (Adobe) /Ordering (${spec.ordering}) /Supplement ${spec.supplement} >> /FontDescriptor ${descObj} 0 R /DW 1000 >>`,
  );
  const fontObj = allocObjNum();
  pushObj(
    fontObj,
    `<< /Type /Font /Subtype /Type0 /BaseFont /${baseName} /Encoding ${spec.encoding} /DescendantFonts [${cidObj} 0 R] >>`,
  );
  return fontObj;
}

/**
 * Incrementally replaces a choice widget's `/AP /N` stream with a spec-compliant Form XObject
 * having local `/BBox [0 0 w h]`, self-contained font `/Resources` reusing `/AcroForm /DR /Font`
 * (`/Helv` and script-appropriate CID/CMap fonts), and pure-ASCII content encoding (#1521).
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
  const drFonts = readAcroFormDrFonts(rootObjNum, objMap);
  const widgetObjNum = locateChoiceWidgetObjNum(rootObjNum, objMap, target);
  if (widgetObjNum === null) return pdfBytes;
  const widgetBody = objMap.get(widgetObjNum);
  if (!widgetBody) return pdfBytes;

  const { width, height } = parseRectDimensions(widgetBody);
  const stream = buildChoiceAppearanceStream(target.displayLabel, width, height);
  const streamBytes = encodeRawLatin1(stream);
  const usedCjk = Object.values(CJK_FONT_SPECS).filter((spec) =>
    stream.includes(`${spec.resourceName} `),
  );
  const needsHelv = stream.includes("/Helv ") || usedCjk.length === 0;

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
  if (needsHelv) {
    const helvObj = findOrCreateHelvFont(objMap, drFonts, allocObjNum, pushObj);
    fontEntries.push(`/Helv ${xrefReference(helvObj, generations)}`);
  }
  for (const spec of usedCjk) {
    const cjkObj = findOrCreateCjkFont(spec, objMap, drFonts, allocObjNum, pushObj);
    fontEntries.push(`${spec.resourceName} ${xrefReference(cjkObj, generations)}`);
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
  } else if (target.exportValue !== undefined && !hasTopLevelPdfDictKey(widgetBody, "/Parent")) {
    updates.set("V", encodePdfUnicodeString(target.exportValue));
  }
  pushObj(widgetObjNum, updateDictionary(editDictionary(widgetBody), updates));
  chunks.push(buildClassicTrailer(offsets, generations, cursor, { ...trailer, size: nextObjNum }));
  return joinPdfEdit(chunks);
}
