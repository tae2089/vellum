import { describe, expect, it } from "vitest";
import { optimizePdfBytes, optimizePdfBytesAsync } from "../src/index.js";
import {
  attachmentDictionary,
  attachmentFields,
  attachmentValue,
} from "../src/pdf-attachment-values.js";
import { formatClassicXref, readClassicSource } from "../src/pdf-classic-xref.js";
import { splitObjectStream } from "../src/pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";

const root = "/Root 1 2 R";
const info = "/Info 5 4 R";
// "endstream" is part of a drawing comment at byte 4. The final CRLF is data.
const drawing = "q\n% endstream endobj\n10  20  30  40 re S\nQ\r\n";
const declared = `/Length ${drawing.length}`;
const literal = "/Label (See /Length 4)";
const nested = "/Params << /Length 4 >>";

function sample({
  trailer = `${root} ${info}`,
  length = declared,
  details = `${literal} ${nested}`,
  contents = "4 3 R",
} = {}) {
  const bodies = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << >> /Contents ${contents} >>`,
    `<< ${details} ${length} >>\nstream\n${drawing}\nendstream`,
    "<< /Title (Test  drawing > 50% of target) /Subject 6 0 R >>",
    "(Example subject)",
    "<< /Label (Unused dictionary) >>",
  ];
  let text = "%PDF-1.7\n";
  const generation = new Map([
    [1, 2],
    [4, 3],
    [5, 4],
  ]);
  const offsets = new Map<number, number>();
  for (const [index, body] of bodies.entries()) {
    const id = index + 1;
    offsets.set(id, text.length);
    text += `${id} ${generation.get(id) ?? 0} obj\n${body}\nendobj\n`;
  }
  const xref = text.length;
  text += formatClassicXref(offsets, generation);
  text += `trailer\n<< /Size 8 ${trailer} >>\nstartxref\n${xref}\n%%EOF\n`;
  return encodeRawLatin1(text);
}

describe.each([
  { name: "optimizePdfBytes", optimize: (bytes: Uint8Array) => optimizePdfBytes(bytes) },
  {
    name: "optimizePdfBytesAsync",
    optimize: (bytes: Uint8Array) => optimizePdfBytesAsync(bytes, { downsampleDpi: 96 }),
  },
])("$name output integrity (#1482)", ({ optimize }) => {
  async function expectOriginal(input: Uint8Array) {
    const before = input.slice();
    const result = await optimize(input);
    expect(input).toEqual(before);
    expect(result.bytes).toEqual(before);
    expect(result.originalSize).toBe(before.length);
    expect(result.optimizedSize).toBe(before.length);
    expect(result.removedObjectCount).toBe(0);
    expect(result.deduplicatedStreamCount ?? 0).toBe(0);
    expect(result.downsampledImageCount ?? 0).toBe(0);
  }

  it.each([
    { title: "no root", trailer: "" },
    { title: "Info alone", trailer: info },
    { title: "missing catalog object", trailer: `/Root 8 0 R ${info}` },
    { title: "non-catalog root", trailer: `/Root 2 0 R ${info}` },
    { title: "wrong catalog generation", trailer: `/Root 1 0 R ${info}` },
    { title: "duplicate root", trailer: `${root} ${root} ${info}` },
    { title: "duplicate root in another spelling", trailer: `${root} /#52oot 1 2 R ${info}` },
    { title: "missing Info object", trailer: `${root} /Info 8 0 R` },
    { title: "wrong Info generation", trailer: `${root} /Info 5 0 R` },
    { title: "duplicate Info", trailer: `${root} ${info} ${info}` },
  ])("retains the original bytes with $title", async ({ trailer }) => {
    await expectOriginal(sample({ trailer }));
  });

  it("retains the original bytes for a stale reference in the page tree", async () => {
    await expectOriginal(sample({ contents: "4 0 R" }));
  });

  it.each([
    { title: "missing", length: "" },
    { title: "short", length: "/Length 4" },
    { title: "long", length: `/Length ${drawing.length + 8}` },
    { title: "ambiguous", length: `/Length 4 ${declared}` },
  ])("retains the original bytes for a $title outer byte count", async ({ length }) => {
    await expectOriginal(sample({ length }));
  });

  it.each([literal, nested, `${nested} ${literal}`])(
    "preserves the complete drawing with %s before its top-level Length",
    async (details) => {
      const input = sample({ details });
      const before = input.slice();
      const result = await optimize(input);
      expect(input).toEqual(before);
      expect(result.removedObjectCount).toBe(1);
      expect(result.optimizedSize).toBe(result.bytes.length);
      const { fields, objects, prevXref } = readClassicSource(result.bytes);
      expect(decodeRawLatin1(result.bytes.subarray(prevXref, prevXref + 4))).toBe("xref");
      expect(fields.get("Root")).toBe("1 2 R");
      expect(fields.get("Info")).toBe("5 4 R");
      const byId = new Map(objects.map((obj) => [obj.objectNumber, obj]));
      expect([...byId.keys()]).toEqual([1, 2, 3, 4, 5, 6]);
      const value = (ref: string | undefined) => attachmentValue(ref, byId);
      const catalog = attachmentFields(value(fields.get("Root")));
      expect(catalog.get("Pages")).toBe("2 0 R");
      expect(attachmentFields(value("2 0 R")).get("Kids")).toBe("[3 0 R]");
      expect(attachmentFields(value("3 0 R")).get("Contents")).toBe("4 3 R");
      const metadata = attachmentFields(value(fields.get("Info")));
      expect(metadata.get("Title")).toBe("(Test  drawing > 50% of target)");
      expect(value(metadata.get("Subject"))).toBe("(Example subject)");
      const stream = byId.get(4);
      if (!stream) throw new Error("Missing drawing stream");
      expect(stream.generationNumber).toBe(3);
      const dictionary = attachmentDictionary(stream);
      expect(dictionary).toContain(details);
      expect(attachmentFields(dictionary).get("Length")).toBe(String(drawing.length));
      const range = splitObjectStream(stream.bodyBytes, drawing.length);
      if (!range) throw new Error("Unexpected drawing length");
      expect(stream.bodyBytes.subarray(range.dataStart, range.dataEnd)).toEqual(
        encodeRawLatin1(drawing),
      );
    },
  );
});
