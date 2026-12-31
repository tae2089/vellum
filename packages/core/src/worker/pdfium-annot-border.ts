import type { AnnotationColor, AnnotationKind } from "../annotation-types.js";
import { decodePdfNameToken } from "../form-pdf-radio.js";
import { scanPdfDictEntries, skipPdfValue } from "../pdf-dict-strip.js";
import { hasPdfByteToken, parseIndirectObjects, splitObjectStream } from "../pdf-object-parser.js";
import { parseAllPdfObjects } from "../pdf-objstm.js";
import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import { savePdfDocument } from "./pdfium-page-ops.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { withWasmBuffers } from "./wasm-memory.js";

interface BorderStyle {
  /** Left, bottom, right, top. */
  rect: number[];
  /** `/BS /W`. */
  width?: number;
  /** Whether `/IC` is written as an empty array, which means no fill. */
  emptyFill?: boolean;
  /** `/Subtype`, `/C` and `/CA` of an annotation that has an appearance stream. */
  color?: string;
  /** `/LE` of a `/Line`: its two names as JSON, "None" being what a missing entry means. */
  lineEndings?: string;
}

/** Subtypes whose `/C` is the colour of the mark itself; that of a FreeText is its background. */
const COLORED_SUBTYPES: Readonly<Record<number, string>> = {
  4: "/Line",
  5: "/Square",
  6: "/Circle",
  7: "/Polygon",
  8: "/PolyLine",
  9: "/Highlight",
  10: "/Underline",
  11: "/Squiggly",
  12: "/StrikeOut",
  15: "/Ink",
};

const numbers = (text: string) => (text.match(/[-+]?(?:\d+\.?\d*|\.\d+)/g) ?? []).map(Number);

const orderedRect = ([x0 = 0, y0 = 0, x1 = 0, y1 = 0]: number[]) => [
  Math.min(x0, x1),
  Math.min(y0, y1),
  Math.max(x0, x1),
  Math.max(y0, y1),
];

function entries(dict: string): Map<string, string> {
  return new Map(
    scanPdfDictEntries(dict).map((e) => [e.decodedKey, dict.slice(e.valueStart, e.valueEnd)]),
  );
}

/** `/C` as gray, RGB or CMYK (ISO 32000 12.5.2) with `/CA`, converted as PDFium does. */
function markColor(color: string | undefined, opacity: string | undefined) {
  if (!color?.startsWith("[")) return undefined;
  const parts = numbers(color);
  const [c = 0, m = 0, y = 0, k = 0] = parts;
  let rgb: number[];
  if (parts.length === 1) rgb = [c, c, c];
  else if (parts.length === 3) rgb = parts;
  else if (parts.length === 4) rgb = [c, m, y].map((ink) => (1 - ink) * (1 - k));
  else return undefined;
  const alpha = opacity === undefined ? 1 : Number(opacity);
  const [r = 0, g = 0, b = 0, a = 0] = [...rgb, alpha].map((v) =>
    Math.max(0, Math.min(255, Math.trunc(Math.fround(v * 255)))),
  );
  return { r, g, b, a } satisfies AnnotationColor;
}

/** The two decoded names of `/LE` as JSON (ISO 32000-1 table 175). */
function lineEndings(value: string | undefined): string {
  const names = value?.startsWith("[")
    ? value
        .slice(1, -1)
        .trim()
        .split(/\s*\/|\s+/)
    : [];
  const [head = "None", tail = "None"] = names.filter(Boolean).map(decodePdfNameToken);
  return JSON.stringify([head, tail]);
}

/** Start of a stored line ending: the coordinates of its line, which PDFium reports as floats. */
const lineKey = (points: number[]) => `${points.map(Math.fround).join(" ")} `;

