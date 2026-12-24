import { concatBytes } from "../pdf-crypto.js";
import { parseIndirectObjects } from "../pdf-object-parser.js";

const ASCII_ENCODER = new TextEncoder();

function decodeLatin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i] ?? 0);
  }
  return out;
}

function unescapeSimplePdfLiteral(raw: string): string {
  return raw.replace(/\\([()\\])/g, "$1");
}

function matchesFieldName(dictText: string, redactedNames: ReadonlySet<string>): boolean {
  const lit = /\/T\s*\(([^()\\]*(?:\\.[^()\\]*)*)\)/.exec(dictText);
  if (lit?.[1] && redactedNames.has(unescapeSimplePdfLiteral(lit[1]))) {
    return true;
  }
  const hex = /\/T\s*<([0-9A-Fa-f\s]+)>/.exec(dictText);
  if (!hex?.[1]) return false;
  const cleaned = hex[1].replace(/\s+/g, "");
  if (cleaned.toUpperCase().startsWith("FEFF")) {
    let out = "";
    for (let i = 4; i + 3 < cleaned.length; i += 4) {
      out += String.fromCharCode(Number.parseInt(cleaned.slice(i, i + 4), 16));
    }
    return redactedNames.has(out);
  }
  let out = "";
  for (let i = 0; i + 1 < cleaned.length; i += 2) {
    out += String.fromCharCode(Number.parseInt(cleaned.slice(i, i + 2), 16));
  }
  return redactedNames.has(out);
}

function clearFieldEntries(dictText: string): string {
  return dictText
    .replace(/\/(V|DV|RV)\s*\([^()\\]*(?:\\.[^()\\]*)*\)/g, "/$1 ()")
    .replace(/\/(V|DV|RV)\s*<[0-9A-Fa-f\s]*>/g, "/$1 ()");
}

/**
 * Scrubs `/V`, `/DV`, and `/RV` values on parent or widget field dictionaries whose
 * `/T` name matches a redacted AcroForm widget (#308), then rebuilds the xref table.
 */
export function scrubRedactedFieldValues(
  pdfBytes: Uint8Array,
  redactedFieldNames: ReadonlySet<string>,
): Uint8Array {
  if (redactedFieldNames.size === 0) return pdfBytes;
  const objects = parseIndirectObjects(pdfBytes);
  if (objects.length === 0) return pdfBytes;

  let changed = false;
  const updated = objects.map((obj) => {
    const text = decodeLatin1(obj.bodyBytes);
    if (!matchesFieldName(text, redactedFieldNames)) return obj;
    const scrubbed = clearFieldEntries(text);
    if (scrubbed === text) return obj;
    changed = true;
    return { ...obj, bodyBytes: ASCII_ENCODER.encode(scrubbed) };
  });
  if (!changed) return pdfBytes;

  const fullText = decodeLatin1(pdfBytes);
  const rootMatch = /\/Root\s+(\d+\s+\d+\s+R)/.exec(fullText);
  if (!rootMatch?.[1]) return pdfBytes;
  const infoMatch = /\/Info\s+(\d+\s+\d+\s+R)/.exec(fullText);

  const chunks: Uint8Array[] = [];
  const offsets = new Map<number, number>();
  let cursor = 0;
  let maxObj = 0;
  const push = (chunk: Uint8Array) => {
    chunks.push(chunk);
    cursor += chunk.length;
  };
  push(ASCII_ENCODER.encode("%PDF-1.4\n"));
  for (const obj of updated) {
    offsets.set(obj.objectNumber, cursor);
    if (obj.objectNumber > maxObj) maxObj = obj.objectNumber;
    push(ASCII_ENCODER.encode(`${obj.objectNumber} ${obj.generationNumber} obj`));
    push(obj.bodyBytes);
    push(ASCII_ENCODER.encode("endobj\n"));
  }
  const xrefOffset = cursor;
  const totalSize = maxObj + 1;
  const xref = [`xref\n0 ${totalSize}\n0000000000 65535 f \n`];
  for (let n = 1; n < totalSize; n++) {
    const off = offsets.get(n);
    xref.push(
      off === undefined ? "0000000000 65535 f \n" : `${String(off).padStart(10, "0")} 00000 n \n`,
    );
  }
  const infoPart = infoMatch?.[1] ? `/Info ${infoMatch[1]} ` : "";
  push(ASCII_ENCODER.encode(xref.join("")));
  push(
    ASCII_ENCODER.encode(
      `trailer\n<< /Size ${totalSize} /Root ${rootMatch[1]} ${infoPart}>>\nstartxref\n${xrefOffset}\n%%EOF\n`,
    ),
  );
  return concatBytes(chunks);
}
