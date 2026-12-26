import { describe, expect, it } from "vitest";
import { appendAcroFormFieldsToPdf } from "../src/form-pdf-writer.js";
import { appendPdfA3Attachments } from "../src/pdf-a3-names.js";
import { attachmentArrayItems } from "../src/pdf-attachment-paths.js";
import { attachmentFields, attachmentValue } from "../src/pdf-attachment-values.js";
import { extractPdfAttachments } from "../src/pdf-attachments.js";
import { applyHeadersFootersAndBates } from "../src/pdf-bates-stamp.js";
import { PdfEditBudget } from "../src/pdf-edit-budget.js";
import { parseIndirectObjects } from "../src/pdf-object-parser.js";
import { decodeRawLatin1, encodePdfTextString, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { saveLinksToPdf } from "../src/pdf-structure-edit.js";

const note = "Rates $1 + $2 (5% fee) | Symbols $$ and $&";
const originalFile = "Budget $& costs (Q1).txt";
const newFile = "Summary $$ (Q2).txt";
const size = { width: 320, height: 240 };

function stream(text: string, fields = "") {
  return `<< ${fields} /Length ${text.length} >>\nstream\n${text}\nendstream`;
}

function documentFixture(count: number, literal: string, fileName: string) {
  const text = encodePdfTextString(literal);
  const key = encodePdfTextString(fileName);
  const annotation = `<< /Type /Annot /Subtype /Text /Contents ${text} /Rect [10 10 20 20] >>`;
  const page = (first: boolean) =>
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 240] /Contents 4 0 R /Annots [${annotation}${first ? " 6 0 R" : ""}] >>`;
  const kids = Array.from({ length: count }, (_, i) => `${i === 0 ? 3 : 8 + i} 0 R`);
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [6 0 R] >> /Names << /Dests << /Names [${text} [3 0 R /Fit]] >> /EmbeddedFiles << /Names [${key} 7 0 R] >> >> /AF [7 0 R] >>`,
    `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${count} /Resources << /Font << /F1 5 0 R >> /Properties << /Price << /ActualText ${text} >> >> >> >>`,
    page(true),
    stream(`/Span /Price BDC BT /F1 12 Tf 20 100 Td ${text} Tj ET EMC`),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Type /Annot /Subtype /Widget /FT /Tx /T (Existing) /V ${text} /P 3 0 R /Rect [30 30 80 60] >>`,
    `<< /Type /Filespec /F ${key} /UF ${key} /EF << /F 8 0 R >> >>`,
    stream("ABC", "/Type /EmbeddedFile /Subtype /text#2Fplain"),
    ...kids.slice(1).map(() => page(false)),
  ];

  return buildPdf(objects);
}

function buildPdf(objects: string[]) {
  let pdf = "%PDF-1.7\n";
  const xref = ["0000000000 65535 f \n"];
  for (const [i, body] of objects.entries()) {
    xref.push(`${String(pdf.length).padStart(10, "0")} 00000 n \n`);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  }
  const start = pdf.length;
  pdf += `xref\n0 ${xref.length}\n${xref.join("")}trailer\n<< /Size ${xref.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return encodeRawLatin1(pdf);
}

type Edit = "link" | "field" | "attachment" | "stamp";

function edit(kind: Edit, pdf: Uint8Array, count: number) {
  const pages = Array.from({ length: count }, (_, index) => index);
  switch (kind) {
    case "link":
      return saveLinksToPdf(
        pdf,
        pages.map((pageIndex) => ({
          pageIndex,
          rect: [80, 90, 110, 110] as const,
          uri: "https://example.invalid/guide",
        })),
      );
    case "field":
      return appendAcroFormFieldsToPdf(
        pdf,
        pages.map((pageIndex) => ({
          id: `price-${pageIndex}`,
          pageIndex,
          type: "text" as const,
          name: `Amount ${pageIndex}`,
          rect: { left: 0.4, top: 0.1, width: 0.3, height: 0.1 },
        })),
        pages.map(() => size),
      );
    case "attachment":
      return appendPdfA3Attachments(
        pdf,
        pages.map((pageIndex) => ({
          fileName: `Z${pageIndex} ${newFile}`,
          mimeType: "text/plain",
          bytes: encodeRawLatin1("DEF"),
        })),
      );
    case "stamp":
      return applyHeadersFootersAndBates(pdf, { prefix: "DOC-", digits: 3 }).bytes;
  }
}

async function verifyAttachments(saved: Uint8Array, added: number) {
  const files = await extractPdfAttachments(saved);
  const contents = new Map(files.map(({ fileName, data }) => [fileName, decodeRawLatin1(data)]));
  expect(contents.get(originalFile)).toBe("ABC");
  expect(files).toHaveLength(added + 1);
  for (let i = 0; i < added; i++) expect(contents.get(`Z${i} ${newFile}`)).toBe("DEF");
}

async function verifySavedValues(kinds: readonly Edit[], saved: Uint8Array, count: number) {
  // Follow the active revision instead of finding unchanged text in the source prefix.
  const objects = new Map(parseIndirectObjects(saved).map((obj) => [obj.objectNumber, obj]));
  const resolve = (value?: string) => attachmentValue(value, objects);
  const dict = (value?: string) => attachmentFields(resolve(value));
  const items = (value?: string) => [...attachmentArrayItems(resolve(value))];
  const catalog = dict("1 0 R");
  const names = dict(catalog.get("Names"));
  const entries = items(dict(names.get("EmbeddedFiles")).get("Names"));
  const expectedLiteral = encodePdfTextString(note);
  expect(entries.slice(0, 2)).toEqual([encodePdfTextString(originalFile), "7 0 R"]);
  const addedNames = Array.from({ length: kinds.includes("attachment") ? count : 0 }, (_, i) =>
    encodePdfTextString(`Z${i} ${newFile}`),
  );
  expect(entries.slice(2).filter((_, i) => i % 2 === 0)).toEqual(addedNames);
  await verifyAttachments(saved, addedNames.length);
  expect(items(dict(names.get("Dests")).get("Names"))).toEqual([expectedLiteral, "[3 0 R /Fit]"]);
  const fields = items(dict(catalog.get("AcroForm")).get("Fields"));
  expect(fields[0]).toBe("6 0 R");
  expect(dict(fields[0]).get("V")).toBe(expectedLiteral);
  expect(fields).toHaveLength(kinds.includes("field") ? count + 1 : 1);

  const pages = dict(catalog.get("Pages"));
  const originalContent = objects.get(4);
  expect(originalContent && decodeRawLatin1(originalContent.bodyBytes)).toContain(
    `${expectedLiteral} Tj`,
  );
  const kids = items(pages.get("Kids"));
  expect(kids).toHaveLength(count);
  for (const [i, ref] of kids.entries()) {
    const page = dict(ref);
    const annotations = items(page.get("Annots"));
    const original = dict(annotations[0]);
    expect(original.get("Contents")).toBe(expectedLiteral);
    expect(original.get("Rect")).toBe("[10 10 20 20]");
    if (!i) expect(annotations[1]).toBe("6 0 R");
    const additions = annotations.slice(i ? 1 : 2);
    expect(additions).toHaveLength(
      Number(kinds.includes("link")) + Number(kinds.includes("field")),
    );
    if (kinds.includes("link")) expect(dict(additions[0]).get("Subtype")).toBe("/Link");
    if (kinds.includes("field")) {
      expect(additions.at(-1)).toBe(fields[i + 1]);
      expect(dict(fields[i + 1]).get("Subtype")).toBe("/Widget");
    }
    if (kinds.includes("stamp")) {
      const streams = items(page.get("Contents"));
      expect(streams).toContain("4 0 R");
      const stamp = objects.get(Number.parseInt(streams.at(-1) ?? "", 10));
      expect(stamp && decodeRawLatin1(stamp.bodyBytes)).toContain(`(DOC-00${i + 1}) Tj`);
    }
    const resources = dict(page.get("Resources") ?? pages.get("Resources"));
    const price = dict(dict(resources.get("Properties")).get("Price"));
    expect(price.get("ActualText")).toBe(expectedLiteral);
    expect(dict(resources.get("Font")).get("F1")).toBe("5 0 R");
  }
}

describe("preserving existing PDF values on incremental edits (#1570)", () => {
  it("retains values across all four revisions of the same page", async () => {
    const kinds = ["link", "field", "attachment", "stamp"] as const;
    let pdf = documentFixture(1, note, originalFile);
    for (const kind of kinds) pdf = edit(kind, pdf, 1);
    await verifySavedValues(kinds, pdf, 1);
  });

  it.each(["link", "field", "attachment", "stamp"] as const)(
    "keeps existing values and grows only with added %s data",
    async (kind) => {
      const growth: number[] = [];
      for (const count of [1, 3]) {
        const source = documentFixture(count, note, originalFile);
        const before = source.slice();
        const output = edit(kind, source, count);
        expect(source).toEqual(before);
        expect(output.subarray(0, source.length)).toEqual(before);
        await verifySavedValues([kind], output, count);

        // Replacing dollar signs with single-byte letters changes no PDF lengths.
        const plain = documentFixture(
          count,
          note.replaceAll("$", "S"),
          originalFile.replaceAll("$", "S"),
        );
        const added = output.length - source.length;
        expect(added).toBeGreaterThan(0);
        expect(added).toBe(edit(kind, plain, count).length - plain.length);
        growth.push(added);
      }
      // Revisions share one trailer. Allow for extra digits in offsets and object numbers.
      expect(growth[1]).toBeGreaterThan(growth[0]);
      expect(growth[1]).toBeLessThanOrEqual(3 * growth[0] + 128);
    },
  );
});

function alternateDocument(annots = "6 0 R", form = "4 0 R", resources = "null") {
  return buildPdf([
    `<< /Type /Catalog /Pages 2 0 R /Title (Note about /AcroForm 3 0 R) /AcroForm % input\n${form} /AF [<< /Type /Filespec /F (Direct $&.txt) /EF << /F 7 0 R >> >>] >>`,
    "<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font null /Properties << /Memo << /ActualText (Rate \\($$\\)) >> >> >> >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 240] /Annots ${annots} /Resources ${resources} >>`,
    "<< /Fields [5 0 R] /DA (text about /NeedAppearances) >>",
    "<< /Type /Annot /Subtype /Widget /FT /Tx /T (Existing) /Rect [0 0 30 20] >>",
    "null",
    stream("ABC", "/Type /EmbeddedFile"),
  ]);
}

it("distinguishes comments, literal names and null arrays from existing fields", () => {
  const saved = edit("field", alternateDocument(), 1);
  const objects = new Map(parseIndirectObjects(saved).map((o) => [o.objectNumber, o]));
  const form = attachmentFields(attachmentValue("4 0 R", objects));
  expect(form.get("Fields")).toBe("[5 0 R 8 0 R]");
  expect(form.get("NeedAppearances")).toBe("true");
  expect(attachmentFields(attachmentValue("3 0 R", objects)).get("Annots")).toBe("[8 0 R]");
});

it.each(["null", "6 0 R"])(
  "keeps an inline associated file and resolves resources through %s",
  async (value) => {
    const source = alternateDocument("6 0 R", "4 0 R", value);
    const files = await extractPdfAttachments(edit("attachment", source, 1));
    expect(files.find((file) => file.fileName === "Direct $&.txt")?.data).toEqual(
      encodeRawLatin1("ABC"),
    );
    const saved = edit("stamp", source, 1);
    const objects = new Map(parseIndirectObjects(saved).map((o) => [o.objectNumber, o]));
    const page = attachmentFields(attachmentValue("3 0 R", objects));
    const resources = attachmentFields(attachmentValue(page.get("Resources"), objects));
    expect(resources.get("Properties")).toContain("Rate");
    expect(resources.get("Font")).toContain("/VBates ");
  },
);

it("rejects unresolvable existing entries without changing the source", () => {
  for (const input of [
    alternateDocument("6 1 R"),
    alternateDocument("6 0 R", "4 1 R"),
    alternateDocument("5 0 R"),
  ]) {
    const prior = input.slice();
    expect(() => edit("field", input, 1)).toThrowError(
      expect.objectContaining({ name: "VellumError", code: "PAGE_OPERATION_FAILED" }),
    );
    expect(input).toEqual(prior);
  }
});

it("charges the cumulative copy budget before accepting the next dictionary", () => {
  const budget = new PdfEditBudget(1024, 2);
  const limit = 2 * 1024 + 65536 + 256 * 2;
  budget.retain("a".repeat(limit - 2));
  budget.retain("[]");
  expect(() => budget.retain(" ")).toThrowError(
    expect.objectContaining({
      name: "VellumError",
      code: "PDF_DATA_LIMIT_EXCEEDED",
      details: { kind: "pdfEditCopies", limit },
    }),
  );
});

it("declines to replace an unresolved existing name tree", () => {
  const input = buildPdf([
    "<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles 4 0 R >> >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >>",
  ]);
  expect(() => edit("attachment", input, 1)).toThrowError(
    expect.objectContaining({ name: "VellumError", code: "PAGE_OPERATION_FAILED" }),
  );
});
