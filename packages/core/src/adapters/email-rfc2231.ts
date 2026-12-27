import { decodeBytesWithCharset } from "./email-mime-decode.js";

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function percentDecodeToBytes(input: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < input.length; i++) {
    if (input[i] === "%" && i + 2 < input.length) {
      const hex = input.slice(i + 1, i + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        out.push(Number.parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    out.push(input.charCodeAt(i) & 0xff);
  }
  return new Uint8Array(out);
}

function stripOuterQuotes(val: string): string {
  const trimmed = val.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function splitRfc2231CharsetAndValue(raw: string): { charset: string; value: string } | null {
  const q1 = raw.indexOf("'");
  const q2 = q1 >= 0 ? raw.indexOf("'", q1 + 1) : -1;
  if (q1 < 0 || q2 <= q1) return null;
  return { charset: raw.slice(0, q1) || "utf-8", value: raw.slice(q2 + 1) };
}

function decodeRfc2231Parts(
  parts: Array<{ idx: number; encoded: boolean; value: string }>,
): string {
  parts.sort((a, b) => a.idx - b.idx);
  let charset = "utf-8";
  const byteChunks: Uint8Array[] = [];
  for (const part of parts) {
    let val = part.value;
    if (part.idx === 0 && part.encoded) {
      const split = splitRfc2231CharsetAndValue(val);
      if (split) {
        charset = split.charset;
        val = split.value;
      }
    }
    if (part.encoded) {
      byteChunks.push(percentDecodeToBytes(val));
      continue;
    }
    const ascii = new Uint8Array(val.length);
    for (let i = 0; i < val.length; i++) ascii[i] = val.charCodeAt(i) & 0xff;
    byteChunks.push(ascii);
  }
  return decodeBytesWithCharset(concatBytes(byteChunks), charset);
}

function readRfc2231Val(s: string, pos: number): { val: string; next: number } {
  let i = pos;
  while (i < s.length && (s.charCodeAt(i) === 32 || s.charCodeAt(i) === 9)) i += 1;
  if (s.charCodeAt(i) === 34) {
    const endQuote = s.indexOf('"', i + 1);
    const val = endQuote >= 0 ? s.slice(i + 1, endQuote) : s.slice(i + 1);
    const semi = s.indexOf(";", endQuote >= 0 ? endQuote + 1 : s.length);
    return { val, next: semi >= 0 ? semi : s.length };
  }
  const semi = s.indexOf(";", i);
  const end = semi >= 0 ? semi : s.length;
  return { val: stripOuterQuotes(s.slice(i, end)), next: end };
}

function readParamEntry(headerValue: string, pos: number) {
  let i = pos;
  while (i < headerValue.length && [59, 32, 9].includes(headerValue.charCodeAt(i))) i += 1;
  const keyStart = i;
  while (i < headerValue.length) {
    const c = headerValue.charCodeAt(i);
    if (c === 61 || c === 59) break;
    i += 1;
  }
  if (i >= headerValue.length || headerValue.charCodeAt(i) !== 61) return null;
  const key = headerValue.slice(keyStart, i).trim().toLowerCase();
  const { val, next } = readRfc2231Val(headerValue, i + 1);
  return { key, val, next };
}

function decodeSingleRfc2231(rawVal: string): string {
  const split = splitRfc2231CharsetAndValue(rawVal);
  return decodeBytesWithCharset(
    percentDecodeToBytes(split ? split.value : rawVal),
    split ? split.charset : "utf-8",
  );
}

/**
 * Extracts an RFC 2231 extended parameter (`filename*` or `filename*0*`/`filename*1*` continuations)
 * in a single linear O(n) pass (#480, #1626).
 */
export function extractRfc2231Param(headerValue: string, paramName: string): string | undefined {
  const prefix = `${paramName.toLowerCase()}*`;
  const parts: Array<{ idx: number; encoded: boolean; value: string }> = [];
  let i = 0;
  while (i < headerValue.length) {
    const entry = readParamEntry(headerValue, i);
    if (!entry) {
      const semi = headerValue.indexOf(";", i);
      if (semi < 0) break;
      i = semi + 1;
      continue;
    }
    i = entry.next;
    if (!entry.key.startsWith(prefix)) continue;
    const suffix = entry.key.slice(prefix.length);
    if (suffix === "") return decodeSingleRfc2231(entry.val);
    const encoded = suffix.endsWith("*");
    const numStr = encoded ? suffix.slice(0, -1) : suffix;
    if (/^\d+$/.test(numStr))
      parts.push({ idx: Number.parseInt(numStr, 10), encoded, value: entry.val });
  }
  return parts.length > 0 ? decodeRfc2231Parts(parts) : undefined;
}
