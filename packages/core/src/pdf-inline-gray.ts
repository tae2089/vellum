import type { PdfColorWork } from "./pdf-color-work.js";
import { skipPdfValue } from "./pdf-dict-strip.js";
import { zlibDeflateSync } from "./pdf-flate.js";
import {
  isSafeImageDimensions,
  MAX_IMAGE_DECODED_BYTES,
  zlibInflatePrefix,
} from "./pdf-flate-inflate.js";
import { cmykToGrayVal, rgbToGrayVal } from "./pdf-flatten-bg.js";
import { pdfNameBytes } from "./pdf-name-entries.js";
import { isPdfWhitespace } from "./pdf-object-bounds.js";
import { decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";

export interface InlineResult {
  uncertain?: boolean;
  end: number;
  replacement?: string;
  warning?: string;
}

interface Field {
  start: number;
  end: number;
  value: string;
}

const aliases = new Map([
  ["Width", "W"],
  ["Height", "H"],
  ["ColorSpace", "CS"],
  ["BitsPerComponent", "BPC"],
  ["ImageMask", "IM"],
  ["Filter", "F"],
  ["DecodeParms", "DP"],
  ["Decode", "D"],
]);
const keys = new Set(aliases.values());
const unsupported = "Unsupported inline image left unchanged.";
const uncertain = "Inline image boundary unavailable. Remaining content left unchanged.";

function gap(text: string, pos: number) {
  while (pos < text.length) {
    if (isPdfWhitespace(text.charCodeAt(pos))) pos++;
    else if (text[pos] === "%") {
      while (pos < text.length && text[pos] !== "\r" && text[pos] !== "\n") pos++;
    } else break;
  }
  return pos;
}

function delimiter(text: string, i: number) {
  return i >= text.length || isPdfWhitespace(text.charCodeAt(i)) || "()<>[]{}/%".includes(text[i]);
}

function wordEnd(text: string, pos: number) {
  while (!delimiter(text, pos)) pos++;
  return pos;
}

function fieldEnd(text: string, start: number) {
  if (text[start] === "/") return wordEnd(text, start + 1);
  if ("(<[".includes(text[start])) return skipPdfValue(text, start);
  return wordEnd(text, start);
}

function header(text: string, start: number, work: PdfColorWork) {
  const fields = new Map<string, Field>();
  let i = gap(text, start + 2);
  while (text[i] === "/") {
    work.spend("steps");
    const keyEnd = wordEnd(text, i + 1);
    const name = pdfNameBytes(text.slice(i + 1, keyEnd));
    const key = aliases.get(name) ?? name;
    const pos = gap(text, keyEnd);
    const end = fieldEnd(text, pos);
    if (end <= pos || end > text.length || fields.has(key)) return;
    if (keys.has(key)) fields.set(key, { start: pos, end, value: text.slice(pos, end) });
    i = gap(text, end);
  }
  if (!text.startsWith("ID", i) || !isPdfWhitespace(text.charCodeAt(i + 2))) return;
  // Exactly one whitespace separator follows ID. The next pixel may be whitespace too.
  const dataStart = i + (text.startsWith("\r\n", i + 2) ? 4 : 3);
  return { fields, dataStart };
}

function endMarker(text: string, dataEnd: number) {
  if (!isPdfWhitespace(text.charCodeAt(dataEnd))) return;
  const at = gap(text, dataEnd);
  if (text.startsWith("EI", at) && delimiter(text, at + 2)) return at + 2;
}

function channelCount(name: string) {
  switch (name) {
    case "/RGB":
    case "/DeviceRGB":
      return 3;
    case "/CMYK":
    case "/DeviceCMYK":
      return 4;
    case "/G":
    case "/DeviceGray":
      return 1;
    default:
      return 0;
  }
}

function layout(fields: Map<string, Field>) {
  const mask = fields.get("IM")?.value === "true";
  const space = fields.get("CS");
  const channels = mask ? 1 : channelCount(pdfNameBytes(space?.value ?? ""));
  const width = Number(fields.get("W")?.value);
  const height = Number(fields.get("H")?.value);
  const bits = Number(fields.get("BPC")?.value ?? (mask ? 1 : 0));
  if (!isSafeImageDimensions(width, height, channels) || ![1, 2, 4, 8, 16].includes(bits)) return;
  const length = Math.ceil((width * channels * bits) / 8) * height;
  if (length > MAX_IMAGE_DECODED_BYTES) return;
  const filter = fields.get("F")?.value ?? "";
  const single = /^\[\s*(\/[^\s\]]+)\s*\]$/.exec(filter)?.[1] ?? filter;
  return { length, channels, bits, space, filter: pdfNameBytes(single) };
}

