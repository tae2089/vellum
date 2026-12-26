import { describe, expect, it } from "vitest";
import { buildKoreanTestFont } from "../../../tests/e2e/korean-font-fixture.js";
import {
  convertPdfColorSpace,
  convertToPdfA2b,
  convertToPdfA3b,
  embedUnembeddedFonts,
  flattenPdfTransparency,
  listPdfAttachments,
  optimizePdfBytes,
  sanitizePdfDocument,
  tagPdfForPdfUa,
} from "../src/index.js";
import { attachmentArrayItems } from "../src/pdf-attachment-paths.js";
import {
  attachmentDictionary,
  attachmentFields,
  attachmentReference,
  attachmentValue,
  type PdfObjectMap,
} from "../src/pdf-attachment-values.js";
import { formatClassicXref } from "../src/pdf-classic-xref.js";
import { decodePdfStringBytes, encodePdfUnicodeString } from "../src/pdf-dict-strip.js";
import { parseIndirectObjects, splitObjectStream } from "../src/pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";

const font = new Uint8Array(buildKoreanTestFont());
const direct = { title: "Edition (one)", author: "Sample Author" };
const korean = { title: "한글 문서 (초판)", author: "예시 작성자" };
const ids = "[<00112233445566778899AABBCCDDEEFF><102132435465768798A9BACBDCEDFE0F>]";
const literalIds = "[(first]id-1234567)(second-id-\x8012345)]";

interface Sample {
  name: string;
  info?: "direct" | "indirect";
  id?: string;
  inherited?: boolean;
}

const cases: Sample[] = [
  { name: "direct text and hex IDs", info: "direct", id: ids },
  { name: "indirect Korean text and literal IDs", info: "indirect", id: literalIds },
  { name: "metadata inherited via Prev", info: "indirect", id: literalIds, inherited: true },
  { name: "Info only", info: "direct" },
  { name: "ID only", id: ids },
  { name: "no Info or ID" },
];

