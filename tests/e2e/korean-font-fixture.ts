/** Synthetic, non-embedded CID font with an explicit UCS-2 text mapping. */
export const koreanFontText = "한글 Abc 12";

function stream(value: string): string {
  return `<< /Length ${value.length} >>\nstream\n${value}\nendstream`;
}

/** 600 × 240 pt. At 1× the Korean cells start at x = 80 and 152, baseline y = 150. */
export function buildKoreanFontPdf(): Buffer {
  const codes = [...koreanFontText].map((c) => c.charCodeAt(0).toString(16).padStart(4, "0"));
  const distinct = [...new Set(codes)];
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 240] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    stream(`BT /F1 72 Tf 80 90 Td <${codes.join("")}> Tj ET`),
    "<< /Type /Font /Subtype /Type0 /BaseFont /HYSMyeongJo-Medium /Encoding /UniKS-UCS2-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>",
    "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /HYSMyeongJo-Medium /CIDSystemInfo << /Registry (Adobe) /Ordering (Korea1) /Supplement 1 >> /FontDescriptor 8 0 R /DW 1000 /W [1 126 600] >>",
    stream(
      [
        "/CIDInit /ProcSet findresource begin",
        "12 dict begin",
        "begincmap",
        "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
        "/CMapName /VellumSample-UCS def",
        "/CMapType 2 def",
        "1 begincodespacerange",
        "<0000> <ffff>",
        "endcodespacerange",
        `${distinct.length} beginbfchar`,
        ...distinct.map((code) => `<${code}> <${code}>`),
        "endbfchar",
        "endcmap",
        "CMapName currentdict /CMap defineresource pop",
        "end",
        "end",
      ].join("\n"),
    ),
    "<< /Type /FontDescriptor /FontName /HYSMyeongJo-Medium /Flags 4 /FontBBox [0 -100 1000 900] /Ascent 900 /Descent -100 /CapHeight 720 /ItalicAngle 0 /StemV 80 >>",
  ];
  let pdf = "%PDF-1.7\n";
  const entries = ["0000000000 65535 f "];
  for (const [i, body] of objects.entries()) {
    entries.push(`${String(pdf.length).padStart(10, "0")} 00000 n `);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${entries.length}\n${entries.join("\n")}\n`;
  pdf += `trailer\n<< /Size ${entries.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "ascii");
}

// Original polygon outlines, in 1000 units per em. No installed fonts or external
// artwork. Each contour is a sequence of alternating x and y coordinates.
const outlines: [string, number[][]][] = [
  [" ", []],
  [
    "1",
    [
      [
        95, 550, 290, 720, 360, 720, 360, 90, 520, 90, 520, 0, 95, 0, 95, 90, 255, 90, 255, 565,
        155, 480,
      ],
    ],
  ],
  [
    "2",
    [
      [
        60, 550, 160, 720, 420, 720, 540, 610, 540, 465, 195, 95, 540, 95, 540, 0, 60, 0, 60, 90,
        435, 500, 435, 565, 375, 625, 215, 625, 145, 505,
      ],
    ],
  ],
  [
    "A",
    [
      [25, 0, 240, 720, 360, 720, 575, 0, 465, 0, 410, 185, 190, 185, 135, 0],
      [215, 280, 385, 280, 300, 590],
    ],
  ],
  [
    "b",
    [
      [70, 0, 70, 720, 170, 720, 170, 510, 410, 510, 535, 385, 535, 125, 410, 0],
      [170, 90, 365, 90, 435, 160, 435, 350, 365, 420, 170, 420],
    ],
  ],
  [
    "c",
    [
      [
        525, 95, 415, 0, 175, 0, 55, 120, 55, 390, 175, 510, 415, 510, 525, 420, 465, 350, 380, 420,
        215, 420, 155, 355, 155, 155, 215, 90, 380, 90, 465, 165,
      ],
    ],
  ],
  [
    "글",
    [
      [150, 755, 150, 840, 820, 840, 820, 550, 730, 550, 730, 755],
      [60, 415, 60, 500, 935, 500, 935, 415],
      [
        160, 350, 820, 350, 820, 124, 245, 124, 245, 48, 825, 48, 825, -27, 160, -27, 160, 199, 735,
        199, 735, 275, 160, 275,
      ],
    ],
  ],
  [
    "한",
    [
      [240, 760, 240, 845, 420, 845, 420, 760],
      [70, 635, 70, 715, 590, 715, 590, 635],
      [130, 360, 130, 490, 235, 590, 425, 590, 530, 490, 530, 360, 425, 260, 235, 260],
      [220, 395, 275, 340, 385, 340, 440, 395, 440, 455, 385, 510, 275, 510, 220, 455],
      [675, 175, 675, 840, 765, 840, 765, 550, 925, 550, 925, 465, 765, 465, 765, 175],
      [165, 195, 255, 195, 255, 60, 800, 60, 800, -25, 165, -25],
    ],
  ],
];

function words(...values: number[]): Buffer {
  const bytes = Buffer.alloc(values.length * 2);
  for (const [i, v] of values.entries()) bytes.writeUInt16BE(v & 0xffff, i * 2);
  return bytes;
}

function longs(...values: number[]): Buffer {
  const bytes = Buffer.alloc(values.length * 4);
  for (const [i, v] of values.entries()) bytes.writeUInt32BE(v >>> 0, i * 4);
  return bytes;
}

function pad(data: Buffer): Buffer {
  return Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)]);
}