function readHex(text: string, start: number, length: number) {
  if (text.length - start < length * 2) return;
  const bytes = new Uint8Array(length);
  let count = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === ">") {
      if (Math.ceil(count / 2) === length) return { bytes, end: i + 1 };
      return;
    }
    if (isPdfWhitespace(text.charCodeAt(i))) continue;
    const value = Number.parseInt(text[i], 16);
    if (Number.isNaN(value) || count >= 2 * length) return;
    bytes[count >> 1] |= count % 2 ? value : value << 4;
    count++;
  }
}

function encodeHex(bytes: Uint8Array) {
  const digits = "0123456789ABCDEF";
  const chars = new Uint8Array(2 * bytes.length);
  let offset = 0;
  for (const byte of bytes) {
    chars[offset++] = digits.charCodeAt(byte >> 4);
    chars[offset++] = digits.charCodeAt(byte & 15);
  }
  return `${decodeRawLatin1(chars)}>`;
}

function decode(
  text: string,
  start: number,
  filter: string,
  length: number,
  work: PdfColorWork,
  data?: () => Uint8Array,
) {
  work.spend("imageBytes", length);
  if (!filter) {
    if (start + length > text.length) return;
    const bytes = encodeRawLatin1(text.slice(start, start + length));
    return { bytes, end: start + length, encode: decodeRawLatin1 };
  }
  if (filter === "/AHx" || filter === "/ASCIIHexDecode") {
    const result = readHex(text, start, length);
    if (result) return { ...result, encode: encodeHex };
    return;
  }
  if (filter === "/Fl" || filter === "/FlateDecode") {
    // The scanner supplies one lazily materialized byte view of the entire stream.
    if (!data) work.spend("resourceBytes", text.length - start);
    const input = data ? data().subarray(start) : encodeRawLatin1(text.slice(start));
    const result = zlibInflatePrefix(input, length);
    if (result && result.bytes.length === length) {
      return {
        bytes: result.bytes,
        end: start + result.consumed,
        encode: (bytes: Uint8Array) => decodeRawLatin1(zlibDeflateSync(bytes)),
      };
    }
  }
}

function gray(bytes: Uint8Array, channels: number) {
  const out = new Uint8Array(bytes.length / channels);
  for (let i = 0, dest = 0; i < bytes.length; i += channels) {
    const a = bytes[i] / 255;
    const b = bytes[i + 1] / 255;
    const c = bytes[i + 2] / 255;
    const value =
      channels === 3 ? rgbToGrayVal(a, b, c) : cmykToGrayVal(a, b, c, bytes[i + 3] / 255);
    out[dest++] = Math.round(value * 255);
  }
  return out;
}

/** Never search pixel data for EI. Resume scanning only at a verified end marker. */
export function inlineGray(
  text: string,
  start: number,
  work: PdfColorWork,
  data?: () => Uint8Array,
): InlineResult {
  const stop = { end: text.length, warning: uncertain, uncertain: true };
  const parsed = header(text, start, work);
  if (!parsed) return stop;
  const { fields, dataStart } = parsed;
  const info = layout(fields);
  if (!info) return stop;
  const { length, channels, filter, space, bits } = info;
  const payload = decode(text, dataStart, filter, length, work, data);
  if (!payload) return stop;
  const end = endMarker(text, payload.end);
  if (end === undefined) return stop;
  if (channels === 1) return { end };
  // Decode arrays and predictor parameters describe the original channel layout.
  if (bits !== 8 || !space || fields.has("D") || fields.has("DP"))
    return { end, warning: unsupported };
  const replacement =
    text.slice(start, space.start) +
    "/DeviceGray" +
    text.slice(space.end, dataStart) +
    payload.encode(gray(payload.bytes, channels)) +
    text.slice(payload.end, end);
  return { end, replacement };
}
