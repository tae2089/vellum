// Measured with PDFium 162 on a Type 1 /Helvetica font using /WinAnsiEncoding.
// For each encoded byte, pass FPDFText_GetUnicode's result to FPDFFont_GetGlyphWidth
// at size 1000 and round to the nearest integer.
// biome-ignore format: keep each 16-byte range on one row for comparison with encoded PDF text
const WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, // 0x20–0x2f
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, // 0x30–0x3f
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, // 0x40–0x4f
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, // 0x50–0x5f
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, // 0x60–0x6f
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584, 350, // 0x70–0x7f
  667, 350, 222, 556, 333, 1000, 556, 556, 333, 1000, 667, 333, 1000, 350, 611, 350, // 0x80–0x8f
  350, 222, 222, 333, 333, 350, 556, 1000, 333, 1000, 500, 366, 944, 350, 500, 667, // 0x90–0x9f
  278, 333, 556, 556, 556, 556, 260, 556, 333, 737, 370, 612, 584, 333, 737, 333, // 0xa0–0xaf
  400, 584, 333, 333, 333, 556, 537, 278, 333, 333, 365, 612, 834, 834, 834, 611, // 0xb0–0xbf
  667, 667, 667, 667, 667, 667, 1000, 722, 667, 667, 667, 667, 278, 278, 278, 278, // 0xc0–0xcf
  722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611, // 0xd0–0xdf
  556, 556, 556, 556, 556, 556, 889, 500, 556, 556, 556, 556, 278, 278, 278, 278, // 0xe0–0xef
  556, 556, 556, 556, 556, 556, 556, 584, 611, 556, 556, 556, 556, 500, 556, 500, // 0xf0–0xff
] as const;

/** Adobe Core 14 Helvetica-Bold advance widths (1/1000 em) for printable ASCII 0x20..0x7E (#1548). */
const HELVETICA_BOLD_WIDTHS: readonly number[] = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667,
  611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556,
  278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];

/** Advance in thousandths of an em. Unsupported bytes use the width of a digit. */
export function helveticaWidth1000(byte: number, bold = false): number {
  return (bold ? HELVETICA_BOLD_WIDTHS : WIDTHS)[byte - 0x20] ?? 556;
}

// PDF WinAnsi shares the printable Windows-1252 mappings between 0x80 and 0x9f.
const WIN_ANSI_EXTENSION = new TextDecoder("windows-1252").decode(
  Uint8Array.from({ length: 0x20 }, (_, index) => 0x80 + index),
);

/** Returns a measured Helvetica advance only if the character maps to a printable WinAnsi byte. */
export function helveticaUnicodeWidth1000(character: string): number | undefined {
  if (character.length !== 1) return undefined;
  const code = character.charCodeAt(0);
  if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) {
    return helveticaWidth1000(code);
  }
  // Skip Windows-1252 control characters and undefined mappings.
  if (code <= 0xff || code === 0xfffd) return undefined;
  const extension = WIN_ANSI_EXTENSION.indexOf(character);
  return extension < 0 ? undefined : helveticaWidth1000(0x80 + extension);
}
