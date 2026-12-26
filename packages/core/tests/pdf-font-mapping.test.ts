import { describe, expect, it } from "vitest";
import { buildKoreanTestFont } from "../../../tests/e2e/korean-font-fixture.js";
import { convertToPdfA2b, embedUnembeddedFonts } from "../src/index.js";
import { zlibDeflateSync } from "../src/pdf-flate.js";
import { PdfFontMappings } from "../src/pdf-font-mappings.js";
import { parseIndirectObjects, splitObjectStream } from "../src/pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";

const font = new Uint8Array(buildKoreanTestFont());
const limits = { cid: 65_535, ranges: 65_536, entries: 1_048_576 };
const content = "BT /F1 36 Tf 48 100 Td <00010002> Tj ET";

function stream(text: string, compressed = false) {
  const value = compressed ? decodeRawLatin1(zlibDeflateSync(encodeRawLatin1(text))) : text;
  const filter = compressed ? " /Filter /FlateDecode" : "";
  return `<< /Length ${value.length}${filter} >>\nstream\n${value}\nendstream`;
}

function section(kind: "bfchar" | "bfrange", lines: string[]) {
  const blocks: string[] = [];
  for (let i = 0; i < lines.length; i += 100) {
    const group = lines.slice(i, i + 100);
    blocks.push(`${group.length} begin${kind}`, ...group, `end${kind}`);
  }
  return blocks.join("\n");
}

function cmap(body: string) {
  return [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Fixture-UCS def /CMapType 2 def",
    "1 begincodespacerange <0000> <FFFF> endcodespacerange",
    body,
    "endcmap CMapName currentdict /CMap defineresource pop end end",
  ].join("\n");
}

// Identical mappings share one physical /ToUnicode stream. Every font has its
// own CID descendant and still needs to build its own /CIDToGIDMap.
function documentWithFonts(mappings: string[], compressed = false) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "",
    stream(content),
  ];
  const maps = new Map<string, number>();
  const resources: string[] = [];
  for (const [i, body] of mappings.entries()) {
    let map = maps.get(body);
    if (!map) {
      map = objects.push(stream(cmap(body), compressed));
      maps.set(body, map);
    }
    const name = `/Fixture${i + 1}`;
    const type0 = objects.length + 1;
    resources.push(`/F${i + 1} ${type0} 0 R`);
    objects.push(
      `<< /Type /Font /Subtype /Type0 /BaseFont ${name} /Encoding /Identity-H /DescendantFonts [${type0 + 1} 0 R] /ToUnicode ${map} 0 R >>`,
      `<< /Type /Font /Subtype /CIDFontType2 /BaseFont ${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 1000 >>`,
    );
  }
  objects[2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << ${resources.join(" ")} >> >> /Contents 4 0 R >>`;
  let bytes = "%PDF-1.7\n";
  const xref = ["0000000000 65535 f \n"];
  for (const [i, body] of objects.entries()) {
    xref.push(`${String(bytes.length).padStart(10, "0")} 00000 n \n`);
    bytes += `${i + 1} 0 obj\n${body}\nendobj\n`;
  }
  const offset = bytes.length;
  bytes += `xref\n0 ${xref.length}\n${xref.join("")}`;
  bytes += `trailer\n<< /Size ${xref.length} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
  return encodeRawLatin1(bytes);
}

function verifyHangul(pdf: Uint8Array, original: Uint8Array) {
  const active = new Map(
    parseIndirectObjects(pdf).map((object) => [object.objectNumber, object.bodyBytes]),
  );
  function body(id: number) {
    const bytes = active.get(id);
    if (!bytes) throw new Error(`Missing PDF object ${id}`);
    return bytes;
  }
  function data(bytes: Uint8Array) {
    const stream = splitObjectStream(bytes);
    if (!stream) throw new Error("Missing PDF stream");
    return bytes.subarray(stream.dataStart, stream.dataEnd);
  }
  expect(decodeRawLatin1(body(6))).toContain("/Encoding /Identity-H");
  expect(decodeRawLatin1(body(6))).toContain("/ToUnicode 5 0 R");
  expect(decodeRawLatin1(data(body(4)))).toBe(content);
  const sourceMap = parseIndirectObjects(original).find((obj) => obj.objectNumber === 5);
  if (!sourceMap) throw new Error("Missing original ToUnicode map");
  expect(data(body(5))).toEqual(data(sourceMap.bodyBytes));
  const ref = /\/CIDToGIDMap\s+(\d+)\s+0\s+R/.exec(decodeRawLatin1(body(7)));
  const table = data(body(Number(ref?.[1])));
  expect(table.byteLength).toBe(65536 * 2);
  const glyphs = new DataView(table.buffer, table.byteOffset, table.byteLength);
  // buildKoreanTestFont assigns glyph 8 to 한 (U+D55C) and glyph 7 to 글 (U+AE00).
  expect([glyphs.getUint16(2), glyphs.getUint16(4)]).toEqual([8, 7]);
  expect(glyphs.getUint16(0)).toBe(8);
  expect(glyphs.getUint16(65535 * 2)).toBe(7);
}