/** `/BS /W`, `/IC`, `/LE` and `/C` of one dictionary with a `/Rect`; a `/BS` without `/W` means 1pt. */
function borderStyle(
  dict: Map<string, string>,
  objectText: (number: number) => string,
): BorderStyle | null {
  const rect = dict.get("/Rect");
  if (!rect) return null;
  const resolve = (value: string | undefined) => {
    const ref = /^(\d+)\s+\d+\s+R$/.exec(value ?? "");
    return ref ? objectText(Number(ref[1])) : value;
  };
  const style = resolve(dict.get("/BS"));
  const fill = resolve(dict.get("/IC"));
  const found: BorderStyle = { rect: orderedRect(numbers(rect)) };
  if (style?.startsWith("<<")) {
    const width = entries(style).get("/W");
    found.width = width === undefined ? 1 : Number(width);
  }
  if (fill !== undefined) found.emptyFill = /^\[\s*\]$/.test(fill);
  if (dict.get("/Subtype") === "/Line") {
    const points = numbers(resolve(dict.get("/L")) ?? "");
    found.lineEndings = lineKey(points) + lineEndings(resolve(dict.get("/LE")));
  }
  // Without an appearance stream PDFium reports the colour itself.
  const color = dict.has("/AP") && markColor(resolve(dict.get("/C")), resolve(dict.get("/CA")));
  if (color) found.color = `${dict.get("/Subtype")} ${JSON.stringify(color)}`;
  return Object.keys(found).length === 1 ? null : found;
}

/** Annotations are objects of their own, or dictionaries written inside an `/Annots` array. */
function collectStyles(
  text: string,
  objectText: (number: number) => string,
  found: BorderStyle[],
): void {
  if (text.startsWith("[")) {
    for (let at = text.indexOf("<<"); at >= 0; ) {
      const end = skipPdfValue(text, at);
      collectStyles(text.slice(at, end), objectText, found);
      at = text.indexOf("<<", end);
    }
    return;
  }
  if (!text.startsWith("<<")) return;
  const dict = entries(text);
  const style = borderStyle(dict, objectText);
  if (style) found.push(style);
  const annots = dict.get("/Annots");
  if (annots) collectStyles(annots, objectText, found);
}

/** Objects of the file, those packed in unencrypted object streams included (#3475). */
function fileObjects(bytes: Uint8Array) {
  try {
    return parseAllPdfObjects(bytes);
  } catch {
    // Past the object stream limits only the plain objects are read.
    return parseIndirectObjects(bytes);
  }
}

/** Every `/BS`, `/IC`, `/LE` and appearance-backed `/C` of the objects in a file. */
function readStyles(bytes: Uint8Array): BorderStyle[] {
  const bodies = new Map<number, Uint8Array>();
  // A later revision of an object replaces the earlier one.
  for (const object of fileObjects(bytes)) {
    const stream = splitObjectStream(object.bodyBytes);
    const body = stream ? object.bodyBytes.subarray(0, stream.dictEnd) : object.bodyBytes;
    bodies.set(object.objectNumber, body);
  }
  const objectText = (number: number) =>
    decodeRawLatin1(bodies.get(number) ?? new Uint8Array()).trim();
  const found: BorderStyle[] = [];
  for (const [number, body] of bodies) {
    // Most objects have nothing to say, so they are not even decoded.
    if (["/BS", "/IC", "/AP", "/Line"].some((token) => hasPdfByteToken(body, token)))
      collectStyles(objectText(number), objectText, found);
  }
  return found;
}

function annotRect(pdfium: PdfiumModule, annot: number): number[] | null {
  return withWasmBuffers(pdfium, ({ malloc }) => {
    const ptr = malloc(16, "annot border rect");
    if (!pdfium._FPDFAnnot_GetRect(annot, ptr)) return null;
    return orderedRect(Array.from(pdfium.HEAPF32.slice(ptr >> 2, (ptr >> 2) + 4)));
  });
}

/** The `lineKey` of an open annotation, or nothing where PDFium cannot tell. */
function linePoints(pdfium: PdfiumModule, annot: number): string {
  return withWasmBuffers(pdfium, ({ malloc }) => {
    const ptr = malloc(16, "annot border line");
    if (!pdfium._FPDFAnnot_GetLine?.(annot, ptr, ptr + 8)) return "";
    return lineKey(Array.from(pdfium.HEAPF32.slice(ptr >> 2, (ptr >> 2) + 4)));
  });
}

type Key = "width" | "emptyFill" | "color" | "lineEndings";

/** What the dictionaries at this `/Rect` say for `key`; one answer, or they disagree. */
const valuesAt = (styles: readonly BorderStyle[], rect: readonly number[], key: Key, of = "") =>
  new Set(
    styles
      .filter((s) => s.rect.every((v, i) => Math.abs(v - (rect[i] ?? 0)) < 0.01))
      .map((s) => s[key])
      .filter((value) => value !== undefined && String(value).startsWith(of)),
  );

