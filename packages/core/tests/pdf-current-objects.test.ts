import { describe, expect, it } from "vitest";
import { extractPdfAttachments, listPdfAttachments } from "../src/pdf-attachments.js";
import { zlibDeflateSync } from "../src/pdf-flate.js";
import { extractPdfLayers } from "../src/pdf-layers.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { readPdfToolsMetadata } from "../src/pdf-tools-metadata.js";

type Storage = "plain" | "compressed";
type Entry = [kind: 0 | 1 | 2, position: number, index: number];

function flate(source: string) {
  return decodeRawLatin1(zlibDeflateSync(encodeRawLatin1(source)));
}

function payload(dictionary: string, data: string) {
  return `<< ${dictionary} /Length ${data.length} >>\nstream\n${data}\nendstream`;
}

// Each revision contains only changed object numbers. Converting contiguous
// groups to /Index leaves gaps for unchanged objects inherited via /Prev.
function indexRanges(numbers: number[]) {
  const ranges: number[] = [];
  let start = 0;
  while (start < numbers.length) {
    let end = start + 1;
    while (end < numbers.length && numbers[end] === numbers[end - 1] + 1) end++;
    ranges.push(numbers[start], end - start);
    start = end;
  }
  return ranges.join(" ");
}

class Revisions {
  private pdf = "%PDF-1.7\n%\xe2\xe3\xcf\xd3\n";
  private previous = 0;
  private pending = new Map<number, Entry>([[0, [0, 0, 65535]]]);
  private firstRows = new Map<number, Entry>();

  private object(number: number, body: string, generation = 0) {
    this.pending.set(number, [1, this.pdf.length, generation]);
    this.pdf += `${number} ${generation} obj\n${body}\nendobj\n`;
  }

  private metadata(
    storage: Storage,
    container: number,
    name: string,
    file: number,
    visible: boolean,
  ) {
    const state = visible ? "/ON" : "/OFF";
    const bodies = new Map([
      [7, `<< /OCGs [4 0 R] /D << /BaseState ${state} >> >>`],
      [4, `<< /Type /OCG /Name (${name}) >>`],
      [5, `<< /Type /Filespec /F (${name}.txt) /EF << /F ${file} 0 R >> >>`],
    ]);
    if (storage === "plain") {
      for (const [id, body] of bodies) this.object(id, body);
      this.object(container, "null");
      return;
    }
    let header = "";
    let content = "";
    let index = 0;
    for (const [id, body] of bodies) {
      this.pending.set(id, [2, container, index++]);
      header += `${id} ${content.length} `;
      content += `${body}\n`;
    }
    const dictionary = `/Type /ObjStm /N 3 /First ${header.length} /Filter /FlateDecode`;
    this.object(container, payload(dictionary, flate(header + content)));
  }

  private finish(id: number, compact = false) {
    const start = this.pdf.length;
    this.pending.set(id, [1, start, 0]);
    const numbers = [...this.pending.keys()].sort((a, b) => a - b);
    const widths = compact ? [1, 3, 1] : [1, 4, 2];
    const data: number[] = [];
    for (const number of numbers) {
      const entry = this.pending.get(number);
      if (!entry) throw new Error("Missing fixture entry");
      for (const [field, width] of widths.entries()) {
        for (let shift = width - 1; shift >= 0; shift--)
          data.push((entry[field] >>> (8 * shift)) & 255);
      }
    }
    const previous = this.previous ? `/Prev ${this.previous}` : "";
    const filter = compact ? "/Filter /FlateDecode" : "";
    const dictionary = `/Type /XRef /Root 1 0 R /Size ${id + 1} /Index [${indexRanges(numbers)}] /W [${widths.join(" ")}] ${previous} ${filter}`;
    const raw = decodeRawLatin1(new Uint8Array(data));
    this.object(id, payload(dictionary, compact ? flate(raw) : raw));
    this.pdf += `startxref\n${start}\n%%EOF\n`;
    this.previous = start;
    this.pending.clear();
    return encodeRawLatin1(this.pdf);
  }

