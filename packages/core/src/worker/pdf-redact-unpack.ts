import { VellumError } from "../errors.js";
import { readPdfForRewrite } from "../pdf-classic-xref.js";
import { scanPdfDictEntries } from "../pdf-dict-strip.js";
import {
  hasCompressedObjectOrXrefStream,
  hasPdfByteToken,
  type ParsedIndirectObject,
  parseIndirectObjects,
  splitObjectStream,
} from "../pdf-object-parser.js";
import { decodeLatin1Fast, decodeRawLatin1, decodeTrailerTail } from "../pdf-raw-latin1.js";

export interface UnpackedScrubSource {
  objects: ParsedIndirectObject[];
  rootObjNum: number;
  infoObjNum: number;
  wasCompressed: boolean;
}

function assertNoMalformedContainerDict(objects: readonly ParsedIndirectObject[], label: string) {
  for (const obj of objects) {
    if (splitObjectStream(obj.bodyBytes)) continue;
    const dict = decodeRawLatin1(obj.bodyBytes);
    const hasContainerType = scanPdfDictEntries(dict).some(
      (e) =>
        e.decodedKey === "/Type" &&
        /^\/(?:ObjStm|XRef)\b/.test(dict.slice(e.valueStart, e.valueEnd)),
    );
    if (hasContainerType) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Cannot verify ${label} in compressed /ObjStm PDF.`,
      );
    }
  }
}

function parseRefNumber(raw: string | undefined): number {
  const m = /^\s*(\d+)\s+\d+\s+R\b/.exec(raw ?? "");
  return m?.[1] ? Number.parseInt(m[1], 10) : 0;
}

/**
 * Unpacks classic OR PDF 1.5+ compressed `/ObjStm` + `/XRef` streams for redaction scrubbers
 * (`#3959`). Fails closed with `VellumError("PAGE_OPERATION_FAILED")` if container streams are
 * malformed, unresolvable, or fail decompression.
 */
export function unpackPdfForRedactionScrub(
  pdfBytes: Uint8Array,
  label: string,
  requireRoot = true,
): UnpackedScrubSource {
  const topLevel = parseIndirectObjects(pdfBytes);
  assertNoMalformedContainerDict(topLevel, label);

  const hasCompressed =
    (hasPdfByteToken(pdfBytes, "/ObjStm") || hasPdfByteToken(pdfBytes, "/XRef")) &&
    hasCompressedObjectOrXrefStream(decodeLatin1Fast(pdfBytes));

  if (hasCompressed) {
    let source: ReturnType<typeof readPdfForRewrite>;
    try {
      source = readPdfForRewrite(pdfBytes);
    } catch (cause) {
      if (
        cause instanceof VellumError &&
        (cause.code === "PDF_STRUCTURE_LIMIT_EXCEEDED" ||
          cause.code === "PDF_OBJECT_NUMBER_OUT_OF_RANGE")
      ) {
        throw cause;
      }
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Cannot verify ${label} in compressed /ObjStm PDF.`,
        { cause },
      );
    }
    const rootObjNum = parseRefNumber(source.fields.get("Root"));
    if (requireRoot && !rootObjNum) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Cannot verify ${label}: PDF trailer is missing /Root.`,
      );
    }
    return {
      objects: source.objects,
      rootObjNum,
      infoObjNum: parseRefNumber(source.fields.get("Info")),
      wasCompressed: true,
    };
  }

  const tail = decodeTrailerTail(pdfBytes);
  const rootMatch = /\/Root\s+(\d+)\s+\d+\s+R\b/.exec(tail);
  const infoMatch = /\/Info\s+(\d+)\s+\d+\s+R\b/.exec(tail);
  const rootObjNum = rootMatch?.[1] ? Number.parseInt(rootMatch[1], 10) : 0;
  if (requireRoot && !rootObjNum) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot verify ${label}: PDF trailer is missing /Root.`,
    );
  }
  return {
    objects: topLevel,
    rootObjNum,
    infoObjNum: infoMatch?.[1] ? Number.parseInt(infoMatch[1], 10) : 0,
    wasCompressed: false,
  };
}