const operations = {
  embedUnembeddedFonts(bytes: Uint8Array) {
    const embedded = embedUnembeddedFonts(bytes, font);
    expect(embedded.warnings).toEqual([]);
    return { bytes: embedded.bytes, count: embedded.embeddedCount };
  },
  convertToPdfA2b(bytes: Uint8Array) {
    const result = convertToPdfA2b(bytes, { embedFontBytes: font, language: "ko-KR" });
    return { bytes: result.bytes, count: result.embeddedFallbackFontCount };
  },
};

function hex(value: number) {
  return `<${value.toString(16).padStart(4, "0")}>`;
}

function sharedMapping(kind: "ranges" | "entries") {
  if (kind === "ranges") {
    // 64 fonts × 1,024 rows = 65,536 rows.
    const rows = Array.from({ length: 1024 }, (_, i) => `${hex(i)} ${hex(i)} <AE00>`);
    return section("bfrange", rows);
  }
  // The overlapping ranges still require 255 × 64 + 63 writes. One bfchar
  // adds the final entry, giving 16,384 per font and 1,048,576 in 64 fonts.
  const rows = Array.from({ length: 256 }, (_, i) => {
    const start = i * 32 + 1;
    return `${hex(start)} ${hex(start + (i === 255 ? 62 : 63))} <AE00>`;
  });
  return [section("bfchar", ["<0000> <D55C>"]), section("bfrange", rows)].join("\n");
}

for (const [name, run] of Object.entries(operations)) {
  describe(`${name} Identity-H mappings (#1323)`, () => {
    function expectLimit(bytes: Uint8Array, kind: keyof typeof limits) {
      const original = bytes.slice();
      expect(() => run(bytes)).toThrowError(
        expect.objectContaining({
          name: "VellumError",
          code: "PDF_FONT_MAPPING_LIMIT_EXCEEDED",
          details: { kind, limit: limits[kind] },
        }),
      );
      expect(bytes).toEqual(original);
    }

    it.each([
      ["bfchar", ["<0000> <D55C>", "<0001> <D55C>", "<0002> <AE00>", "<FFFF> <AE00>"], false],
      [
        "bfrange",
        [
          "<0000> <0000> <D55C>",
          "<0001> <0001> <D55C>",
          "<0002> <0002> <AE00>",
          "<FFFF> <FFFF> <AE00>",
        ],
        true,
      ],
    ] as const)("keeps 한글 at both CID boundaries using %s", (kind, lines, compressed) => {
      const pdf = documentWithFonts([section(kind, [...lines])], compressed);
      const original = pdf.slice();
      const result = run(pdf);
      expect(result.count).toBe(1);
      verifyHangul(result.bytes, original);
      expect(pdf).toEqual(original);
    });

    it.each([
      ["bfchar", "<010000> <D55C>"],
      ["bfrange", "<FFFF> <010000> <AE00>"],
      ["bfrange", "<010000> <010000> <D55C>"],
    ] as const)("rejects CID 65536 in %s %s", (kind, row) => {
      expectLimit(documentWithFonts([section(kind, [row])]), "cid");
    });

    it.each(["ranges", "entries"] as const)(
      "shares the %s limit across fonts and resets on every call",
      (kind) => {
        const shared = Array<string>(64).fill(sharedMapping(kind));
        const extra =
          kind === "ranges"
            ? section("bfrange", ["<0000> <0000> <D55C>"])
            : section("bfchar", ["<0000> <D55C>"]);
        const exact = documentWithFonts(shared);
        const original = exact.slice();
        expect(run(exact).count).toBe(64);
        expectLimit(documentWithFonts([...shared, extra]), kind);
        expect(run(exact).count).toBe(64);
        expect(exact).toEqual(original);
      },
    );
  });
}

it("preserves the descendant's existing embedded Korean glyphs on a second pass", () => {
  const source = documentWithFonts([section("bfchar", ["<0001> <D55C>", "<0002> <AE00>"])]);
  const first = embedUnembeddedFonts(source, font);
  expect(first.embeddedCount).toBe(1);
  const second = embedUnembeddedFonts(first.bytes, font);
  expect(second.embeddedCount).toBe(0);
  expect(second.bytes).toEqual(first.bytes);
});

it("reads array destinations, comments and padded hex without treating destinations as codes", () => {
  const source = documentWithFonts([
    [
      section("bfrange", ["<0000> <0002> [ <D55C> % first\n<D5 5C> <AE0> ]"]),
      section("bfchar", ["<FFFF> <AE00>"]),
    ].join("\n"),
  ]);
  const result = embedUnembeddedFonts(source, font);
  verifyHangul(result.bytes, source);
});

it("pads the last nibble of source and destination strings and reads UTF-16 pairs", () => {
  const body = section("bfchar", ["<123> <AE0>", "<1231> <D83DDE00>"]);
  const mappings = new PdfFontMappings(new Map(), new Map([[2, encodeRawLatin1(body)]]));
  expect(mappings.read("<< /ToUnicode 2 0 R >>")).toEqual(
    new Map([
      [0x1230, 0xae00],
      [0x1231, 0x1f600],
    ]),
  );
});

it("reports the byte limit before decoding an oversized map", () => {
  const limit = 16 * 1024 * 1024;
  const mappings = new PdfFontMappings(new Map(), new Map([[2, new Uint8Array(limit + 1)]]));
  expect(() => mappings.read("<< /ToUnicode 2 0 R >>")).toThrow(
    expect.objectContaining({
      code: "PDF_FONT_MAPPING_LIMIT_EXCEEDED",
      details: { kind: "bytes", limit },
    }),
  );
});
