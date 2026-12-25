import { type PdfComplianceReport, validatePdfCompliance } from "./compliance.js";
import { concatBytes } from "./pdf-crypto.js";
import { stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";
import { parseIndirectObjects, splitObjectStream } from "./pdf-object-parser.js";
import { assertUnencryptedPdf } from "./pdf-page-tree.js";
import { decodeRawLatin1, decodeTrailerTail, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { auditPdfTransparency } from "./pdf-ua-tagger.js";
import { convertToPdfA2b, type PdfAConvertOptions } from "./pdfa-converter.js";

const PDF_HEADER_17 = encodeRawLatin1("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");
const UTF8_ENC = new TextEncoder();

export interface PdfA3bAttachment {
  fileName: string;
  mimeType: string;
  relationship?: "Source" | "Data" | "Alternative" | "Supplement" | "Unspecified";
  bytes: Uint8Array;
}

export interface PdfA3bConvertOptions extends PdfAConvertOptions {
  attachments?: readonly PdfA3bAttachment[];
}

export interface PdfA3bConvertResult {
  bytes: Uint8Array;
  part: "3";
  conformance: "B";
  attachmentCount: number;
  report: PdfComplianceReport;
}

function escapePdfStr(s: string): string {
  return s.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

function flattenDictTransparency(dict: string): { dict: string; changed: boolean } {
  let out = dict;
  let changed = false;
  if (/\/SMask\s+(?!\/None\b)/.test(out)) {
    out = stripBalancedPdfDictEntry(out, "/SMask").text.replace(/>>\s*$/, " /SMask /None >>");
    changed = true;
  }
  out = out.replace(/\/CA\s+([0-9.]+)/g, (_m, v: string) => {
    if (Number.parseFloat(v) < 1) {
      changed = true;
      return "/CA 1";
    }
    return `/CA ${v}`;
  });
  out = out.replace(/\/ca\s+([0-9.]+)/g, (_m, v: string) => {
    if (Number.parseFloat(v) < 1) {
      changed = true;
      return "/ca 1";
    }
    return `/ca ${v}`;
  });
  out = out.replace(/\/BM\s*\/([A-Za-z]+)/g, (_m, mode: string) => {
    if (mode !== "Normal" && mode !== "Compatible") {
      changed = true;
      return "/BM /Normal";
    }
    return `/BM /${mode}`;
  });
  if (/\/S\s*\/Transparency\b/.test(out)) {
    out = out.replace(/\/S\s*\/Transparency\b/g, "/S /Flattened");
    changed = true;
  }
  return { dict: out, changed };
}

function rebuildPdfWithTransform(
  pdfBytes: Uint8Array,
  transform: (
    objNum: number,
    dict: string,
    streamData: Uint8Array | null,
  ) => { dict: string; streamData: Uint8Array | null },
): Uint8Array {
  assertUnencryptedPdf(pdfBytes, "flatten/color-convert PDF");
  const tail = decodeTrailerTail(pdfBytes);
  const rootObjNum = Number.parseInt(/\/Root\s+(\d+)\s+\d+\s+R/.exec(tail)?.[1] ?? "1", 10);
  const objects = parseIndirectObjects(pdfBytes);
  const chunks: Uint8Array[] = [PDF_HEADER_17];
  const offsets = new Map<number, number>();
  let cursor = PDF_HEADER_17.byteLength;
  let maxId = rootObjNum;

  for (const obj of objects) {
    maxId = Math.max(maxId, obj.objectNumber);
    const sp = splitObjectStream(obj.bodyBytes);
    const rawDict = decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes);
    const rawData = sp ? obj.bodyBytes.subarray(sp.dataStart, sp.dataEnd) : null;
    const next = transform(obj.objectNumber, rawDict, rawData);
    let nextDict = next.dict;
    if (next.streamData !== null) {
      nextDict = stripBalancedPdfDictEntry(nextDict, "/Length").text.replace(
        />>\s*$/,
        ` /Length ${next.streamData.byteLength} >>`,
      );
    }
    offsets.set(obj.objectNumber, cursor);
    const head = encodeRawLatin1(`${obj.objectNumber} ${obj.generationNumber} obj\n${nextDict}`);
    chunks.push(head);
    cursor += head.byteLength;
    if (next.streamData !== null) {
      const sHead = encodeRawLatin1("\nstream\n");
      const sTail = encodeRawLatin1("\nendstream\nendobj\n");
      chunks.push(sHead, next.streamData, sTail);
      cursor += sHead.byteLength + next.streamData.byteLength + sTail.byteLength;
    } else {
      const end = encodeRawLatin1("\nendobj\n");
      chunks.push(end);
      cursor += end.byteLength;
    }
  }

  const size = maxId + 1;
  const xrefOff = cursor;
  const lines = [`xref\n0 ${size}\n0000000000 65535 f \n`];
  for (let i = 1; i < size; i++) {
    const off = offsets.get(i);
    lines.push(
      off !== undefined ? `${String(off).padStart(10, "0")} 00000 n \n` : "0000000000 65535 f \n",
    );
  }
  lines.push(
    `trailer\n<< /Size ${size} /Root ${rootObjNum} 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`,
  );
  chunks.push(encodeRawLatin1(lines.join("")));
  return concatBytes(chunks);
}

/** Flattens transparency entries (`/SMask`, `/CA`/`/ca`, `/BM`, `/S /Transparency`) (#759). */
export function flattenPdfTransparency(pdfBytes: Uint8Array): {
  bytes: Uint8Array;
  flattenedCount: number;
  remainingFindings: number;
} {
  let flattenedCount = 0;
  const bytes = rebuildPdfWithTransform(pdfBytes, (_id, dict, streamData) => {
    const res = flattenDictTransparency(dict);
    if (res.changed) flattenedCount += 1;
    return { dict: res.dict, streamData };
  });
  return {
    bytes,
    flattenedCount,
    remainingFindings: auditPdfTransparency(bytes).length,
  };
}

function rgbToGray(r: number, g: number, b: number): string {
  const luma = Math.max(0, Math.min(1, 0.2126 * r + 0.7152 * g + 0.0722 * b));
  return luma.toFixed(3);
}

function rgbToCmyk(r: number, g: number, b: number): string {
  const k = 1 - Math.max(r, g, b);
  if (k >= 0.9999) return "0.000 0.000 0.000 1.000";
  const denom = 1 - k;
  const c = ((1 - r - k) / denom).toFixed(3);
  const m = ((1 - g - k) / denom).toFixed(3);
  const y = ((1 - b - k) / denom).toFixed(3);
  return `${c} ${m} ${y} ${k.toFixed(3)}`;
}

/** Converts RGB color operators inside uncompressed content streams to Grayscale or CMYK (#759). */
export function convertPdfColorSpace(
  pdfBytes: Uint8Array,
  target: "grayscale" | "cmyk",
): { bytes: Uint8Array; convertedOperatorCount: number } {
  let convertedOperatorCount = 0;
  const rgbOpRe = /([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)\s+(rg|RG)\b/g;

  const bytes = rebuildPdfWithTransform(pdfBytes, (_id, dict, streamData) => {
    if (!streamData || /\/Filter\b/.test(dict)) return { dict, streamData };
    const text = decodeRawLatin1(streamData);
    if (!rgbOpRe.test(text)) return { dict, streamData };
    rgbOpRe.lastIndex = 0;
    const nextText = text.replace(rgbOpRe, (_m, rs: string, gs: string, bs: string, op: string) => {
      const r = Number.parseFloat(rs);
      const g = Number.parseFloat(gs);
      const b = Number.parseFloat(bs);
      convertedOperatorCount += 1;
      if (target === "grayscale") {
        return `${rgbToGray(r, g, b)} ${op === "rg" ? "g" : "G"}`;
      }
      return `${rgbToCmyk(r, g, b)} ${op === "rg" ? "k" : "K"}`;
    });
    return { dict, streamData: encodeRawLatin1(nextText) };
  });
  return { bytes, convertedOperatorCount };
}

/**
 * Converts a PDF to **PDF/A-3b** (`pdfaid:part=3`, `conformance=B`) with optional
 * Associated Files (`/AF`, `/AFRelationship`, `/EmbeddedFiles`) (#759).
 */
export function convertToPdfA3b(
  pdfBytes: Uint8Array,
  options: PdfA3bConvertOptions = {},
): PdfA3bConvertResult {
  const base = convertToPdfA2b(pdfBytes, options);
  const attachments = options.attachments ?? [];
  const upgraded = rebuildPdfWithTransform(base.bytes, (id, dict, streamData) => {
    if (id === base.metadataObjectNumber && streamData) {
      const xml = decodeRawLatin1(streamData)
        .replace('pdfaid:part="2"', 'pdfaid:part="3"')
        .replace("<pdfaid:part>2</pdfaid:part>", "<pdfaid:part>3</pdfaid:part>");
      return { dict, streamData: encodeRawLatin1(xml) };
    }
    return { dict, streamData };
  });
  if (attachments.length === 0) {
    return {
      bytes: upgraded,
      part: "3",
      conformance: "B",
      attachmentCount: 0,
      report: validatePdfCompliance(upgraded),
    };
  }

  const tail = decodeTrailerTail(upgraded);
  const rootNum = Number.parseInt(/\/Root\s+(\d+)\s+\d+\s+R/.exec(tail)?.[1] ?? "1", 10);
  const objects = parseIndirectObjects(upgraded);
  const maxExisting = objects.reduce((acc, o) => Math.max(acc, o.objectNumber), rootNum);
  const prevXref = Number.parseInt([...tail.matchAll(/startxref\s+(\d+)/g)].pop()?.[1] ?? "-1", 10);

  let nextId = maxExisting + 1;
  const chunks: Uint8Array[] = [upgraded];
  let offset = upgraded.byteLength;
  const push = (b: Uint8Array) => {
    chunks.push(b);
    offset += b.byteLength;
  };
  if (upgraded[upgraded.length - 1] !== 0x0a) push(UTF8_ENC.encode("\n"));

  const entries: { id: number; off: number }[] = [];
  const addObj = (id: number, body: string) => {
    entries.push({ id, off: offset });
    push(encodeRawLatin1(`${id} 0 obj\n${body}\nendobj\n`));
  };
  const addStream = (id: number, dict: string, data: Uint8Array) => {
    entries.push({ id, off: offset });
    push(encodeRawLatin1(`${id} 0 obj\n${dict}\nstream\n`));
    push(data);
    push(encodeRawLatin1("\nendstream\nendobj\n"));
  };

  const namePairs: string[] = [];
  const afRefs: string[] = [];
  for (const att of attachments) {
    const efId = nextId++;
    const fsId = nextId++;
    const mime = att.mimeType.replaceAll("/", "#2F");
    addStream(
      efId,
      `<< /Type /EmbeddedFile /Subtype /${mime} /Length ${att.bytes.byteLength} >>`,
      att.bytes,
    );
    const escName = escapePdfStr(att.fileName);
    const rel = att.relationship ?? "Unspecified";
    addObj(
      fsId,
      `<< /Type /Filespec /F (${escName}) /UF (${escName}) /AFRelationship /${rel} /EF << /F ${efId} 0 R /UF ${efId} 0 R >> >>`,
    );
    namePairs.push(`(${escName}) ${fsId} 0 R`);
    afRefs.push(`${fsId} 0 R`);
  }

  const namesId = nextId++;
  addObj(namesId, `<< /EmbeddedFiles << /Names [${namePairs.join(" ")}] >> >>`);
  const rootObj = objects.find((o) => o.objectNumber === rootNum);
  const rawCat = rootObj ? decodeRawLatin1(rootObj.bodyBytes).trim() : "<< /Type /Catalog >>";
  const nextCat = stripBalancedPdfDictEntry(
    stripBalancedPdfDictEntry(rawCat, "/Names").text,
    "/AF",
  ).text.replace(/>>\s*$/, ` /Names ${namesId} 0 R /AF [${afRefs.join(" ")}] >>`);
  addObj(rootNum, nextCat);

  entries.sort((a, b) => a.id - b.id);
  const xrefOff = offset;
  let xref = "xref\n";
  for (let i = 0; i < entries.length; ) {
    const startId = entries[i]?.id ?? 0;
    let j = i + 1;
    while (j < entries.length && entries[j]?.id === (entries[j - 1]?.id ?? 0) + 1) j += 1;
    xref += `${startId} ${j - i}\n`;
    for (let k = i; k < j; k++)
      xref += `${String(entries[k]?.off ?? 0).padStart(10, "0")} 00000 n \n`;
    i = j;
  }
  const prev = prevXref >= 0 ? ` /Prev ${prevXref}` : "";
  xref += `trailer\n<< /Size ${nextId} /Root ${rootNum} 0 R${prev} >>\nstartxref\n${xrefOff}\n%%EOF\n`;
  push(UTF8_ENC.encode(xref));
  const bytes = concatBytes(chunks);
  return {
    bytes,
    part: "3",
    conformance: "B",
    attachmentCount: attachments.length,
    report: validatePdfCompliance(bytes),
  };
}
