export interface PdfAttachment {
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
  description: string;
  data: Uint8Array;
  compressed: boolean;
}

function bytesToLatin1String(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 8192) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  }
  return parts.join("");
}

function decodeHexString(hexRaw: string): string {
  const hex = hexRaw.replace(/\s+/g, "");
  const padded = hex.length % 2 === 1 ? `${hex}0` : hex;
  const bytes = new Uint8Array(padded.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  return bytesToLatin1String(bytes);
}

const ESCAPE_MAP: Record<string, number> = {
  n: 0x0a,
  r: 0x0d,
  t: 0x09,
  b: 0x08,
  f: 0x0c,
};

function readPdfEscape(dict: string, slashIdx: number, out: number[]): number {
  const next = dict[slashIdx + 1] ?? "";
  if (next === "\r" && dict[slashIdx + 2] === "\n") return slashIdx + 3;
  if (next === "\n" || next === "\r") return slashIdx + 2;
  const mapped = ESCAPE_MAP[next];
  if (mapped !== undefined) {
    out.push(mapped);
    return slashIdx + 2;
  }
  if (/[0-7]/.test(next)) {
    const oct = /^[0-7]{1,3}/.exec(dict.slice(slashIdx + 1))?.[0] ?? "";
    out.push(Number.parseInt(oct, 8) & 0xff);
    return slashIdx + 1 + oct.length;
  }
  out.push((next.charCodeAt(0) || 0) & 0xff);
  return slashIdx + 2;
}

function parsePdfLiteralBytes(dict: string, openParenIdx: number): Uint8Array {
  const out: number[] = [];
  let depth = 1;
  let i = openParenIdx + 1;
  while (i < dict.length && depth > 0) {
    const ch = dict[i] ?? "";
    if (ch === "\\") {
      i = readPdfEscape(dict, i, out);
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) break;
    }
    out.push(ch.charCodeAt(0) & 0xff);
    i += 1;
  }
  return new Uint8Array(out);
}

function readPdfStringField(dict: string, key: string): string {
  const keyMatch = new RegExp(`/${key}\\s*([(<])`).exec(dict);
  if (!keyMatch?.[1]) return "";
  const tokenIdx = keyMatch.index + keyMatch[0].length - 1;
  if (keyMatch[1] === "(") {
    const bytes = parsePdfLiteralBytes(dict, tokenIdx);
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
      return new TextDecoder("utf-16be").decode(bytes.subarray(2));
    }
    return bytesToLatin1String(bytes);
  }
  const closeIdx = dict.indexOf(">", tokenIdx + 1);
  if (closeIdx === -1) return "";
  return decodeHexString(dict.slice(tokenIdx + 1, closeIdx));
}

function decodePdfName(raw: string): string {
  return raw.replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) =>
    String.fromCharCode(Number.parseInt(h, 16)),
  );
}

function findBalancedDictEnd(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length - 1; i++) {
    if (text[i] === "<" && text[i + 1] === "<") {
      depth += 1;
      i += 1;
    } else if (text[i] === ">" && text[i + 1] === ">") {
      depth -= 1;
      i += 1;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

function findObjectSlice(
  bytes: Uint8Array,
  text: string,
  objNum: number,
): { start: number; end: number; header: string } | null {
  const regex = new RegExp(`(?:^|\\r|\\n)${objNum}\\s+0\\s+obj\\b`);
  const match = regex.exec(text);
  if (!match) return null;
  const objStart = match.index + match[0].length;
  const dictOpen = text.indexOf("<<", objStart);
  const dictEnd = dictOpen === -1 ? -1 : findBalancedDictEnd(text, dictOpen);
  const searchAfter = dictEnd !== -1 ? dictEnd : objStart;

  const afterDict = text.slice(searchAfter);
  const streamKeywordMatch = /^\s*stream(?:\r\n|\r|\n)/.exec(afterDict);
  if (!streamKeywordMatch) {
    const endObjIdx = text.indexOf("endobj", searchAfter);
    if (endObjIdx === -1) return null;
    return { start: objStart, end: objStart, header: text.slice(objStart, endObjIdx) };
  }

  const streamIdx = searchAfter + afterDict.indexOf("stream");
  const header = text.slice(objStart, streamIdx);
  let dataStart = streamIdx + 6;
  if (bytes[dataStart] === 0x0d && bytes[dataStart + 1] === 0x0a) dataStart += 2;
  else if (bytes[dataStart] === 0x0a || bytes[dataStart] === 0x0d) dataStart += 1;

  const lenMatch = /\/Length\s+(\d+)(?!\s+\d+\s+R)\b/.exec(header);
  if (lenMatch?.[1]) {
    const len = Number.parseInt(lenMatch[1], 10);
    if (Number.isFinite(len) && dataStart + len <= bytes.length) {
      return { start: dataStart, end: dataStart + len, header };
    }
  }

  const endMarker = /\r?\n?endstream\s+endobj/.exec(text.slice(dataStart));
  if (!endMarker) return null;
  return { start: dataStart, end: dataStart + endMarker.index, header };
}

async function tryInflateFlate(raw: Uint8Array): Promise<{ data: Uint8Array; inflated: boolean }> {
  if (typeof DecompressionStream === "undefined") {
    return { data: raw, inflated: false };
  }
  try {
    const stream = new Blob([raw.slice()]).stream().pipeThrough(new DecompressionStream("deflate"));
    const buf = await new Response(stream).arrayBuffer();
    return { data: new Uint8Array(buf), inflated: true };
  } catch {
    return { data: raw, inflated: false };
  }
}

export async function extractPdfAttachments(bytes: Uint8Array): Promise<PdfAttachment[]> {
  const text = bytesToLatin1String(bytes);
  const filespecRegex = /(\d+)\s+0\s+obj\b([\s\S]*?)endobj/g;
  const attachments: PdfAttachment[] = [];

  for (const match of text.matchAll(filespecRegex)) {
    const body = match[2] ?? "";
    if (!body.includes("/Filespec") && !body.includes("/EF")) continue;
    const efMatch = /\/EF\s*<<[\s\S]*?\/(?:UF|F)\s+(\d+)\s+0\s+R/.exec(body);
    if (!efMatch?.[1]) continue;

    const streamObjNum = Number.parseInt(efMatch[1], 10);
    const streamSlice = findObjectSlice(bytes, text, streamObjNum);
    if (!streamSlice) continue;

    const fileName =
      readPdfStringField(body, "UF") ||
      readPdfStringField(body, "F") ||
      `attachment-${streamObjNum}.bin`;
    const description = readPdfStringField(body, "Desc");
    const subtypeMatch = /\/Subtype\s*\/([^\s/<>[\]()]+)/.exec(streamSlice.header);
    const mimeType = subtypeMatch?.[1]
      ? decodePdfName(subtypeMatch[1])
      : "application/octet-stream";

    const rawBytes = bytes.slice(streamSlice.start, streamSlice.end);
    const isFlate = /\/Filter\s*\/FlateDecode/.test(streamSlice.header);
    let data: Uint8Array = rawBytes;
    let compressed = false;

    if (isFlate) {
      const result = await tryInflateFlate(rawBytes);
      data = result.data;
      compressed = !result.inflated;
    }

    attachments.push({
      id: `att-${streamObjNum}`,
      fileName,
      mimeType,
      size: data.byteLength,
      description,
      data,
      compressed,
    });
  }

  return attachments;
}

export function formatAttachmentSize(sizeBytes: number): string {
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB`;
}
