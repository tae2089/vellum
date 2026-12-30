const UTF8_ENC = new TextEncoder();

/** Encodes a raw value into a lossless PDF 1.7 §7.3.5 Name token using `#XX` UTF-8 hex escapes. */
export function escapePdfNameToken(raw: string): string {
  const bytes = UTF8_ENC.encode(raw);
  let out = "";
  for (const b of bytes) {
    const isSafeAscii =
      (b >= 0x41 && b <= 0x5a) ||
      (b >= 0x61 && b <= 0x7a) ||
      (b >= 0x30 && b <= 0x39) ||
      b === 0x5f ||
      b === 0x2e ||
      b === 0x2d;
    out += isSafeAscii
      ? String.fromCharCode(b)
      : `#${b.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}