function glyph(contours: number[][]) {
  const points = contours.flat();
  const x = points.filter((_, i) => i % 2 === 0);
  const y = points.filter((_, i) => i % 2 === 1);
  const left = x.length ? Math.min(...x) : 0;
  const deltas = (values: number[]) => words(...values.map((v, i) => v - (values[i - 1] ?? 0)));
  let last = -1;
  const ends = contours.map((contour) => {
    last += contour.length / 2;
    return last;
  });
  const data = x.length
    ? pad(
        Buffer.concat([
          words(contours.length, left, Math.min(...y), Math.max(...x), Math.max(...y), ...ends, 0),
          Buffer.alloc(x.length, 1), // On-curve points, signed 16-bit deltas.
          deltas(x),
          deltas(y),
        ]),
      )
    : Buffer.alloc(0);
  return { data, left, points: x.length, contours: contours.length };
}

function characterMap(codes: number[]): Buffer {
  // Format 4, one segment per code point and a mandatory terminal sentinel.
  const keys = [...codes, 0xffff];
  const n = keys.length;
  const power = 2 ** Math.floor(Math.log2(n));
  return Buffer.concat([
    words(0, 1, 3, 1),
    longs(12),
    words(4, 16 + 8 * n, 0, 2 * n, 2 * power, Math.log2(power), 2 * (n - power)),
    words(...keys, 0, ...keys),
    words(...codes.map((code, i) => i + 1 - code), 1),
    Buffer.alloc(2 * n),
  ]);
}

function names(family: string): Buffer {
  const labels = [
    family,
    "Regular",
    `${family} 1`,
    `${family} Regular`,
    "Version 1.0",
    `${family.replaceAll(" ", "")}-Regular`,
  ];
  const strings = labels.map((name) => Buffer.from(name, "utf16le").swap16());
  let offset = 0;
  const entries = strings.map((value, i) => {
    const entry = words(3, 1, 0x409, i + 1, value.length, offset);
    offset += value.length;
    return entry;
  });
  return Buffer.concat([words(0, strings.length, 6 + 12 * strings.length), ...entries, ...strings]);
}

function checksum(bytes: Buffer): number {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 4) sum += bytes.readUInt32BE(i);
  return sum >>> 0;
}

/** Deterministic TrueType font covering only the sample, plus empty .notdef. */
export function buildKoreanTestFont(): Buffer {
  return buildSampleFont(true);
}

/** A valid Latin subset with no Hangul outlines or Hangul cmap entries. */
export function buildLatinTestFont(): Buffer {
  return buildSampleFont(false);
}

function buildSampleFont(includeHangul: boolean): Buffer {
  const selected = outlines.filter(([c]) => includeHangul || c.charCodeAt(0) < 128);
  const codes = selected.map(([c]) => c.charCodeAt(0));
  const glyphs = [glyph([]), ...selected.map(([, paths]) => glyph(paths))];
  const offsets = [0];
  let size = 0;
  for (const g of glyphs) {
    size += g.data.length;
    offsets.push(size);
  }
  const version = longs(0x10000);
  const tables = new Map([
    [
      "OS/2",
      Buffer.concat([
        words(
          0,
          includeHangul ? 700 : 600,
          400,
          5,
          0,
          650,
          600,
          0,
          75,
          650,
          600,
          0,
          350,
          50,
          250,
          0,
        ),
        Buffer.alloc(10),
        longs(1, includeHangul ? 1 << 24 : 0, 0, 0),
        Buffer.from("VELL"),
        words(0x40, 32, Math.max(...codes), 900, -100, 0, 900, 100),
      ]),
    ],
    ["cmap", characterMap(codes)],
    ["glyf", Buffer.concat(glyphs.map((g) => g.data))],
    [
      "head",
      Buffer.concat([
        version,
        version,
        longs(0, 0x5f0f3cf5),
        words(3, 1000),
        longs(0, 3786912000, 0, 3786912000),
        includeHangul ? words(25, -27, 935, 845) : words(25, 0, 575, 720),
        words(0, 8, 2, 1, 0),
      ]),
    ],
    [
      "hhea",
      Buffer.concat([
        version,
        words(900, -100, 0, includeHangul ? 1000 : 600, 25, 25, includeHangul ? 935 : 575),
        words(1, 0, 0, 0, 0, 0, 0, 0, glyphs.length),
      ]),
    ],
    [
      "hmtx",
      Buffer.concat(glyphs.map((g, i) => words((codes[i - 1] ?? 0) > 127 ? 1000 : 600, g.left))),
    ],
    ["loca", longs(...offsets)],
    [
      "maxp",
      Buffer.concat([
        version,
        words(
          glyphs.length,
          Math.max(...glyphs.map((g) => g.points)),
          Math.max(...glyphs.map((g) => g.contours)),
          0,
          0,
          1,
        ),
        Buffer.alloc(16),
      ]),
    ],
    ["name", names(includeHangul ? "Vellum Sample" : "Vellum Latin")],
    ["post", longs(0x30000, 0, 0, 0, 0, 0, 0, 0)],
  ]);
  const header = Buffer.concat([version, words(tables.size, 128, 3, 16 * tables.size - 128)]);
  const directory = [];
  const body = [];
  let offset = header.length + 16 * tables.size;
  let adjustment = 0;
  for (const [tag, raw] of tables) {
    const bytes = pad(raw);
    if (tag === "head") adjustment = offset + 8;
    directory.push(Buffer.from(tag), longs(checksum(bytes), offset, raw.length));
    body.push(bytes);
    offset += bytes.length;
  }
  const font = Buffer.concat([header, ...directory, ...body]);
  font.writeUInt32BE((0xb1b0afba - checksum(font)) >>> 0, adjustment);
  return font;
}
