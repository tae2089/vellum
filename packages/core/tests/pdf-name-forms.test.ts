import { describe, expect, it } from "vitest";
import { attachmentArrayItems } from "../src/pdf-attachment-paths.js";
import {
  attachmentDictionary,
  attachmentValue,
  pdfDictionaryEntries,
} from "../src/pdf-attachment-values.js";
import { extractPdfAttachments } from "../src/pdf-attachments.js";
import { formatClassicXref } from "../src/pdf-classic-xref.js";
import { decodePdfStringBytes } from "../src/pdf-dict-strip.js";
import { convertToPdfA3b } from "../src/pdf-flatten-colors.js";
import { parseIndirectObjects, splitObjectStream } from "../src/pdf-object-parser.js";
import { sanitizePdfDocument } from "../src/pdf-pii-sanitize.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { verifySanitizedOutput } from "../src/pdf-sanitize-verify.js";
import { convertToPdfA2b } from "../src/pdfa-converter.js";

const categories = ["metadata", "attachments", "annotations", "forms"] as const;
type Category = (typeof categories)[number];
const spellings = new Map([
  ["Metadata", "#4Detada#74a"],
  ["PieceInfo", "PieceI#6efo"],
  ["Info", "#49nfo"],
  ["Names", "N#61mes"],
  ["EmbeddedFiles", "Embedded#46iles"],
  ["AF", "A#46"],
  ["EF", "E#46"],
  ["Annots", "Ann#6fts"],
  ["AcroForm", "AcroF#6Frm"],
  ["OutputIntents", "OutputI#6Etents"],
  ["Lang", "#4cang"],
  ["MarkInfo", "#4DarkInfo"],
] as const);
type Key = Parameters<typeof spellings.get>[0];
type Name = (key: Key) => string;
const plain: Name = (key) => `/${key}`;
const escaped: Name = (key) => `/${spellings.get(key)}`;
const names = [
  { label: "plain", name: plain },
  { label: "hex-escaped", name: escaped },
];

const literal = "(Guide to /Metadata, /Lang, /Info 5 0 R, /Annots, /AF and /AcroForm)";
const comment = "% Examples /Metadata 5 0 R /Lang (fr) /Annots [] /AcroForm << >> /AF []";
const similar = "/Metadata-Label (label) /AF.Note (file) /AnnotsExtra (note) /AcroForm2 (fields)";
const drawing = "q\n% /Metadata /Ann#6fts /EmbeddedFiles /AcroForm\n10 10 20 20 re S\nQ";

function stream(dict: string, data: string) {
  return `<< ${dict} /Length ${data.length} >>\nstream\n${data}\nendstream`;
}

// Each category owns a distinct reachable payload so removing a dictionary
// entry without collecting its old payload is observable too.
interface SampleOptions {
  include?: readonly Category[];
  info?: boolean;
  examples?: boolean;
  indirectText?: string;
}

function sample(
  name: Name,
  { include = categories, info = false, examples = false, indirectText }: SampleOptions = {},
) {
  const catalog = [
    "/Type /Catalog /Pages 2 0 R",
    ...(examples ? [`/Label ${literal} ${similar}`, `${comment}\n`] : []),
    `${name("Lang")} (fr-FR) ${name("MarkInfo")} << /Marked false >>`,
    `${name("OutputIntents")} [10 0 R]`,
  ];
  const objects = new Map<number, string>();
  let page = "/Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Resources << >> /Contents 4 0 R";
  if (include.includes("metadata")) {
    catalog.push(`${name("Metadata")} 5 0 R`);
    catalog.push(`${name("PieceInfo")} << /Example << /LastModified (D:20240101) >> >>`);
    objects.set(5, stream(`/Type ${name("Metadata")} /Subtype /XML`, "<sample/>"));
  }
  if (include.includes("attachments")) {
    catalog.push(
      `${name("Names")} << ${name("EmbeddedFiles")} << ${name("Names")} [(x.txt) 6 0 R] >> >>`,
    );
    catalog.push(`${name("AF")} [6 0 R]`);
    objects.set(6, `<< /Type /Filespec /F (x.txt) ${name("EF")} << /F 7 0 R >> >>`);
    const file = "/Type /EmbeddedFile /Subtype /text#2Fplain";
    if (indirectText === undefined) objects.set(7, stream(file, "ABC"));
    else {
      objects.set(7, `<< ${file} /Length 12 0 R >>\nstream\n${indirectText}\nendstream`);
      objects.set(12, String(indirectText.length));
    }
  }
  if (include.includes("annotations")) {
    page += ` ${name("Annots")} [8 0 R]`;
    objects.set(8, "<< /Type /Annot /Subtype /Text /Rect [1 2 3 4] /Contents (Sample note) >>");
  }
  if (include.includes("forms")) {
    catalog.push(`${name("AcroForm")} << /Fields [9 0 R] >>`);
    objects.set(9, "<< /FT /Tx /T (Sample field) /V (Value) >>");
  }
  objects.set(1, `<< ${catalog.join("\n")} >>`);
  objects.set(2, "<< /Type /Pages /Count 1 /Kids [3 0 R] >>");
  objects.set(3, `<< ${page} >>`);
  objects.set(4, stream("", drawing));
  objects.set(10, "<< /Type /OutputIntent /S /GTS_PDFA1 /OutputConditionIdentifier (Old) >>");
  if (info) objects.set(11, "<< /Title (Source title) >>");
  let text = "%PDF-1.7\n";
  const offsets = new Map<number, number>();
  for (const [id, body] of objects) {
    offsets.set(id, text.length);
    text += `${id} 0 obj\n${body}\nendobj\n`;
  }
  const xref = text.length;
  const infoRef = info ? ` ${name("Info")} 11 0 R` : "";
  text += formatClassicXref(offsets);
  const size = Math.max(...objects.keys()) + 1;
  text += `trailer\n<< /Root 1 0 R /Size ${size}${infoRef} >>\nstartxref\n${xref}\n%%EOF\n`;
  return encodeRawLatin1(text);
}