  first(storage: Storage) {
    this.object(
      1,
      "<< /Type /Catalog /Pages 2 0 R /OCProperties 7 0 R /Names << /EmbeddedFiles << /Names [(report) 5 0 R] >> >> >>",
    );
    this.object(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
    this.object(3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> >>");
    this.object(6, payload("/Type /EmbeddedFile /Subtype /text#2Fplain", "ABC"));
    this.metadata(storage, 8, "Draft", 6, true);
    this.firstRows = new Map(this.pending);
    return this.finish(9);
  }

  second(storage: Storage, compact = false) {
    this.object(10, payload("/Type /EmbeddedFile /Subtype /text#2Fplain", "XYZ"));
    this.metadata(storage, 11, "Final", 10, false);
    return this.finish(12, compact);
  }

  restoreFileAndVisibility() {
    // Reinstate Filespec 5 and OCProperties 7 (original byte offsets or slots
    // 2 and 0 of stream 8). The layer name (4) stays at its second revision.
    for (const id of [5, 7]) {
      const entry = this.firstRows.get(id);
      if (!entry) throw new Error("Missing original object");
      this.pending.set(id, entry);
    }
    return this.finish(13);
  }

  resizePage() {
    this.object(3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << >> >>");
    return this.finish(14);
  }

  reuseFileNumber() {
    // Revision 2 points at file 10. Free 6, then use 6 1 R in the next edit.
    this.pending.set(0, [0, 6, 65535]);
    this.pending.set(6, [0, 0, 1]);
    this.finish(13);
    this.pending.set(0, [0, 0, 65535]);
    this.object(5, "<< /Type /Filespec /F (Reused.txt) /EF << /F 6 1 R >> >>");
    this.object(6, payload("/Type /EmbeddedFile /Subtype /text#2Fplain", "DEF"), 1);
    return this.finish(14);
  }
}

async function expectCurrent(
  bytes: Uint8Array,
  layer: string,
  visible: boolean,
  file: "Draft" | "Final",
) {
  const layers = [{ id: "ocg-4", name: layer, visible, objNum: 4 }];
  const id = file === "Draft" ? "att-6" : "att-10";
  const data = encodeRawLatin1(file === "Draft" ? "ABC" : "XYZ");
  const fileName = `${file}.txt`;
  const attachments = [{ id, fileName, data, size: 3 }];
  const combined = await readPdfToolsMetadata(bytes);
  expect.soft(combined.pdfLayers).toEqual(layers);
  expect.soft(combined.pdfAttachments).toMatchObject(attachments);
  expect.soft(extractPdfLayers(bytes)).toEqual(layers);
  expect.soft(listPdfAttachments(bytes)).toMatchObject([{ id, fileName, compressedSize: 3 }]);
  expect.soft(await extractPdfAttachments(bytes)).toMatchObject(attachments);
}

describe("current PDF objects after incremental saves (#1523)", () => {
  it.each([
    ["compressed", "compressed"],
    ["compressed", "plain"],
    ["plain", "compressed"],
    ["plain", "plain"],
  ] as const)("reads the current layer and attached file after %s to %s", async (first, second) => {
    const pdf = new Revisions();
    await expectCurrent(pdf.first(first), "Draft", true, "Draft");
    await expectCurrent(pdf.second(second), "Final", false, "Final");
  });

  it("decodes a Flate xref with shorter fields and discontiguous /Index ranges", async () => {
    const pdf = new Revisions();
    pdf.first("compressed");
    await expectCurrent(pdf.second("compressed", true), "Final", false, "Final");
  });

  it("uses selected earlier stream entries and inherits an unchanged name through /Prev", async () => {
    const pdf = new Revisions();
    pdf.first("compressed");
    pdf.second("compressed");
    await expectCurrent(pdf.restoreFileAndVisibility(), "Final", true, "Draft");
  });

  it("reselects earlier byte offsets in a PDF that only has uncompressed objects", async () => {
    const pdf = new Revisions();
    pdf.first("plain");
    pdf.second("plain");
    await expectCurrent(pdf.restoreFileAndVisibility(), "Final", true, "Draft");
  });

  it("reads the new generation of a file number reused after it was freed", async () => {
    const pdf = new Revisions();
    pdf.first("compressed");
    pdf.second("compressed");
    const bytes = pdf.reuseFileNumber();
    const file = { id: "att-6", fileName: "Reused.txt", data: encodeRawLatin1("DEF") };
    expect((await readPdfToolsMetadata(bytes)).pdfAttachments).toMatchObject([file]);
    expect(await extractPdfAttachments(bytes)).toMatchObject([file]);
  });

  it("preserves the mixed selection when only the page changes in a fourth revision", async () => {
    const pdf = new Revisions();
    pdf.first("compressed");
    pdf.second("compressed", true);
    pdf.restoreFileAndVisibility();
    await expectCurrent(pdf.resizePage(), "Final", true, "Draft");
  });
});
