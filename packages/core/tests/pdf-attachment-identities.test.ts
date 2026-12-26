import { describe, expect, it } from "vitest";
import {
  extractPdfAttachments,
  listPdfAttachments,
  type PdfAttachmentMeta,
} from "../src/pdf-attachments.js";
import { zlibDeflateSync } from "../src/pdf-flate.js";
import { decodeRawLatin1, encodePdfTextString, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";

const abc = new Uint8Array([65, 66, 67]);
const x = { key: "x.txt", spec: 4, stream: 6 };
const y = { key: "y.txt", spec: 5, stream: 6 };

interface FileEntry {
  key: string;
  spec: number;
  stream: number;
  displayName?: string;
  inline?: boolean;
}

function fileSpec({ key, spec, stream, displayName }: FileEntry) {
  const name = encodePdfTextString(displayName ?? key);
  return `<< /Type /Filespec /F ${name} /Desc (File ${spec}) /AFRelationship /Data /EF << /F ${stream} 0 R >> >>`;
}

function attachmentPdf(files: FileEntry[], { flate = false, repeat = false } = {}): Uint8Array {
  // Keep the name-tree keys and object numbers stable when display names change.
  const pairs = files
    .map((file) => {
      const value = file.inline ? fileSpec(file) : `${file.spec} 0 R`;
      return `(${file.key}) ${value}`;
    })
    .join(" ");
  const af = repeat ? "/AF [4 0 R 4 0 R]" : "";
  const bodies = new Map<number, string>([
    [
      1,
      `<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [${pairs}] >> >> ${af} >>`,
    ],
    [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> ${af} >>`],
  ]);
  const encoded = flate ? zlibDeflateSync(abc) : abc;
  const filter = flate ? "/Filter /FlateDecode" : "";
  const data = decodeRawLatin1(encoded);
  for (const file of files) {
    if (!file.inline) bodies.set(file.spec, fileSpec(file));
    bodies.set(
      file.stream,
      `<< /Type /EmbeddedFile /Subtype /text#2Fplain ${filter} /Length ${encoded.byteLength} >>\nstream\n${data}\nendstream`,
    );
  }
  let text = "%PDF-2.0\n";
  const xref = ["0000000000 65535 f \n"];
  const max = Math.max(...bodies.keys());
  for (let id = 1; id <= max; id++) {
    xref.push(`${String(text.length).padStart(10, "0")} 00000 n \n`);
    text += `${id} 0 obj\n${bodies.get(id) ?? "null"}\nendobj\n`;
  }
  const offset = text.length;
  text += `xref\n0 ${xref.length}\n${xref.join("")}`;
  text += `trailer\n<< /Size ${xref.length} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
  return encodeRawLatin1(text);
}

function identity(entry: Pick<PdfAttachmentMeta, "id" | "fileName" | "description">) {
  const { id, fileName, description } = entry;
  return { id, fileName, description };
}

async function readFiles(bytes: Uint8Array, names: string[]) {
  const listed = listPdfAttachments(bytes);
  const extracted = await extractPdfAttachments(bytes);
  expect(listed.map((entry) => entry.fileName)).toEqual(names);
  expect(extracted.map(identity)).toEqual(listed.map(identity));
  expect.soft(new Set(listed.map((entry) => entry.id)).size).toBe(names.length);
  expect.soft(new Set(extracted.map((entry) => entry.id)).size).toBe(names.length);
  for (const entry of extracted) {
    expect(entry.data).toEqual(abc);
    expect(entry.skippedReason).toBeUndefined();
  }
  return { listed, extracted, ids: listed.map((entry) => entry.id) };
}

describe("PDF attachment identities (#1136)", () => {
  it("distinguishes Filespecs 4 and 5 sharing the stream at 6", async () => {
    const pdf = attachmentPdf([x, y]);
    const { ids } = await readFiles(pdf, ["x.txt", "y.txt"]);
    expect(listPdfAttachments(pdf.slice()).map((file) => file.id)).toEqual(ids);
  });

  it("preserves the original stream IDs for separate copies of the same bytes", async () => {
    const pdf = attachmentPdf([x, { ...y, stream: 10 }]);
    const { ids } = await readFiles(pdf, ["x.txt", "y.txt"]);
    expect(ids).toEqual(["att-6", "att-10"]);
  });

  it("keeps the mapping when both Filespecs use the same display name", async () => {
    const baseline = await readFiles(attachmentPdf([x, y]), ["x.txt", "y.txt"]);
    const displayName = "공유.txt";
    const renamed = attachmentPdf([
      { ...x, displayName },
      { ...y, displayName },
    ]);
    const { ids, listed } = await readFiles(renamed, [displayName, displayName]);
    expect(listed.map((file) => file.description)).toEqual(["File 4", "File 5"]);
    expect(ids).toEqual(baseline.ids);
  });

  it.each([false, true])(
    "retains IDs across extraction limits with FlateDecode=%s",
    async (flate) => {
      const pdf = attachmentPdf([x, y], { flate });
      const { listed, extracted } = await readFiles(pdf, ["x.txt", "y.txt"]);
      const plain = listPdfAttachments(attachmentPdf([x, y]));
      expect(listed.map(identity)).toEqual(plain.map(identity));
      expect(listed.map((file) => file.compressed)).toEqual([flate, flate]);
      expect(extracted.map((file) => file.compressed)).toEqual([false, false]);
      const partial = await extractPdfAttachments(pdf, { maxTotalBytes: 3 });
      expect(partial.map(identity)).toEqual(listed.map(identity));
      expect(partial.map((file) => file.size)).toEqual([3, 0]);
      expect(partial[1]?.skippedReason).toBeTruthy();
      const skipped = await extractPdfAttachments(pdf, { maxAttachmentBytes: 2 });
      expect(skipped.map(identity)).toEqual(listed.map(identity));
      expect(skipped.map((file) => file.data.byteLength)).toEqual([0, 0]);
      expect(skipped.every((file) => Boolean(file.skippedReason))).toBe(true);
    },
  );

  it("preserves the single-stream ID when all links refer to one Filespec", async () => {
    const pdf = attachmentPdf([x], { repeat: true });
    const { ids } = await readFiles(pdf, ["x.txt"]);
    expect(ids).toEqual(["att-6"]);
  });

  it("deduplicates links to one indirect Filespec while retaining another on the same stream", async () => {
    const pdf = attachmentPdf([x, y], { repeat: true });
    const { listed } = await readFiles(pdf, ["x.txt", "y.txt"]);
    expect(listed.map((file) => file.description)).toEqual(["File 4", "File 5"]);
  });

  it("distinguishes three shared entries interleaved with an independent stream", async () => {
    const pdf = attachmentPdf([
      x,
      { key: "xy.txt", spec: 7, stream: 10 },
      y,
      { key: "z.txt", spec: 8, stream: 6 },
    ]);
    const { listed } = await readFiles(pdf, ["x.txt", "xy.txt", "y.txt", "z.txt"]);
    expect(listed.find((file) => file.fileName === "xy.txt")?.id).toBe("att-10");
  });

  it("distinguishes two direct Filespecs and an indirect one sharing a stream", async () => {
    const pdf = attachmentPdf([
      { ...x, inline: true },
      y,
      { key: "z.txt", spec: 7, stream: 6, inline: true },
    ]);
    const { listed } = await readFiles(pdf, ["x.txt", "y.txt", "z.txt"]);
    expect(listPdfAttachments(pdf.slice()).map(identity)).toEqual(listed.map(identity));
  });
});
