import { describe, expect, it, vi } from "vitest";
import {
  appendAcroFormFieldsToPdf,
  appendPadesLtvDssIncrement,
  applyPdfLayerVisibility,
  convertXfaToAcroFormPdf,
  exportSearchablePdf,
  savePageLabelsToPdf,
  saveXfaValuesToPdf,
  signPdfBytes,
} from "../src/index.js";
import {
  attachmentDictionary,
  attachmentFields,
  attachmentReference,
} from "../src/pdf-attachment-values.js";
import { formatClassicXref } from "../src/pdf-classic-xref.js";
import { parseIndirectObjects } from "../src/pdf-object-parser.js";
import { parseAllPdfObjects } from "../src/pdf-objstm.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";

const xml = [
  '<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">',
  '<template><subform name="form1"><field name="amount"><ui><textEdit/></ui></field></subform></template>',
  '<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/">',
  "<xfa:data><form1><amount>20</amount></form1></xfa:data>",
  "</xfa:datasets></xdp:xdp>",
].join("");
const sizes = [{ width: 600, height: 800 }];
const rect = { left: 0.1, top: 0.2, width: 0.3, height: 0.05 };

const revisions = [
  { kind: "original", expected: "7 3 R" },
  { kind: "omitted in latest revision", expected: "7 3 R" },
  { kind: "replaced in latest revision", expected: "8 2 R" },
  { kind: "stale generation in latest revision", expected: undefined },
  { kind: "no metadata", expected: undefined },
] as const;

