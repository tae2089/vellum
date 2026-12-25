import { decodePdfStringBytes } from "./pdf-dict-strip.js";
import { type parseIndirectObjects, splitObjectStream } from "./pdf-object-parser.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";

function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&amp;/g, "&");
}

function readBalancedLiteralEnd(text: string, openIdx: number): number {
  let depth = 1;
  let i = openIdx + 1;
  while (i < text.length && depth > 0) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    i += 1;
  }
  return i;
}

function decodePdfStringAt(text: string, start: number): string | undefined {
  const ch = text[start];
  if (ch === "(") {
    const end = readBalancedLiteralEnd(text, start);
    return decodePdfStringBytes(text.slice(start, end)).trim() || undefined;
  }
  if (ch === "<" && text[start + 1] !== "<") {
    const closeIdx = text.indexOf(">", start + 1);
    if (closeIdx === -1) return undefined;
    return decodePdfStringBytes(text.slice(start, closeIdx + 1)).trim() || undefined;
  }
  return undefined;
}

/**
 * Reads a PDF dictionary string entry supporting balanced nested parentheses, escapes,
 * hex strings, UTF-16BE, and indirect string references (`/Title 8 0 R`) (#590).
 */
export function readDictTextFieldResolved(
  dictText: string,
  key: string,
  objects: ReturnType<typeof parseIndirectObjects>,
): string | undefined {
  const keyRe = new RegExp(`${key}(?=[\\s(<]|$)\\s*`);
  const match = keyRe.exec(dictText);
  if (!match) return undefined;
  const start = match.index + match[0].length;
  const direct = decodePdfStringAt(dictText, start);
  if (direct !== undefined) return direct;
  const refMatch = /^(\d+)\s+\d+\s+R\b/.exec(dictText.slice(start));
  if (!refMatch?.[1]) return undefined;
  const targetNum = Number.parseInt(refMatch[1], 10);
  const targetObj = objects.find((o) => o.objectNumber === targetNum);
  if (!targetObj) return undefined;
  return decodePdfStringAt(decodeRawLatin1(targetObj.bodyBytes).trim(), 0);
}

function readXmpTagValue(xmpText: string, tag: "dc:title" | "dc:creator"): string | undefined {
  const blockRe = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "i");
  const block = blockRe.exec(xmpText)?.[1];
  if (!block) return undefined;
  const liMatch = /<rdf:li\b[^>]*>([\s\S]*?)<\/rdf:li>/i.exec(block);
  const raw = liMatch?.[1] ?? block.replace(/<[^>]+>/g, "");
  const decoded = unescapeXml(raw).trim();
  return decoded || undefined;
}

function extractCatalogXmpMetadata(
  catalogText: string,
  objects: ReturnType<typeof parseIndirectObjects>,
): { title?: string; author?: string } {
  const metaRef = /\/Metadata\s+(\d+)\s+\d+\s+R\b/.exec(catalogText)?.[1];
  if (!metaRef) return {};
  const metaObj = objects.find((o) => o.objectNumber === Number.parseInt(metaRef, 10));
  if (!metaObj) return {};
  const split = splitObjectStream(metaObj.bodyBytes);
  const rawBytes = split
    ? metaObj.bodyBytes.subarray(split.dataStart, split.dataEnd)
    : metaObj.bodyBytes;
  const xmpText = new TextDecoder("utf-8", { fatal: false }).decode(rawBytes);
  return {
    title: readXmpTagValue(xmpText, "dc:title"),
    author: readXmpTagValue(xmpText, "dc:creator"),
  };
}

/**
 * Strips PDF literal/hex string contents before structural keyword checks so strings
 * like `/Title (Guide to /StructTreeRoot)` never trigger false positives (#591).
 */
export function stripPdfStrings(dictText: string): string {
  let out = "";
  let i = 0;
  while (i < dictText.length) {
    const ch = dictText[i];
    if (ch === "(") {
      i = readBalancedLiteralEnd(dictText, i);
      out += "()";
      continue;
    }
    if (ch === "<" && dictText[i + 1] !== "<") {
      const closeIdx = dictText.indexOf(">", i + 1);
      if (closeIdx !== -1) {
        i = closeIdx + 1;
        out += "<>";
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

export function catalogHasStructTreeRoot(
  objects: ReturnType<typeof parseIndirectObjects>,
  rootObjNum: number,
): boolean {
  const catalogObj = objects.find((o) => o.objectNumber === rootObjNum);
  if (!catalogObj) return false;
  const cleaned = stripPdfStrings(decodeRawLatin1(catalogObj.bodyBytes));
  return /\/StructTreeRoot\s+(?:\d+\s+\d+\s+R|<<)/.test(cleaned);
}

/**
 * Extracts title, author, and language from `/Info` (supporting nested parens & indirect refs, #590),
 * falling back to Catalog `/Metadata` XMP stream across repeated PDF/A conversions (#589).
 */
export function extractPdfASourceMetadata(
  pdfText: string,
  objects: ReturnType<typeof parseIndirectObjects>,
  rootObjNum: number,
): { title?: string; author?: string; language?: string; infoRef?: string } {
  const catalogObj = objects.find((o) => o.objectNumber === rootObjNum);
  const catalogText = catalogObj ? decodeRawLatin1(catalogObj.bodyBytes) : "";
  const language = readDictTextFieldResolved(catalogText, "/Lang", objects);
  const infoRefMatch = [...pdfText.matchAll(/\/Info\s+(\d+)\s+(\d+)\s+R/g)].pop();
  const infoRef = infoRefMatch ? `${infoRefMatch[1]} ${infoRefMatch[2]} R` : undefined;
  const infoObj = infoRefMatch?.[1]
    ? objects.find((o) => o.objectNumber === Number.parseInt(infoRefMatch[1] ?? "0", 10))
    : undefined;
  const infoText = infoObj ? decodeRawLatin1(infoObj.bodyBytes) : "";
  const infoTitle = readDictTextFieldResolved(infoText, "/Title", objects);
  const infoAuthor = readDictTextFieldResolved(infoText, "/Author", objects);
  const xmp = !infoTitle || !infoAuthor ? extractCatalogXmpMetadata(catalogText, objects) : {};
  return {
    title: infoTitle ?? xmp.title,
    author: infoAuthor ?? xmp.author,
    language,
    infoRef,
  };
}
