import { describe, expect, it } from "vitest";
import { applyHeadersFootersAndBates } from "../src/index.js";
import {
  attachmentFields,
  attachmentReference,
  attachmentValue,
  pdfDictionaryEntries,
} from "../src/pdf-attachment-values.js";
import { formatClassicXref, readIncrementalSource } from "../src/pdf-classic-xref.js";
import { pdfNameBytes } from "../src/pdf-name-entries.js";
import { splitObjectStream } from "../src/pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { pdfReferenceStrings } from "../src/pdf-reference-scan.js";

interface Page {
  font: string;
  resources?: string;
  resourceKey?: string;
}

const courier = "<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>";

function sample(pages: readonly Page[], inherited?: string, extra: readonly string[] = []) {
  const bodies = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "",
    courier,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>",
    ...extra,
  ];
  const kids = pages.map(({ font, resources, resourceKey = "Resources" }, index) => {
    const text = `BT /${font} 12 Tf 30 100 Td (Sample ${index + 1}) Tj ET`;
    const stream = bodies.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
    const local = resources ? ` /${resourceKey} ${resources}` : "";
    const page = bodies.push(`<< /Type /Page /Parent 2 0 R${local} /Contents ${stream} 0 R >>`);
    return `${page} 0 R`;
  });
  const shared = inherited ? ` /Resources ${inherited}` : "";
  bodies[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${kids.length} /MediaBox [0 0 500 700]${shared} >>`;
  const offsets = new Map<number, number>();
  let pdf = "%PDF-1.7\n";
  for (const [index, body] of bodies.entries()) {
    offsets.set(index + 1, pdf.length);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += formatClassicXref(offsets);
  pdf += `trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return encodeRawLatin1(pdf);
}

// Reopen the active page dictionaries. The original PDF still appears verbatim
// in an incremental save, so a search of the raw bytes could miss a lost entry.
function reopen(bytes: Uint8Array) {
  const { objects } = readIncrementalSource(bytes);
  const byId = new Map(objects.map((obj) => [obj.objectNumber, obj]));
  const resolve = (raw?: string) => attachmentValue(raw, byId);
  const pages = attachmentFields(resolve("2 0 R"));
  return pdfReferenceStrings(pages.get("Kids") ?? "").map((ref) => {
    const page = attachmentFields(resolve(ref));
    expect(
      [...pdfDictionaryEntries(resolve(ref))].filter((e) => pdfNameBytes(e.name) === "Resources")
        .length,
    ).toBeLessThanOrEqual(1);
    const resources = attachmentFields(
      resolve(page.get("Resources") ?? page.get("Resourc#65s") ?? pages.get("Resources")),
    );
    const fonts = [
      ...pdfDictionaryEntries(resolve(resources.get("Font") ?? resources.get("F#6fnt"))),
    ].map(({ name, value }) => ({
      name: pdfNameBytes(name),
      value,
      base: attachmentFields(resolve(value)).get("BaseFont"),
    }));
    const streams = pdfReferenceStrings(page.get("Contents") ?? "").map((reference) => {
      const obj = attachmentReference(reference, byId);
      if (!obj) throw new Error("Missing page content");
      const split = splitObjectStream(obj.bodyBytes);
      if (!split) throw new Error("Missing stream");
      return decodeRawLatin1(obj.bodyBytes.subarray(split.dataStart, split.dataEnd));
    });
    return { fonts, streams };
  });
}

function stamp(source: Uint8Array, expectedName: string) {
  const before = reopen(source);
  const result = applyHeadersFootersAndBates(source, { prefix: "Doc-", digits: 1 });
  const after = reopen(result.bytes);
  expect(before.length).toBeGreaterThan(0);
  expect(after).toHaveLength(before.length);
  const addedRefs = new Set<string>();
  for (const [index, page] of after.entries()) {
    const original = before[index];
    const added = page.fonts.filter(({ name }) => name === expectedName);
    expect(added).toEqual([
      { name: expectedName, value: expect.stringMatching(/^\d+ 0 R$/), base: "/Helvetica" },
    ]);
    addedRefs.add(added[0].value);
    expect(page.fonts.filter(({ name }) => name !== expectedName)).toStrictEqual(original.fonts);
    for (const content of original.streams) expect(page.streams).toContain(content);
    const overlay = page.streams.at(-1);
    expect(overlay).toContain(`/${expectedName} 9 Tf`);
    expect(overlay).toContain(`(Doc-${index + 1}) Tj`);
  }
  expect(addedRefs.size).toBe(1);
  return result.bytes;
}

describe("Bates font resource names in saved PDFs (#1571)", () => {
  it("uses the first name free across local, indirect and inherited resources", () => {
    const input = sample(
      [
        { font: "VBates", resources: "<< /Font << /VBates 3 0 R >> >>" },
        { font: "VBates1", resources: "<< /Font 5 0 R >>" },
        { font: "VBates4", resources: "6 0 R" },
        { font: "VBates2" },
        { font: "VBates2" },
      ],
      "<< /Font << /VBates#32 3 0 R >> >>",
      ["<< /VBates1 4 0 R >>", "<< /Font << /VBates4 4 0 R >> >>"],
    );
    const first = stamp(input, "VBates3");
    stamp(first, "VBates5");
  });

  it("resolves escapes in the base and suffix of shared indirect font keys", () => {
    const input = sample(
      [{ font: "VBates" }, { font: "VBates1" }, { font: "VBates", resources: "<< /Font 5 0 R >>" }],
      "6 0 R",
      ["<< /#56Bates 3 0 R /VBa#74es#31 4 0 R >>", "<< /Font 5 0 R >>"],
    );
    stamp(input, "VBates2");
  });

  it("retains escaped resource and font keys during inline updates", () => {
    const input = sample([
      {
        font: "VBates",
        resourceKey: "Resourc#65s",
        resources: "<< /F#6fnt << /VBates 3 0 R >> >>",
      },
    ]);
    stamp(stamp(input, "VBates1"), "VBates2");
  });

  it("does not reserve a name for similar keys or for names inside a font value", () => {
    const inline =
      "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Name /VBates /Note (Font /VBates1) >>";
    const input = sample([
      {
        font: "VBates.other",
        resources: `<< /Font << /VBates.other 3 0 R /VBates01 4 0 R /Local ${inline} >> >>`,
      },
    ]);
    const first = stamp(input, "VBates");
    stamp(first, "VBates1");
  });
});