function fixture(kind: (typeof revisions)[number]["kind"], xfa = false) {
  let pdf = "%PDF-1.7\n";
  const offsets = new Map<number, number>();
  const generations = new Map<number, number>();
  function add(id: number, body: string, generation = 0) {
    offsets.set(id, pdf.length);
    generations.set(id, generation);
    pdf += `${id} ${generation} obj\n${body}\nendobj\n`;
  }

  const layers = "/OCProperties << /OCGs [5 0 R] /D << /ON [5 0 R] /OFF [] >> >>";
  const form = xfa ? " /AcroForm << /Fields [] /XFA 6 0 R >>" : "";
  add(1, `<< /Type /Catalog /Pages 2 0 R ${layers}${form} >>`);
  add(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  add(
    3,
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << >> /Contents 4 0 R >>",
  );
  add(4, "<< /Length 3 >>\nstream\nq Q\nendstream");
  add(5, "<< /Type /OCG /Name (Notes) >>");
  if (xfa) add(6, `<< /Length ${xml.length} >>\nstream\n${xml}\nendstream`);
  const hasInfo = kind !== "no metadata";
  if (hasInfo) add(7, "<< /Title (Original) /Author (Example) >>", 3);
  const first = pdf.length;
  const size = Math.max(...offsets.keys()) + 1;
  pdf += formatClassicXref(offsets, generations);
  pdf += `trailer\n<< /Size ${size} /Root 1 0 R${hasInfo ? " /Info 7 3 R" : ""} >>\nstartxref\n${first}\n%%EOF\n`;
  if (kind === "original" || !hasInfo) return { bytes: encodeRawLatin1(pdf), xref: first };

  offsets.clear();
  let entry = "";
  if (kind === "replaced in latest revision") {
    add(8, "<< /Title (Updated) /Author (Example) >>", 2);
    entry = " /Info 8 2 R";
  } else if (kind === "stale generation in latest revision") {
    // Object 7 generation 3 still exists, but must not be relinked as generation 0.
    entry = " /Info 7 0 R";
  }
  const xref = pdf.length;
  pdf += formatClassicXref(offsets, generations);
  pdf += `trailer\n<< /Size ${size + offsets.size} /Root 1 0 R /Prev ${first}${entry} >>\nstartxref\n${xref}\n%%EOF\n`;
  return { bytes: encodeRawLatin1(pdf), xref };
}

interface Edit {
  name: string;
  marker: string;
  xfa?: boolean;
  rewritesBase?: boolean;
  supportsXrefStream?: boolean;
  save: (pdf: Uint8Array) => Uint8Array | Promise<Uint8Array>;
}

const edits: Edit[] = [
  {
    name: "AcroForm fields",
    supportsXrefStream: true,
    marker: "/Subtype /Widget",
    save: (pdf) =>
      appendAcroFormFieldsToPdf(
        pdf,
        [{ id: "f1", type: "text", name: "amount", pageIndex: 0, rect }],
        sizes,
      ),
  },
  {
    name: "signature serialization",
    supportsXrefStream: true,
    marker: "/Type /Sig",
    async save(pdf) {
      // Serializer only. No certificate, private key or signature verification.
      const externalSigner = vi.fn(() => Uint8Array.of(0x30, 0));
      const result = await signPdfBytes(pdf, { externalSigner, placeholderBytes: 128 });
      expect(externalSigner).toHaveBeenCalledTimes(1);
      return result.bytes;
    },
  },
  {
    name: "searchable OCR overlay",
    supportsXrefStream: true,
    marker: "/F_OCR",
    save: (pdf) =>
      exportSearchablePdf(
        pdf,
        [{ pageIndex: 0, words: [{ text: "Example", confidence: 0.98, rect }] }],
        sizes,
      ),
  },
  {
    name: "XFA conversion",
    marker: "/Subtype /Widget",
    xfa: true,
    rewritesBase: true,
    save(pdf) {
      const result = convertXfaToAcroFormPdf(pdf, { amount: "42" });
      expect(result.convertedCount).toBe(1);
      return result.bytes;
    },
  },
  {
    name: "page labels",
    marker: "/PageLabels",
    save: (pdf) => savePageLabelsToPdf(pdf, [{ startPage: 0, style: "D", prefix: "Page-" }]),
  },
  {
    name: "layer visibility",
    marker: "/OFF [5 0 R]",
    save: (pdf) => applyPdfLayerVisibility(pdf, [5]),
  },
  {
    name: "DSS append",
    supportsXrefStream: true,
    marker: "/DSS ",
    save: (pdf) => appendPadesLtvDssIncrement(pdf, {}),
  },
  {
    name: "incremental XFA datasets",
    marker: "<amount>42</amount>",
    xfa: true,
    save: (pdf) => saveXfaValuesToPdf(pdf, { amount: "42" }).bytes,
  },
];

// Previous revisions may contain /Info even when a writer omitted it from the
// latest trailer, so examine the dictionary at the final startxref directly.
function finalTrailer(bytes: Uint8Array) {
  const text = decodeRawLatin1(bytes);
  const start = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(text);
  if (!start) throw new Error("Missing final startxref");
  const xref = Number(start[1]);
  const section = text.slice(xref, start.index);
  expect(section).toMatch(/^xref\s/);
  const dictionary = /trailer\s*(<<[\s\S]*>>)\s*$/.exec(section)?.[1];
  if (!dictionary) throw new Error("Missing latest trailer");
  const fields = attachmentFields(dictionary);
  const prev = Number(fields.get("Prev"));
  expect(prev).toBeLessThan(xref);
  return { fields, prev };
}

describe("latest Info reference after PDF edits (#1443)", () => {
  for (const edit of edits) {
    it.each(revisions)(`${edit.name} handles $kind`, async ({ kind, expected }) => {
      const { bytes, xref } = fixture(kind, edit.xfa);
      const before = bytes.slice();
      const saved = await edit.save(bytes);
      expect(bytes).toEqual(before);
      const { fields, prev } = finalTrailer(saved);
      expect(fields.get("Root")).toBe("1 0 R");
      expect(decodeRawLatin1(saved.subarray(prev, prev + 4))).toBe("xref");
      if (!edit.rewritesBase) {
        expect(prev).toBe(xref);
        expect(saved.subarray(0, before.length)).toEqual(before);
      }
      const update = edit.rewritesBase ? saved : saved.subarray(before.length);
      expect(decodeRawLatin1(update)).toContain(edit.marker);
      expect(fields.get("Info")).toBe(expected);
      if (!expected) return;
      const objects = new Map(parseIndirectObjects(saved).map((obj) => [obj.objectNumber, obj]));
      const info = attachmentReference(fields.get("Info"), objects);
      if (!info) throw new Error("Missing referenced Info generation");
      const entries = attachmentFields(attachmentDictionary(info));
      expect(entries.get("Title")).toBe(expected === "7 3 R" ? "(Original)" : "(Updated)");
      expect(entries.get("Author")).toBe("(Example)");
    });
  }
});

function xrefStreamFixture() {
  // Object 7 is free, so a new generation-zero object must start at /Size 8,
  // not at the highest physical object number plus one.
  const size = 8;
  const rows = new Uint8Array(size * 5);
  const data = new DataView(rows.buffer);
  function row(id: number, type: number, offset: number, generation: number) {
    data.setUint8(id * 5, type);
    data.setUint16(id * 5 + 1, offset);
    data.setUint16(id * 5 + 3, generation);
  }
  let pdf = "%PDF-1.5\n";
  function add(id: number, body: string, generation = 0) {
    row(id, 1, pdf.length, generation);
    pdf += `${id} ${generation} obj\n${body}\nendobj\n`;
  }
  row(0, 0, 7, 65535);
  add(1, "<< /Title (Notes) /Author (Example) >>", 3);
  add(2, "<< /Type /Catalog /Pages 3 0 R >>");
  add(3, "<< /Type /Pages /Count 1 /Kids [4 0 R] >>");
  add(
    4,
    "<< /Type /Page /Parent 3 0 R /MediaBox [0 0 600 800] /Resources << >> /Contents 5 0 R >>",
  );
  add(5, "<< /Length 3 >>\nstream\nq Q\nendstream");
  const xref = pdf.length;
  row(6, 1, xref, 0);
  row(7, 0, 0, 1);
  pdf += `6 0 obj\n<< /Type /XRef /Size ${size} /Root 2 0 R /Info 1 3 R /W [1 2 2] /Length ${rows.length} >>\n`;
  pdf += `stream\n${decodeRawLatin1(rows)}\nendstream\nendobj\nstartxref\n${xref}\n%%EOF\n`;
  return { bytes: encodeRawLatin1(pdf), xref, size };
}

describe("incremental edits after a standalone PDF 1.5 xref stream (#1443)", () => {
  for (const edit of edits.filter((edit) => edit.supportsXrefStream)) {
    it(`${edit.name} retains the ordinary catalog, Info and allocation range`, async () => {
      const { bytes, xref, size } = xrefStreamFixture();
      const before = bytes.slice();
      const saved = await edit.save(bytes);
      expect(saved.subarray(0, before.length)).toEqual(before);
      expect(decodeRawLatin1(saved.subarray(before.length))).toContain(edit.marker);
      const { fields, prev } = finalTrailer(saved);
      expect(prev).toBe(xref);
      expect(fields.get("Root")).toBe("2 0 R");
      expect(fields.get("Info")).toBe("1 3 R");
      const objects = new Map(parseAllPdfObjects(saved).map((obj) => [obj.objectNumber, obj]));
      const catalog = attachmentReference(fields.get("Root"), objects);
      const info = attachmentReference(fields.get("Info"), objects);
      if (!catalog || !info) throw new Error("Missing the referenced catalog or Info generation");
      expect(attachmentFields(attachmentDictionary(catalog)).get("Pages")).toBe("3 0 R");
      expect(attachmentFields(attachmentDictionary(info)).get("Title")).toBe("(Notes)");
      expect(objects.has(7)).toBe(false);
      expect(objects.get(size)?.generationNumber).toBe(0);
      expect(fields.get("Size")).toBe(String(Math.max(...objects.keys()) + 1));
    });
  }
});
