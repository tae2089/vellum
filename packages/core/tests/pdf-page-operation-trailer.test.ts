import { describe, expect, it } from "vitest";
import {
  attachmentDictionary,
  attachmentFields,
  attachmentReference,
} from "../src/pdf-attachment-values.js";
import { formatClassicXref, readClassicSource } from "../src/pdf-classic-xref.js";
import { encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { repairExtractedParentFields } from "../src/worker/pdf-extract-parents.js";
import { ensureAcroFormInPdf } from "../src/worker/pdf-merge-meta.js";
import { injectOutlinesIntoPdf } from "../src/worker/pdf-outline-inject.js";

const ids = "[<7a12afcc>(\x80\x90\xfe\xfd)]";

interface Options {
  info?: string;
  root?: string;
  rootGeneration?: number;
  pageGeneration?: number;
  field?: "standalone" | "imported" | "parent";
  nestedRoot?: boolean;
  xrefStream?: boolean;
}

function fixture({
  info = "7 3 R",
  rootGeneration = 0,
  root = `1 ${rootGeneration} R`,
  pageGeneration = 0,
  field = "standalone",
  nestedRoot = false,
  xrefStream = false,
}: Options = {}) {
  let pdf = "%PDF-1.7\n";
  const offsets = new Map<number, number>();
  const generations = new Map<number, number>();
  function add(id: number, body: string, generation = 0) {
    offsets.set(id, pdf.length);
    generations.set(id, generation);
    pdf += `${id} ${generation} obj\n${body}\nendobj\n`;
  }
  const extra = nestedRoot
    ? "/PieceInfo << /Studio << /LastModified (D:20260101) /Private << /Root 8 0 R >> >> >>"
    : "";
  add(1, `<< /Type /Catalog /Pages 2 0 R /OutputIntents [4 0 R] ${extra} >>`, rootGeneration);
  add(2, `<< /Type /Pages /Kids [3 ${pageGeneration} R] /Count 1 >>`);
  add(3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Annots [6 0 R] >>", pageGeneration);
  // The profile description is an indirect text string, not the document's /Info.
  add(4, "<< /Type /OutputIntent /S /GTS_PDFA1 /OutputConditionIdentifier (sRGB) /Info 5 0 R >>");
  add(5, "(Profile description)");
  const widget = field === "standalone" ? "/FT /Tx /T (Name)" : "/Parent 8 0 R";
  add(6, `<< /Type /Annot /Subtype /Widget /Rect [12 14 82 42] ${widget} >>`);
  add(7, "<< /Title (Project brief) /Author (Studio) >>", 3);
  // An imported widget can point at a different object until the parent is cloned.
  add(8, field === "parent" ? "<< /FT /Tx /T (Notes) /Kids [6 0 R] >>" : "(Reserved)");
  const infoEntry = info ? `/Info ${info}` : "";
  const start = pdf.length;
  if (xrefStream) {
    const rows = [String.fromCharCode(0, 0, 0, 255, 255)];
    offsets.set(9, start);
    for (const [id, pos] of offsets)
      rows.push(String.fromCharCode(1, pos >> 8, pos & 255, 0, generations.get(id) ?? 0));
    const data = rows.join("");
    pdf += `9 0 obj\n<< /Type /XRef /W [1 2 2] /Root ${root} /Size 10 /Length ${data.length} >>\nstream\n${data}\nendstream\nendobj\nstartxref\n${start}\n%%EOF\n`;
    return encodeRawLatin1(pdf);
  }
  pdf += formatClassicXref(offsets, generations);
  pdf += `trailer\n<< /Size 9 /Root ${root} ${infoEntry} /ID ${ids} >>\nstartxref\n${start}\n%%EOF\n`;
  return encodeRawLatin1(pdf);
}

function checkTrailer(bytes: Uint8Array, generation = 0) {
  const { fields, objects } = readClassicSource(bytes);
  expect(fields.get("Root")).toBe(`1 ${generation} R`);
  expect(fields.get("Info")).toBe("7 3 R");
  expect(fields.get("ID")).toBe(ids);
  const byId = new Map(objects.map((obj) => [obj.objectNumber, obj]));
  function dictionary(ref: string | undefined) {
    const obj = attachmentReference(ref, byId);
    if (!obj) throw new Error("Missing object or generation mismatch");
    return attachmentFields(attachmentDictionary(obj));
  }
  const info = dictionary(fields.get("Info"));
  expect(info.get("Title")).toBe("(Project brief)");
  expect(info.get("Author")).toBe("(Studio)");
  expect(dictionary("4 0 R").get("Info")).toBe("5 0 R");
  const catalog = dictionary(fields.get("Root"));
  expect(catalog.get("OutputIntents")).toBe("[4 0 R]");
  return { catalog, dictionary };
}

const outline = [{ title: "Introduction", pageIndex: 0, children: [] }];

describe("page operation trailers (#1425)", () => {
  it("keeps the actual document information when inserting bookmarks", () => {
    const { catalog, dictionary } = checkTrailer(injectOutlinesIntoPdf(fixture(), outline));
    const tree = dictionary(catalog.get("Outlines"));
    expect(dictionary(tree.get("First")).get("Dest")).toBe("[3 0 R /Fit]");
  });

  it("ignores private /Root entries and retains nonzero catalog and page generations", () => {
    const input = fixture({ rootGeneration: 2, pageGeneration: 4, nestedRoot: true });
    const { catalog, dictionary } = checkTrailer(injectOutlinesIntoPdf(input, outline), 2);
    expect(catalog.get("PieceInfo")).toContain("/Root 8 0 R");
    const tree = dictionary(catalog.get("Outlines"));
    expect(dictionary(tree.get("First")).get("Dest")).toBe("[3 4 R /Fit]");
  });

  it("preserves document references and both IDs when registering form fields", () => {
    const input = fixture({ rootGeneration: 2, nestedRoot: true });
    const { catalog } = checkTrailer(ensureAcroFormInPdf(input), 2);
    expect(catalog.get("AcroForm")).toContain("/Fields [6 0 R]");
  });

  it.each([false, true])(
    "retains field parents and the destination trailer with source xref stream %s",
    (xrefStream) => {
      const dest = fixture({ field: "imported", rootGeneration: 2, nestedRoot: true });
      const source = fixture({ field: "parent", info: "", xrefStream });
      const result = repairExtractedParentFields(dest, source, { minPageIndex: 0 });
      const { dictionary } = checkTrailer(result, 2);
      const parent = dictionary("6 0 R").get("Parent");
      expect(parent).toBe("9 0 R");
      expect(dictionary(parent).get("T")).toBe("(Notes)");
      const { catalog } = checkTrailer(ensureAcroFormInPdf(result), 2);
      expect(catalog.get("AcroForm")).toContain("/Fields [9 0 R]");
    },
  );

  it.each(["", "7 0 R", "5 0 R"])("never promotes unrelated or stale /Info values: %s", (info) => {
    const input = fixture({ info });
    for (const rewritten of [injectOutlinesIntoPdf(input, outline), ensureAcroFormInPdf(input)]) {
      const { fields } = readClassicSource(rewritten);
      expect(fields.has("Info")).toBe(false);
      expect(fields.get("ID")).toBe(ids);
    }
  });

  it("leaves documents with a stale catalog reference untouched", () => {
    const input = fixture({ rootGeneration: 1, root: "1 0 R" });
    expect(injectOutlinesIntoPdf(input, outline)).toBe(input);
    expect(ensureAcroFormInPdf(input)).toBe(input);
  });
});