function entries(dict: string, key: Key) {
  return [...pdfDictionaryEntries(dict)]
    .filter(({ name }) => name === key || name === spellings.get(key))
    .map(({ value }) => value);
}

function read(bytes: Uint8Array) {
  const objects = new Map(parseIndirectObjects(bytes).map((item) => [item.objectNumber, item]));
  function object(id: number) {
    const result = objects.get(id);
    if (!result) throw new Error(`Missing object ${id}`);
    return result;
  }
  function values(id: number, key: Key) {
    return entries(attachmentDictionary(object(id)), key);
  }
  function data(id: number) {
    const { bodyBytes } = object(id);
    const range = splitObjectStream(bodyBytes);
    if (!range) throw new Error(`Missing stream ${id}`);
    return decodeRawLatin1(bodyBytes.subarray(range.dataStart, range.dataEnd));
  }
  expect(data(4)).toBe(drawing);
  return { values, data, objects, root: decodeRawLatin1(object(1).bodyBytes) };
}

function expectExamplesUnchanged(root: string) {
  expect(root).toContain(literal);
  expect(root).toContain(comment);
  expect(root).toContain(similar);
}

describe.each(names)("ordinary PDF name forms ($label)", ({ name }) => {
  it.each(categories)("removes only %s and rejects the same category if retained", (category) => {
    const original = sample(name);
    expect(() => verifySanitizedOutput(original, [category], 1)).toThrowError(
      expect.objectContaining({ code: "PAGE_OPERATION_FAILED" }),
    );
    const result = sanitizePdfDocument(original, { categories: [category] });
    expect(result.removedCategories).toEqual([category]);
    const { values, objects } = read(result.bytes);
    expect(values(1, "Metadata")).toEqual(category === "metadata" ? [] : ["5 0 R"]);
    expect(values(1, "PieceInfo")).toHaveLength(category === "metadata" ? 0 : 1);
    expect(values(1, "AF")).toEqual(category === "attachments" ? [] : ["[6 0 R]"]);
    expect(values(3, "Annots")).toEqual(category === "annotations" ? [] : ["[8 0 R]"]);
    expect(values(1, "AcroForm")).toEqual(category === "forms" ? [] : ["<< /Fields [9 0 R] >>"]);
    expect(objects.has(5)).toBe(category !== "metadata");
    expect(objects.has(6)).toBe(category !== "attachments");
    expect(objects.has(7)).toBe(category !== "attachments");
    expect(objects.has(8)).toBe(category !== "annotations");
    expect(objects.has(9)).toBe(category !== "forms");
    expect(() => verifySanitizedOutput(result.bytes, [category], 1)).not.toThrow();
  });

  it("recognizes a trailer Info entry independently of catalog metadata", () => {
    const input = sample(name, { include: [], info: true });
    expect(() => verifySanitizedOutput(input, ["metadata"], 1)).toThrowError(
      expect.objectContaining({ code: "PAGE_OPERATION_FAILED" }),
    );
    const result = sanitizePdfDocument(input, { categories: ["metadata"] });
    expect(result.removedCategories).toEqual(["metadata"]);
    expect(read(result.bytes).objects.has(11)).toBe(false);
    expect(decodeRawLatin1(result.bytes).split("trailer").at(-1)).not.toContain("11 0 R");
    const retained = sanitizePdfDocument(input, { categories: ["forms"] });
    expect(read(retained.bytes).objects.has(11)).toBe(true);
    expect(decodeRawLatin1(retained.bytes).split("trailer").at(-1)).toMatch(
      /\/(?:Info|#49nfo)\s+11 0 R/,
    );
  });

  it("ignores similar keys and names in comments, strings and drawing streams", () => {
    const input = sample(name, { include: [], examples: true });
    expect(() => verifySanitizedOutput(input, categories, 1)).not.toThrow();
    const result = sanitizePdfDocument(input, { categories });
    expect(result.removedCategories).toEqual([]);
    expect(result.removedCount).toBe(0);
    expectExamplesUnchanged(read(result.bytes).root);
  });

  it("preserves the examples alongside removed entries", () => {
    const input = sample(name, { info: true, examples: true });
    const result = sanitizePdfDocument(input, { categories });
    expect(new Set(result.removedCategories)).toEqual(new Set(categories));
    const { root, objects } = read(result.bytes);
    expectExamplesUnchanged(root);
    expect(new Set(objects.keys())).toEqual(new Set([1, 2, 3, 4, 10]));
    expect(() => verifySanitizedOutput(result.bytes, categories, 1)).not.toThrow();
  });

  it.each([
    { label: "PDF/A-2b", part: "2", convert: convertToPdfA2b },
    { label: "PDF/A-3b", part: "3", convert: convertToPdfA3b },
  ])("replaces catalog entries exactly once in $label", ({ part, convert }) => {
    const result = convert(sample(name, { include: ["metadata"], examples: true }), {
      language: "ko-KR",
      title: "New title",
      ensureStructTree: true,
    });
    const { values, data, objects, root } = read(result.bytes);
    expect(values(1, "Lang")).toEqual(["(ko-KR)"]);
    expect(values(1, "MarkInfo")).toEqual(["<< /Marked true >>"]);
    const metadata = values(1, "Metadata");
    expect(metadata).toEqual([expect.stringMatching(/^\d+ 0 R$/)]);
    const metadataId = Number.parseInt(metadata[0] ?? "", 10);
    expect(metadataId).not.toBe(5);
    expect(data(metadataId)).toContain(`pdfaid:part="${part}"`);
    expect(data(metadataId)).toContain("New title");
    const intents = values(1, "OutputIntents");
    expect(intents).toEqual([expect.stringMatching(/^\[\d+ 0 R\]$/)]);
    const intentId = Number.parseInt(intents[0]?.slice(1) ?? "", 10);
    expect(intentId).not.toBe(10);
    expect(decodeRawLatin1(objects.get(intentId)?.bodyBytes ?? new Uint8Array())).toContain(
      "/DestOutputProfile",
    );
    expectExamplesUnchanged(root);
  });
});

it("keeps both text files in the escaped name tree and associated files array in PDF/A-3b", async () => {
  const escapedKeys = new Set<Key>(["Names", "EmbeddedFiles", "AF"]);
  const input = sample((key) => (escapedKeys.has(key) ? escaped(key) : plain(key)), {
    include: ["attachments"],
  });
  const { bytes } = convertToPdfA3b(input, {
    attachments: [{ fileName: "y.txt", mimeType: "text/plain", bytes: encodeRawLatin1("DEF") }],
  });
  const { objects, root } = read(bytes);
  function entry(dict: string, key: Key) {
    const matched = entries(dict.trim(), key);
    expect(matched).toHaveLength(1);
    return attachmentValue(matched[0], objects);
  }
  const files = entry(entry(root, "Names"), "EmbeddedFiles");
  const pairs = [...attachmentArrayItems(entry(files, "Names"))];
  expect(pairs).toHaveLength(4);
  expect([pairs[0], pairs[2]].map((raw) => decodePdfStringBytes(raw ?? ""))).toEqual([
    "x.txt",
    "y.txt",
  ]);
  expect(pairs[1]).toBe("6 0 R");
  expect(pairs[3]).toMatch(/^\d+ 0 R$/);
  expect(pairs[3]).not.toBe(pairs[1]);
  const refs = [...attachmentArrayItems(entry(root, "AF"))];
  expect(refs.sort()).toEqual([pairs[1], pairs[3]].sort());
  const namesAndBytes = (await extractPdfAttachments(bytes)).map(({ fileName, data }) => [
    fileName,
    decodeRawLatin1(data),
  ]);
  expect(namesAndBytes.sort()).toEqual([
    ["x.txt", "ABC"],
    ["y.txt", "DEF"],
  ]);
});

it("keeps the complete text file with an indirect Length when removing metadata", async () => {
  const indirectText = "first line\nendstream\nlast line\r\n";
  const input = sample(plain, { include: ["metadata", "attachments"], indirectText });
  const { bytes, removedCategories } = sanitizePdfDocument(input, { categories: ["metadata"] });
  expect(removedCategories).toEqual(["metadata"]);
  expect(read(bytes).objects.has(5)).toBe(false);
  for (const pdf of [input, bytes]) {
    expect(await extractPdfAttachments(pdf)).toMatchObject([
      {
        fileName: "x.txt",
        size: indirectText.length,
        data: encodeRawLatin1(indirectText),
      },
    ]);
  }
});
