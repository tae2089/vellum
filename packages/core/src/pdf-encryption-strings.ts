import { bytesToHex, zeroizeBytes } from "./pdf-crypto.js";

function parseHexToBytes(hex: string): Uint8Array {
  const cleaned = hex.replace(/\s+/g, "");
  const padded = cleaned.length % 2 === 1 ? `${cleaned}0` : cleaned;
  const out = new Uint8Array(padded.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(padded.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

const SIMPLE_ESCAPES: Record<string, number> = {
  n: 0x0a,
  r: 0x0d,
  t: 0x09,
  b: 0x08,
  f: 0x0c,
};

function isOctalDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= "0" && ch <= "7";
}

function readEscapeByte(raw: string, start: number): { byte: number; nextIndex: number } {
  const ch = raw[start] ?? "";
  const mapped = SIMPLE_ESCAPES[ch];
  if (mapped !== undefined) {
    return { byte: mapped, nextIndex: start };
  }
  if (!isOctalDigit(ch)) {
    return { byte: ch.charCodeAt(0) & 0xff, nextIndex: start };
  }
  let oct = ch;
  let cursor = start;
  while (oct.length < 3 && isOctalDigit(raw[cursor + 1])) {
    cursor++;
    oct += raw[cursor] ?? "";
  }
  return { byte: Number.parseInt(oct, 8) & 0xff, nextIndex: cursor };
}

function unescapePdfLiteral(raw: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== "\\") {
      bytes.push(raw.charCodeAt(i) & 0xff);
      continue;
    }
    if (i + 1 >= raw.length) {
      break;
    }
    const decoded = readEscapeByte(raw, i + 1);
    bytes.push(decoded.byte);
    i = decoded.nextIndex;
  }
  return new Uint8Array(bytes);
}

function findLiteralEnd(text: string, startAfterOpen: number): number {
  let depth = 1;
  let j = startAfterOpen;
  while (j < text.length && depth > 0) {
    const ch = text[j];
    if (ch === "\\") {
      j += 2;
      continue;
    }
    depth += ch === "(" ? 1 : ch === ")" ? -1 : 0;
    j++;
  }
  return j;
}

export type CipherFn = (key: Uint8Array, data: Uint8Array) => Uint8Array;

export function encryptDictStrings(dictText: string, objKey: Uint8Array, cipher: CipherFn): string {
  let out = "";
  let i = 0;
  while (i < dictText.length) {
    const ch = dictText[i];
    if (ch === "(") {
      const end = findLiteralEnd(dictText, i + 1);
      const plainBytes = unescapePdfLiteral(dictText.slice(i + 1, end - 1));
      try {
        const encrypted = cipher(objKey, plainBytes);
        out += `<${bytesToHex(encrypted).toUpperCase()}>`;
      } finally {
        zeroizeBytes(plainBytes);
      }
      i = end;
      continue;
    }
    if (ch === "<" && dictText[i + 1] === "<") {
      out += "<<";
      i += 2;
      continue;
    }
    if (ch === ">" && dictText[i + 1] === ">") {
      out += ">>";
      i += 2;
      continue;
    }
    if (ch === "<") {
      const closeIdx = dictText.indexOf(">", i + 1);
      if (closeIdx !== -1) {
        const plainBytes = parseHexToBytes(dictText.slice(i + 1, closeIdx));
        try {
          const encrypted = cipher(objKey, plainBytes);
          out += `<${bytesToHex(encrypted).toUpperCase()}>`;
        } finally {
          zeroizeBytes(plainBytes);
        }
        i = closeIdx + 1;
        continue;
      }
    }
    out += ch;
    i++;
  }
  return out;
}
