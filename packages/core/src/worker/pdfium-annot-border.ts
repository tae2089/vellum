import type { AnnotationKind } from "../annotation-types.js";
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
}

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

/** `/BS /W` and `/IC` of one dictionary with a `/Rect`; a `/BS` without `/W` means 1pt. */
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
  return found.width === undefined && found.emptyFill === undefined ? null : found;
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

/** Every `/BS` and `/IC` of the objects in a file. */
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
    if (hasPdfByteToken(body, "/BS") || hasPdfByteToken(body, "/IC"))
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

type Key = "width" | "emptyFill";

/** What the dictionaries at this `/Rect` say for `key`; one answer, or they disagree. */
const valuesAt = (styles: readonly BorderStyle[], rect: readonly number[], key: Key) =>
  new Set(
    styles
      .filter((s) => s.rect.every((v, i) => Math.abs(v - (rect[i] ?? 0)) < 0.01))
      .map((s) => s[key])
      .filter((value) => value !== undefined),
  );

/** Larger files with object streams keep the default width instead of being saved again. */
export const MAX_RESAVE_BYTES = 16 * 1024 * 1024;

export type ApplyBorderStyle = (annot: number, kind: AnnotationKind, pageWidth: number) => void;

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
  const lookUp = (rect: number[], key: Key) => {
    if (file === undefined) file = readFile();
    if (!file) return undefined;
    let values = valuesAt(file.plain, rect, key);
    if (!values.size && file.canUnpack) {
      unpacked ??= readStyles(new Uint8Array(savePdfDocument(pdfium, docHandle)));
      values = valuesAt(unpacked, rect, key);
    }
    return values.size === 1 ? [...values][0] : undefined;
  };
  const apply = (kind: AnnotationKind, rect: number[], pageWidth: number) => {
    if (kind.type === "rectangle" && mayBeEmptyFill(kind) && lookUp(rect, "emptyFill") === true)
      kind.fill = null;
    if (!("strokeWidth" in kind)) return;
    const width = lookUp(rect, "width");
    if (typeof width !== "number" || !(width > 0)) return;
    kind.strokeWidth = width >= 1 ? width : width / pageWidth;
  };
  return (annot, kind, pageWidth) => {
    if (!("strokeWidth" in kind)) return;
    const hasStyle = withWasmBuffers(pdfium, ({ utf8 }) =>
      Boolean(pdfium._FPDFAnnot_HasKey?.(annot, utf8("BS", "annot border style"))),
    );
    const rect = hasStyle || mayBeEmptyFill(kind) ? annotRect(pdfium, annot) : null;
    if (!rect) return;
    try {
      apply(kind, rect, pageWidth);
    } catch {
      // The annotation is still imported, as PDFium reports it.
    }
  };
}