function sample({ info, id, inherited }: Sample) {
  let text = "%PDF-1.7\n";
  const offsets = new Map<number, number>();
  const generations = new Map<number, number>();
  function add(number: number, generation: number, body: string) {
    offsets.set(number, text.length);
    generations.set(number, generation);
    text += `${number} ${generation} obj\n${body}\nendobj\n`;
  }
  add(1, 2, "<< /Type /Catalog /Pages 2 0 R >>");
  add(2, 0, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  add(
    3,
    0,
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 5 1 R >> >> /Contents 4 0 R >>",
  );
  const content = "1 0 0 rg BT /F1 18 Tf 20 100 Td (A) Tj ET";
  add(4, 0, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  add(5, 1, "<< /Type /Font /Subtype /TrueType /BaseFont /Fixture /Encoding /WinAnsiEncoding >>");
  if (info === "direct") {
    add(
      6,
      3,
      `<< /Title ${encodePdfUnicodeString(direct.title)} /Author ${encodePdfUnicodeString(direct.author)} >>`,
    );
  } else if (info === "indirect") {
    add(6, 3, "<< /Title 7 4 R /Author 8 2 R >>");
    add(7, 4, encodePdfUnicodeString(korean.title));
    add(8, 2, encodePdfUnicodeString(korean.author));
  }
  const xref = text.length;
  const header = `/Size ${offsets.size + 1} /Root 1 2 R`;
  text += formatClassicXref(offsets, generations);
  text += `trailer\n<< ${header}${info ? " /Info 6 3 R" : ""}${id ? ` /ID ${id}` : ""} >>\nstartxref\n${xref}\n%%EOF\n`;
  if (inherited) {
    const later = text.length;
    text += "xref\n0 1\n0000000000 65535 f \n";
    text += `trailer\n<< ${header} /Prev ${xref} >>\nstartxref\n${later}\n%%EOF\n`;
  }
  return encodeRawLatin1(text);
}

// Read only the table explicitly named by the final startxref. Following Prev
// here would hide omitted fields in the new revision of incremental writers.
function finalTrailer(bytes: Uint8Array) {
  const text = decodeRawLatin1(bytes);
  const start = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(text);
  if (!start) throw new Error("Missing final startxref");
  const table = text.slice(Number(start[1]), start.index);
  expect(table).toMatch(/^xref\s/);
  const dictionary = /trailer\s*(<<[\s\S]*>>)\s*$/.exec(table)?.[1];
  if (!dictionary) throw new Error("Missing final trailer dictionary");
  const fields = attachmentFields(dictionary);
  expect(fields.get("Root")).toBe("1 2 R");
  if (fields.has("Prev")) {
    const previous = Number(fields.get("Prev"));
    expect(previous).toBeLessThan(Number(start[1]));
    expect(text.slice(previous, previous + 4)).toBe("xref");
  }
  return fields;
}

function checkInfo(objects: PdfObjectMap, ref: string | undefined, info?: Sample["info"]) {
  if (!info) {
    expect(ref).toBeUndefined();
    return;
  }
  expect(ref).toBe("6 3 R");
  const obj = attachmentReference(ref, objects);
  if (!obj) throw new Error("Missing the referenced Info generation");
  const fields = attachmentFields(attachmentDictionary(obj));
  const source = info === "direct" ? direct : korean;
  expect(decodePdfStringBytes(attachmentValue(fields.get("Title"), objects))).toBe(source.title);
  expect(decodePdfStringBytes(attachmentValue(fields.get("Author"), objects))).toBe(source.author);
}

function checkIds(raw: string | undefined, expected?: string) {
  if (!expected) {
    expect(raw).toBeUndefined();
    return;
  }
  const read = (array: string) => [...attachmentArrayItems(array)].map(decodePdfStringBytes);
  const values = read(raw ?? "");
  expect(values).toHaveLength(2);
  expect(values).toEqual(read(expected));
}

function checkXmp(objects: PdfObjectMap, info: NonNullable<Sample["info"]>) {
  const catalog = objects.get(1);
  if (!catalog) throw new Error("Missing catalog");
  const metadata = attachmentFields(attachmentDictionary(catalog)).get("Metadata");
  const stream = attachmentReference(metadata, objects);
  if (!stream) throw new Error("Missing PDF/A metadata");
  const split = splitObjectStream(stream.bodyBytes);
  if (!split) throw new Error("Missing XMP stream");
  const xml = new TextDecoder().decode(stream.bodyBytes.subarray(split.dataStart, split.dataEnd));
  const source = info === "direct" ? direct : korean;
  expect(xml.match(/<dc:title>([\s\S]*?)<\/dc:title>/)?.[1]).toContain(source.title);
  expect(xml.match(/<dc:creator>([\s\S]*?)<\/dc:creator>/)?.[1]).toContain(source.author);
}

interface Operation {
  name: string;
  convert: (source: Uint8Array) => Uint8Array;
  pdfa?: boolean;
  incremental?: boolean;
}

const operations: Operation[] = [
  { name: "optimize", convert: (bytes) => optimizePdfBytes(bytes).bytes },
  { name: "flatten", convert: (bytes) => flattenPdfTransparency(bytes).bytes },
  {
    name: "grayscale",
    convert(bytes) {
      const result = convertPdfColorSpace(bytes, "grayscale");
      expect(result.convertedOperatorCount).toBeGreaterThan(0);
      return result.bytes;
    },
  },
  { name: "PDF/A-2b", pdfa: true, convert: (bytes) => convertToPdfA2b(bytes).bytes },
  {
    name: "PDF/A-2b with font embedding",
    pdfa: true,
    incremental: true,
    convert(bytes) {
      const result = convertToPdfA2b(bytes, { embedFontBytes: font });
      expect(result.embeddedFallbackFontCount).toBe(1);
      return result.bytes;
    },
  },
  { name: "PDF/A-3b", pdfa: true, convert: (bytes) => convertToPdfA3b(bytes).bytes },
  {
    name: "PDF/A-3b with an attachment",
    pdfa: true,
    incremental: true,
    convert(bytes) {
      const file = { fileName: "data.txt", mimeType: "text/plain", bytes: encodeRawLatin1("A") };
      const result = convertToPdfA3b(bytes, { attachments: [file] });
      expect(listPdfAttachments(result.bytes).map((item) => item.fileName)).toEqual(["data.txt"]);
      return result.bytes;
    },
  },
  { name: "PDF/UA tagging", incremental: true, convert: (bytes) => tagPdfForPdfUa(bytes) },
  {
    name: "font embedding",
    incremental: true,
    convert(bytes) {
      const result = embedUnembeddedFonts(bytes, font);
      expect(result.embeddedCount).toBe(1);
      return result.bytes;
    },
  },
];

describe("classic PDF conversion metadata (#1163)", () => {
  for (const operation of operations) {
    it.each(cases)(`${operation.name} preserves $name in the final trailer`, (fixture) => {
      const input = sample(fixture);
      const original = input.slice();
      const bytes = operation.convert(input);
      expect(input).toEqual(original);
      const fields = finalTrailer(bytes);
      expect(fields.has("Prev")).toBe(operation.incremental ?? false);
      const objects = new Map(parseIndirectObjects(bytes).map((obj) => [obj.objectNumber, obj]));
      checkInfo(objects, fields.get("Info"), fixture.info);
      checkIds(fields.get("ID"), fixture.id);
      if (operation.pdfa && fixture.info) checkXmp(objects, fixture.info);
    });
  }

  it("still removes metadata, indirect strings and identifiers when explicitly sanitized", () => {
    const input = sample({ name: "sanitize", info: "indirect", id: literalIds });
    const result = sanitizePdfDocument(input, { categories: ["metadata"] });
    expect(result.removedCategories).toContain("metadata");
    const fields = finalTrailer(result.bytes);
    expect(fields.has("Info")).toBe(false);
    expect(fields.has("ID")).toBe(false);
    expect(parseIndirectObjects(result.bytes).map((obj) => obj.objectNumber)).toEqual([
      1, 2, 3, 4, 5,
    ]);
  });
});

it.each([
  ["/Info 6 3 R", "/Info 6 1 R"],
  ["/Title 7 4 R", "/Title 7 2 R"],
])("does not copy a different generation of %s into PDF/A XMP", (ref, stale) => {
  const original = sample({ name: "generation", info: "indirect" });
  const input = encodeRawLatin1(decodeRawLatin1(original).replace(ref, stale));
  const { bytes } = convertToPdfA2b(input);
  expect(new TextDecoder().decode(bytes)).not.toContain(korean.title);
  if (ref.startsWith("/Info")) expect(finalTrailer(bytes).has("Info")).toBe(false);
});
