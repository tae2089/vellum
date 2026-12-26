const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

const CHARSET_ALIASES: Record<string, string> = {
  "ks_c_5601-1987": "euc-kr",
  "ks_c_5601-1989": "euc-kr",
  ksc5601: "euc-kr",
  cp949: "euc-kr",
  uhc: "euc-kr",
  "x-mac-korean": "euc-kr",
  latin1: "iso-8859-1",
  "us-ascii": "utf-8",
  ascii: "utf-8",
};

function decodeIso2022Kr(bytes: Uint8Array): string {
  const out: number[] = [];
  let inHangul = false;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] ?? 0;
    if (b === 0x1b && bytes[i + 1] === 0x24 && bytes[i + 2] === 0x29 && bytes[i + 3] === 0x43) {
      i += 3;
      continue;
    }
    if (b === 0x0e) {
      inHangul = true;
      continue;
    }
    if (b === 0x0f) {
      inHangul = false;
      continue;
    }
    if (inHangul && b >= 0x21 && b <= 0x7e && i + 1 < bytes.length) {
      out.push(b | 0x80, (bytes[i + 1] ?? 0) | 0x80);
      i += 1;
      continue;
    }
    out.push(b);
  }
  return new TextDecoder("euc-kr", { fatal: false }).decode(new Uint8Array(out));
}

export function decodeBytesWithCharset(bytes: Uint8Array, charset?: string): string {
  const raw = (charset ?? "utf-8").trim().toLowerCase();
  if (raw === "iso-2022-kr" || raw === "csiso2022kr") return decodeIso2022Kr(bytes);
  const mapped = CHARSET_ALIASES[raw] ?? raw;
  try {
    return new TextDecoder(mapped, { fatal: false }).decode(bytes);
  } catch {
    return utf8Decoder.decode(bytes);
  }
}

function isBase64Line(line: string): boolean {
  const t = line.trim();
  return t.length > 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(t);
}

export function decodeBase64Bytes(raw: string): Uint8Array {
  const cleaned = raw.replace(/\s+/g, "");
  try {
    const bin = atob(cleaned);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    // Decode leading valid base64 block and preserve plain-text mailing-list footer (#928).
    const lines = raw.split(/\r?\n/);
    let splitIdx = 0;
    while (splitIdx < lines.length) {
      const line = lines[splitIdx]?.trim() ?? "";
      if (!line) {
        splitIdx += 1;
        continue;
      }
      if (!isBase64Line(line)) break;
      splitIdx += 1;
    }
    const b64Part = lines.slice(0, splitIdx).join("").replace(/\s+/g, "");
    if (!b64Part) throw new Error("No valid base64 prefix");
    const bin = atob(b64Part);
    const tailText = lines.slice(splitIdx).join("\n");
    const tailBytes = tailText ? new TextEncoder().encode(`\n${tailText}`) : new Uint8Array(0);
    const out = new Uint8Array(bin.length + tailBytes.byteLength);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    out.set(tailBytes, bin.length);
    return out;
  }
}