/** Larger files with object streams keep the default width instead of being saved again. */
export const MAX_RESAVE_BYTES = 16 * 1024 * 1024;

export interface ApplyBorderStyle {
  (annot: number, kind: AnnotationKind, pageWidth: number): void;
  /** The `/C` of a mark whose colour PDFium keeps back because it has an `/AP` (#4542). */
  color(annot: number): AnnotationColor | null;
}

/** A black fill PDFium reports may also stand for `/IC []` (#3474). */
const mayBeEmptyFill = (kind: AnnotationKind) =>
  kind.type === "rectangle" && kind.fill?.r === 0 && kind.fill.g === 0 && kind.fill.b === 0;

/**
 * PDFium only reports `/Border`, but `/BS /W` is what counts when both are written (#2467),
 * and answers black for an empty `/IC`, which fills nothing (#3474). Its API cannot look inside
 * either, so the dictionaries are read from the file's own bytes, once and only if some
 * annotation needs it. Object streams of an encrypted file cannot be read there; only then, and
 * only for files up to `MAX_RESAVE_BYTES`, PDFium writes a copy without them.
 * They are matched by `/Rect`; an ambiguous match changes nothing, and so does any failure.
 * Widths below 1pt are stored as a share of the page width, the unit of thin lines.
 *
 * `source` gives the whole file, or nothing while a document is still being downloaded.
 */
export function borderStyleReader(
  pdfium: PdfiumModule,
  docHandle: number,
  source: () => Uint8Array | undefined,
): ApplyBorderStyle {
  let file: { plain: BorderStyle[]; canUnpack: boolean } | null | undefined;
  let unpacked: BorderStyle[] | undefined;
  const readFile = () => {
    const bytes = source();
    if (!bytes) return null;
    const canUnpack = bytes.length <= MAX_RESAVE_BYTES && hasPdfByteToken(bytes, "/ObjStm");
    return { plain: readStyles(bytes), canUnpack };
  };
  const lookUp = (rect: number[], key: Key, of?: string) => {
    if (file === undefined) file = readFile();
    if (!file) return undefined;
    let values = valuesAt(file.plain, rect, key, of);
    if (!values.size && file.canUnpack) {
      unpacked ??= readStyles(new Uint8Array(savePdfDocument(pdfium, docHandle)));
      values = valuesAt(unpacked, rect, key, of);
    }
    return values.size === 1 ? [...values][0] : undefined;
  };
  const apply = (annot: number, kind: AnnotationKind, rect: number[], pageWidth: number) => {
    if (kind.type === "rectangle" && mayBeEmptyFill(kind) && lookUp(rect, "emptyFill") === true)
      kind.fill = null;
    if (kind.type === "arrow") {
      // Lines that cross can share a `/Rect`, so their points are compared as well.
      const endings = lookUp(rect, "lineEndings", linePoints(pdfium, annot));
      if (typeof endings === "string")
        [kind.head, kind.tail] = JSON.parse(endings.slice(endings.indexOf("[")));
    }
    if (!("strokeWidth" in kind)) return;
    const width = lookUp(rect, "width");
    if (typeof width !== "number" || !(width > 0)) return;
    kind.strokeWidth = width >= 1 ? width : width / pageWidth;
  };
  const color = (annot: number): AnnotationColor | null => {
    const subtype = COLORED_SUBTYPES[pdfium._FPDFAnnot_GetSubtype(annot)];
    const rect = subtype ? annotRect(pdfium, annot) : null;
    if (!rect) return null;
    try {
      const found = lookUp(rect, "color", `${subtype} `);
      return typeof found === "string" ? JSON.parse(found.slice(`${subtype} `.length)) : null;
    } catch {
      return null;
    }
  };
  const applyStyle = (annot: number, kind: AnnotationKind, pageWidth: number) => {
    if (!("strokeWidth" in kind)) return;
    const hasStyle = withWasmBuffers(pdfium, ({ utf8 }) =>
      Boolean(pdfium._FPDFAnnot_HasKey?.(annot, utf8("BS", "annot border style"))),
    );
    const rect =
      hasStyle || kind.type === "arrow" || mayBeEmptyFill(kind) ? annotRect(pdfium, annot) : null;
    if (!rect) return;
    try {
      apply(annot, kind, rect, pageWidth);
    } catch {
      // The annotation is still imported, as PDFium reports it.
    }
  };
  return Object.assign(applyStyle, { color });
}
