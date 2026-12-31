import { resolveLineEndings } from "../annotation-line-endings.js";
import { resolveStrokeWidthPt } from "../annotation-stroke.js";
import type { Annotation } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import { scanPdfDictEntries } from "../pdf-dict-strip.js";
import { escapePdfNameToken } from "../pdf-name-token.js";
import { findDictionaryEnd, hasPdfByteToken } from "../pdf-object-parser.js";
import { parseAllPdfObjects } from "../pdf-objstm.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";
import type { PageInfo } from "../types.js";
import { setAnnotString } from "./pdfium-annot-metadata.js";
import {
  type IncrementalObjUpdate,
  parseTrailerFields,
  rewriteWithPatchedObjects,
} from "./pdfium-annot-object-update.js";
import { type ExtendedAnnotPdfiumModule, toPdfBox, toPdfPoint } from "./pdfium-annot-objects.js";
import { arrowWings, MIN_STROKE_WIDTH_PT, strokeExtent } from "./pdfium-annot-stroke-extent.js";
import { inkBounds } from "./pdfium-ink.js";
import type { PdfBox } from "./pdfium-redaction.js";

/**
 * PDFium's `FPDFPage_CreateAnnot` refuses Line, Polygon and PolyLine. They are created as a Stamp,
 * a subtype that `FPDFAnnot_AppendObject` stores a drawing for, with a private key of their own, and
 * get their own entries in the saved bytes (#4623). The key tells them apart, not its value: names
 * stay readable in an encrypted file.
 */
const MARKER_PREFIX = "VellumShape-";
const PLACEHOLDER_SUBTYPE = "/Stamp";

/** Shapes of one save that still have to be written, by the private key of their placeholder. */
export type PendingShapes = Map<string, { id: string; subtype: string; entries: string }>;

function failure(ids: string[]): VellumError {
  return new VellumError(
    "PAGE_OPERATION_FAILED",
    `Failed to write the shape of annotation(s): ${ids.join(", ")}.`,
    { details: { annotationIds: ids.join(",") } },
  );
}

/** `/Rect` of an annotation: its own box and all that its stroke paints outside of it. */
export function annotationBounds(
  pdfium: ExtendedAnnotPdfiumModule,
  page: number,
  pageInfo: PageInfo,
  annotation: Annotation,
): PdfBox {
  const { kind } = annotation;
  const box = toPdfBox(pdfium, page, annotation.rect, pageInfo);
  if (kind.type !== "arrow" && kind.type !== "polygon")
    return inkBounds(pdfium, page, pageInfo, annotation, box);
  const width = Math.max(
    MIN_STROKE_WIDTH_PT,
    resolveStrokeWidthPt(kind.strokeWidth, pageInfo.width),
  );
  if (kind.type === "polygon") {
    const points = kind.vertices.map((v) => toPdfPoint(pdfium, page, v, pageInfo));
    return strokeExtent(box, points, kind.closed !== false, width);
  }
  const start = toPdfPoint(pdfium, page, kind.start, pageInfo);
  const end = toPdfPoint(pdfium, page, kind.end, pageInfo);
  let bounds = strokeExtent(box, [start, end], false, width);
  for (const [from, tip] of [
    [start, end],
    [end, start],
  ] as const) {
    const wings = arrowWings(from, tip, width);
    // Both ends are always covered, so that changing an ending never moves the rectangle.
    if (wings) bounds = strokeExtent(bounds, [wings[0], tip, wings[1]], true, width);
  }
  return bounds;
}

/** Marks a placeholder and keeps the entries it is missing. Other kinds need nothing. */
export function recordPendingShape(
  pdfium: ExtendedAnnotPdfiumModule,
  page: number,
  annot: number,
  pageInfo: PageInfo,
  annotation: Annotation,
  pending: PendingShapes,
): void {
  const { id, kind } = annotation;
  if (kind.type !== "arrow" && kind.type !== "polygon") return;
  const points = kind.type === "arrow" ? [kind.start, kind.end] : kind.vertices;
  const coordinates = points.flatMap((point) => {
    const { x, y } = toPdfPoint(pdfium, page, point, pageInfo);
    return [Number(x.toFixed(4)), Number(y.toFixed(4))];
  });
  if (!coordinates.length || !coordinates.every(Number.isFinite)) throw failure([id]);
  const list = `[${coordinates.join(" ")}]`;
  let subtype = "/Line";
  let entries = `/Vertices ${list}`;
  if (kind.type === "arrow") {
    const { head, tail } = resolveLineEndings(kind);
    entries = `/L ${list} /LE [/${escapePdfNameToken(head)} /${escapePdfNameToken(tail)}]`;
  } else {
    subtype = kind.closed === false ? "/PolyLine" : "/Polygon";
  }
  const marker = `${MARKER_PREFIX}${crypto.randomUUID()}`;
  setAnnotString(pdfium, annot, marker, "1");
  pending.set(`/${marker}`, { id, subtype, entries });
}

function shapeBody(
  body: string,
  marker: string,
  shape: { subtype: string; entries: string },
): string | null {
  const close = findDictionaryEnd(encodeRawLatin1(body), 0) - 2;
  if (close < 0) return null;
  let out = "";
  let at = 0;
  let replaced = false;
  for (const entry of scanPdfDictEntries(body)) {
    if (entry.decodedKey === marker) {
      out += body.slice(at, entry.keyStart);
    } else if (entry.decodedKey === "/Subtype") {
      if (body.slice(entry.valueStart, entry.valueEnd).trim() !== PLACEHOLDER_SUBTYPE) return null;
      out += `${body.slice(at, entry.keyStart)}/Subtype ${shape.subtype}`;
      replaced = true;
    } else continue;
    at = entry.valueEnd;
  }
  return replaced ? `${out}${body.slice(at, close)} ${shape.entries} ${body.slice(close)}` : null;
}

/**
 * Turns the placeholders in saved bytes into the shapes they stand for. Only names and numbers are
 * written, which PDF encryption leaves as they are, so encrypted bytes work too and stay encrypted.
 */
export function writePendingShapes(pdfBytes: Uint8Array, pending: PendingShapes): Uint8Array {
  if (!pending.size) return pdfBytes;
  const missing = new Map(pending);
  const updates: IncrementalObjUpdate[] = [];
  for (const object of parseAllPdfObjects(pdfBytes)) {
    if (!hasPdfByteToken(object.bodyBytes, `/${MARKER_PREFIX}`)) continue;
    const body = decodeRawLatin1(object.bodyBytes);
    const marker = scanPdfDictEntries(body).find((e) => missing.has(e.decodedKey))?.decodedKey;
    const shape = marker && missing.get(marker);
    const patchedBody = shape && shapeBody(body, marker, shape);
    if (!patchedBody) continue;
    missing.delete(marker);
    const { objectNumber: objNum, generationNumber: gen } = object;
    const content = `${objNum} ${gen} obj\n${patchedBody}\nendobj\n`;
    updates.push({ objNum, gen, patchedBody, content });
  }
  const trailer = parseTrailerFields(pdfBytes, decodeRawLatin1(pdfBytes));
  if (missing.size || !trailer.rootRef) {
    const unwritten = missing.size ? missing : pending;
    throw failure([...unwritten.values()].map((shape) => shape.id));
  }
  // Appending would leave the placeholders behind in the file.
  return rewriteWithPatchedObjects(pdfBytes, trailer, updates);
}