export function decodeQuotedPrintableBytes(raw: string): Uint8Array {
  const unfolded = raw.replace(/=\r?\n/g, "");
  const out: number[] = [];
  for (let i = 0; i < unfolded.length; i++) {
    const ch = unfolded[i];
    if (ch === "=" && i + 2 < unfolded.length) {
      const hex = unfolded.slice(i + 1, i + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        out.push(Number.parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    out.push(unfolded.charCodeAt(i) & 0xff);
  }
  return new Uint8Array(out);
}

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

/**
 * Decodes RFC 2047 encoded-words, merging raw bytes of adjacent words that share the
 * same charset so split multi-byte UTF-8/EUC-KR sequences decode cleanly. (#480)
 */
export function decodeRfc2047Word(value: string): string {
  const re = /=\?([^?]+)\?([BbQq])\?([^?]+)\?=/g;
  let result = "";
  let lastIndex = 0;
  let pendingCharset: string | null = null;
  let pendingChunks: Uint8Array[] = [];

  const flush = () => {
    if (pendingCharset !== null && pendingChunks.length > 0) {
      result += decodeBytesWithCharset(concatBytes(pendingChunks), pendingCharset);
    }
    pendingCharset = null;
    pendingChunks = [];
  };

  for (const match of value.matchAll(re)) {
    const matchIndex = match.index ?? 0;
    const gap = value.slice(lastIndex, matchIndex);
    const charset = String(match[1] ?? "utf-8")
      .trim()
      .toLowerCase();
    const encoding = String(match[2] ?? "B").toUpperCase();
    const payload = String(match[3] ?? "");
    const isWhitespaceOnlyGap = pendingCharset !== null && /^\s*$/.test(gap);

    if (!isWhitespaceOnlyGap || charset !== pendingCharset) {
      flush();
      if (!isWhitespaceOnlyGap) result += gap;
    }

    try {
      const bytes =
        encoding === "B"
          ? decodeBase64Bytes(payload)
          : decodeQuotedPrintableBytes(payload.replaceAll("_", " "));
      pendingCharset = charset;
      pendingChunks.push(bytes);
    } catch {
      flush();
      result += payload;
    }
    lastIndex = matchIndex + match[0].length;
  }

  flush();
  result += value.slice(lastIndex);
  return result;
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

/**
 * Extracts an RFC 2231 extended parameter (`filename*` or `filename*0*`/`filename*1*` continuations). (#480)
 */
export function extractRfc2231Param(headerValue: string, paramName: string): string | undefined {
  const escaped = paramName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const singleRe = new RegExp(`(?:^|;)\\s*${escaped}\\*\\s*=\\s*("[^"]*"|[^;]+)`, "i");
  const single = singleRe.exec(headerValue);
  if (single?.[1]) {
    const raw = stripOuterQuotes(single[1]);
    const split = splitRfc2231CharsetAndValue(raw);
    return decodeBytesWithCharset(
      percentDecodeToBytes(split ? split.value : raw),
      split ? split.charset : "utf-8",
    );
  }

  const parts: Array<{ idx: number; encoded: boolean; value: string }> = [];
  const contRe = new RegExp(`(?:^|;)\\s*${escaped}\\*(\\d+)(\\*?)\\s*=\\s*("[^"]*"|[^;]+)`, "gi");
  for (const m of headerValue.matchAll(contRe)) {
    parts.push({
      idx: Number.parseInt(m[1] ?? "0", 10),
      encoded: m[2] === "*",
      value: stripOuterQuotes(m[3] ?? ""),
    });
  }
  return parts.length > 0 ? decodeRfc2231Parts(parts) : undefined;
}

const UTF8_STRICT = new TextDecoder("utf-8", { fatal: true });

function latin1Bytes(raw: string): Uint8Array {
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i) & 0xff;
  return out;
}

export function decodePartBody(body: string, transferEncoding: string): Uint8Array {
  const enc = transferEncoding.toLowerCase();
  if (enc.includes("base64")) {
    try {
      return decodeBase64Bytes(body);
    } catch {
      return latin1Bytes(body);
    }
  }
  if (enc.includes("quoted-printable")) return decodeQuotedPrintableBytes(body);
  return latin1Bytes(body);
}

/**
 * Decodes raw header bytes as UTF-8 when valid, falling back to the message's `Content-Type`
 * charset (e.g. `euc-kr`) when unencoded non-UTF-8 bytes are present (#1480).
 */
export function decodeHeaderValueWithCharset(rawVal: string, fallbackCharset?: string): string {
  let hasHigh = false;
  for (let i = 0; i < rawVal.length; i++) {
    if (rawVal.charCodeAt(i) >= 0x80) {
      hasHigh = true;
      break;
    }
  }
  if (!hasHigh) return decodeRfc2047Word(rawVal);
  const bytes = latin1Bytes(rawVal);
  try {
    return decodeRfc2047Word(UTF8_STRICT.decode(bytes));
  } catch {
    return decodeRfc2047Word(decodeBytesWithCharset(bytes, fallbackCharset ?? "utf-8"));
  }
}

/**
 * Splits a multipart MIME body strictly on standalone boundary lines so inline occurrences
 * such as `A--PartB` are preserved intact (#1223).
 */
export function splitMultipartBody(
  rawBody: string,
  boundary: string,
): { chunks: string[]; complete: boolean } {
  const escaped = boundary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?:^|\\r?\\n)--${escaped}(--)?[ \\t]*(?=\\r?\\n|$)`, "g");
  const chunks: string[] = [];
  let partStart = -1;
  for (const m of rawBody.matchAll(re)) {
    const matchStart = m.index ?? 0;
    const isClosing = m[1] === "--";
    if (partStart >= 0) chunks.push(rawBody.slice(partStart, matchStart));
    if (isClosing) return { chunks, complete: partStart >= 0 };
    partStart = matchStart + m[0].length;
  }
  if (partStart >= 0) chunks.push(rawBody.slice(partStart));
  return { chunks, complete: false };
}
