import { scanPdfDictEntries } from "./pdf-dict-strip.js";

function decodePdfNameToken(name: string): string {
  return name.replace(/#([0-9A-Fa-f]{2})/g, (_m, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

function slicePdfDictForScan(text: string): { text: string; offset: number } {
  let i = 0;
  while (i < text.length && /\s/.test(text[i] ?? "")) i += 1;
  if ((text[i] === "<" && text[i + 1] === "<") || text[i] === "/") {
    return { text, offset: 0 };
  }
  let trailerIdx = -1;
  for (const m of text.matchAll(/\btrailer\s*<</g)) {
    trailerIdx = m.index + m[0].length - 2;
  }
  if (trailerIdx >= 0) {
    return { text: text.slice(trailerIdx), offset: trailerIdx };
  }
  const idx = text.indexOf("<<", i);
  if (idx >= 0) {
    return { text: text.slice(idx), offset: idx };
  }
  return { text, offset: 0 };
}

function findTopLevelEntry(dictText: string, key: string) {
  const target = decodePdfNameToken(key);
  const { text, offset } = slicePdfDictForScan(dictText);
  const entry = scanPdfDictEntries(text).find((e) => e.decodedKey === target);
  return entry ? { text, offset, entry } : null;
}

export function hasTopLevelPdfDictKey(dictText: string, key: string): boolean {
  return findTopLevelEntry(dictText, key) !== null;
}

export function getPdfDictValue(dictText: string, key: string): string | undefined {
  const found = findTopLevelEntry(dictText, key);
  if (!found) return undefined;
  return found.text.slice(found.entry.valueStart, found.entry.valueEnd).trim();
}

export function getPdfDictName(dictText: string, key: string): string | undefined {
  const val = getPdfDictValue(dictText, key);
  if (!val?.startsWith("/")) return undefined;
  const end = val.search(/[\s/<>[\]()%]/);
  const token = end > 0 ? val.slice(0, end) : val;
  return decodePdfNameToken(token);
}

export function getPdfDictRef(dictText: string, key: string): number | undefined {
  const val = getPdfDictValue(dictText, key);
  if (!val) return undefined;
  const match = /^(\d+)\s+\d+\s+R\b/.exec(val);
  return match?.[1] ? Number.parseInt(match[1], 10) : undefined;
}

export function getPdfDictRefString(dictText: string, key: string): string | undefined {
  const val = getPdfDictValue(dictText, key);
  if (!val) return undefined;
  return /^(\d+\s+\d+\s+R)\b/.exec(val)?.[1];
}

export function getPdfDictInt(dictText: string, key: string): number | undefined {
  const val = getPdfDictValue(dictText, key);
  if (!val) return undefined;
  const match = /^(-?\d+)\b/.exec(val);
  return match?.[1] ? Number.parseInt(match[1], 10) : undefined;
}

export function getPdfDictArrayInner(dictText: string, key: string): string | undefined {
  const val = getPdfDictValue(dictText, key);
  if (!val || !val.startsWith("[") || !val.endsWith("]")) return undefined;
  return val.slice(1, -1);
}

export function getPdfDictSubdict(dictText: string, key: string): string | undefined {
  const val = getPdfDictValue(dictText, key);
  if (!val || !val.startsWith("<<") || !val.endsWith(">>")) return undefined;
  return val;
}

export function replaceTopLevelPdfDictEntry(
  dictText: string,
  key: string,
  replacement: string,
): { text: string; replaced: boolean } {
  const found = findTopLevelEntry(dictText, key);
  if (!found) return { text: dictText, replaced: false };
  const start = found.offset + found.entry.keyStart;
  let end = found.offset + found.entry.valueEnd;
  if (replacement === "") {
    while (end < dictText.length && (dictText[end] === " " || dictText[end] === "\t")) {
      end += 1;
    }
  }
  return { text: dictText.slice(0, start) + replacement + dictText.slice(end), replaced: true };
}
