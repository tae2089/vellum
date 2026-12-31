import { formatClassicXref, parseRewriteObjects } from "../pdf-classic-xref.js";
import { scanPdfDictEntries } from "../pdf-dict-strip.js";
import { parseAllPdfObjects } from "../pdf-objstm.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";
import { decodePdfStringFull } from "../pdf-string-decode.js";
import { resolveLatestPdfTrailer } from "../pdf-trailer-resolve.js";

function extractNmFromObj(objBody: string): string | null {
  const entry = scanPdfDictEntries(objBody).find((e) => e.decodedKey === "/NM");
  if (!entry) return null;
  const decoded = decodePdfStringFull(objBody.slice(entry.valueStart, entry.valueEnd));
  return decoded.ok ? decoded.value : null;
}

export interface ParsedPdfObj {
  objNum: number;
  gen: number;
  body: string;
}

export function parseTrailerFields(
  pdfBytes: Uint8Array,
  pdfText: string,
): {
  size: number;
  rootRef: string | null;
  infoRef: string | null;
  idArray: string | null;
  encrypt: string | null;
  prevStartXref: number | null;
} {
  const resolved = resolveLatestPdfTrailer(pdfBytes);
  const tail = resolved?.startXref !== undefined ? pdfText.slice(resolved.startXref) : pdfText;
  const trIdx = tail.lastIndexOf("trailer");
  const sizeSlice = trIdx >= 0 ? tail.slice(trIdx + 7) : tail;
  const sizeEntry = scanPdfDictEntries(sizeSlice).find((e) => e.decodedKey === "/Size");
  const size = sizeEntry
    ? Number.parseInt(sizeSlice.slice(sizeEntry.valueStart, sizeEntry.valueEnd).trim(), 10)
    : 0;
  return {
    size: Number.isFinite(size) ? size : 0,
    rootRef: resolved?.rootRef ?? null,
    infoRef: resolved?.infoRef ?? null,
    idArray: resolved?.idRaw ?? null,
    encrypt: resolved?.encryptRaw ?? null,
    prevStartXref: resolved?.startXref ?? null,
  };
}

export interface IncrementalObjUpdate {
  objNum: number;
  gen: number;
  patchedBody: string;
  content: string;
}

export function indexObjectsByNm(pdfBytes: Uint8Array): Map<string, ParsedPdfObj> {
  const nmToObj = new Map<string, ParsedPdfObj>();
  for (const obj of parseAllPdfObjects(pdfBytes)) {
    const body = decodeRawLatin1(obj.bodyBytes);
    const nm = extractNmFromObj(body);
    if (nm && obj.objectNumber > 0) {
      nmToObj.set(nm, { objNum: obj.objectNumber, gen: obj.generationNumber, body });
    }
  }
  return nmToObj;
}

export function appendIncrementalUpdate(
  pdfBytes: Uint8Array,
  trailer: ReturnType<typeof parseTrailerFields>,
  updates: IncrementalObjUpdate[],
): Uint8Array {
  const parts: string[] = [];
  let cursor = pdfBytes.byteLength;
  if (pdfBytes[pdfBytes.byteLength - 1] !== 0x0a) {
    parts.push("\n");
    cursor += 1;
  }
  const offsets: Array<{ objNum: number; gen: number; offset: number }> = [];
  for (const u of updates) {
    offsets.push({ objNum: u.objNum, gen: u.gen, offset: cursor });
    parts.push(u.content);
    cursor += u.content.length;
  }
  const xrefOffset = cursor;
  parts.push("xref\n");
  for (const entry of offsets) {
    parts.push(
      `${entry.objNum} 1\n${String(entry.offset).padStart(10, "0")} ${String(entry.gen).padStart(5, "0")} n \n`,
    );
  }
  const infoPart = trailer.infoRef ? ` /Info ${trailer.infoRef}` : "";
  parts.push(
    `trailer\n<< /Size ${trailer.size} /Root ${trailer.rootRef}${infoPart} /Prev ${trailer.prevStartXref} >>\n`,
  );
  parts.push(`startxref\n${xrefOffset}\n%%EOF\n`);
  const tailBytes = encodeRawLatin1(parts.join(""));
  const combined = new Uint8Array(pdfBytes.byteLength + tailBytes.byteLength);
  combined.set(pdfBytes, 0);
  combined.set(tailBytes, pdfBytes.byteLength);
  return combined;
}

export function rewriteWithPatchedObjects(
  pdfBytes: Uint8Array,
  trailer: ReturnType<typeof parseTrailerFields>,
  updates: IncrementalObjUpdate[],
): Uint8Array {
  const parsed = parseRewriteObjects(pdfBytes);
  const byNum = new Map<number, { gen: number; body: Uint8Array }>();
  for (const obj of parsed) {
    byNum.set(obj.objectNumber, { gen: obj.generationNumber, body: obj.bodyBytes });
  }
  for (const u of updates) {
    byNum.set(u.objNum, { gen: u.gen, body: encodeRawLatin1(u.patchedBody) });
  }
  const objNums = [...byNum.keys()].sort((a, b) => a - b);
  const maxObjNum = objNums.at(-1) ?? 0;
  const version = /^%PDF-(\d\.\d)/.exec(decodeRawLatin1(pdfBytes.subarray(0, 8)))?.[1] ?? "1.4";
  const header = encodeRawLatin1(`%PDF-${version}\n%\xE2\xE3\xCF\xD3\n`);
  const chunks: Uint8Array[] = [header];
  const offsets = new Map<number, number>();
  const generations = new Map<number, number>();
  let cursor = header.byteLength;
  for (const num of objNums) {
    const entry = byNum.get(num);
    if (!entry) continue;
    offsets.set(num, cursor);
    generations.set(num, entry.gen);
    const prefix = encodeRawLatin1(`${num} ${entry.gen} obj\n`);
    const suffix = encodeRawLatin1("\nendobj\n");
    chunks.push(prefix, entry.body, suffix);
    cursor += prefix.byteLength + entry.body.byteLength + suffix.byteLength;
  }
  const xrefOffset = cursor;
  const infoPart = trailer.infoRef ? ` /Info ${trailer.infoRef}` : "";
  const idPart = trailer.idArray ? ` /ID ${trailer.idArray}` : "";
  const encryptPart = trailer.encrypt ? ` /Encrypt ${trailer.encrypt}` : "";
  const tail = encodeRawLatin1(
    `${formatClassicXref(offsets, generations)}trailer\n<< /Size ${Math.max(trailer.size, maxObjNum + 1)} /Root ${trailer.rootRef}${infoPart}${idPart}${encryptPart} >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );
  chunks.push(tail);
  const totalLen = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}
