import { describe, expect, it } from "vitest";
import { extractPdfAttachments, listPdfAttachments } from "../src/pdf-attachments.js";
import { createPdfPortfolio } from "../src/pdf-convert-extract.js";

const abc = new Uint8Array([65, 66, 67]);
const namesX = "/Names << /EmbeddedFiles << /Names [(x.txt) 4 0 R] >> >>";
const specX = "<< /Type /Filespec /F (x.txt) /AFRelationship /Data /EF << /F 6 0 R >> >>";
const specY = "<< /Type /Filespec /F (y.txt) /AFRelationship /Data /EF << /F 6 0 R >> >>";
const embeddedText =
  "<< /Type /EmbeddedFile /Subtype /text#2Fplain /Length 3 >>\nstream\nABC\nendstream";
const fileAnnotation = "<< /Type /Annot /Subtype /FileAttachment /Rect [10 10 30 30] /FS 4 0 R >>";

interface AttachmentPaths {
  catalog?: string;
  page?: string;
  resources?: string;
  objectFour?: string;
  objectFive?: string;
  extra?: string[];
  root?: string;
  trailerExtra?: string;
  xrefStream?: boolean;
}

/** Build an uncompressed cross-reference stream, including its own entry. */
function withXrefStream(body: string, offsets: number[], trailer: string) {
  const entries = [...offsets, body.length];
  const rows = new Uint8Array(entries.length * 7);
  const view = new DataView(rows.buffer);
  for (const [id, offset] of entries.entries()) {
    view.setUint8(id * 7, id === 0 ? 0 : 1);
    view.setUint32(id * 7 + 1, offset);
    view.setUint16(id * 7 + 5, id === 0 ? 65535 : 0);
  }
  const encoder = new TextEncoder();
  const header = encoder.encode(
    `${body}${offsets.length} 0 obj\n<< /Type /XRef /Size ${entries.length} ${trailer} /W [1 4 2] /Length ${rows.length} >>\nstream\n`,
  );
  const tail = encoder.encode(`\nendstream\nendobj\nstartxref\n${body.length}\n%%EOF\n`);
  return new Uint8Array([...header, ...rows, ...tail]);
}

/** The two file specifications share object 6. Only their incoming links differ. */
function singlePage({
  catalog = "",
  page = "",
  resources = "<< >>",
  objectFour = specX,
  objectFive = specY,
  extra = [],
  root = "1 0 R",
  trailerExtra = "",
  xrefStream = false,
}: AttachmentPaths) {
  const bodies = [
    `<< /Type /Catalog /Pages 2 0 R ${catalog} >>`,
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources ${resources} ${page} >>`,
    objectFour,
    objectFive,
    embeddedText,
    ...extra, // Additional objects start at 7.
  ];
  let text = "%PDF-2.0\n";
  const offsets = [0];
  for (const [index, body] of bodies.entries()) {
    offsets.push(text.length);
    text += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const trailer = `/Root ${root} ${trailerExtra}`;
  if (xrefStream) return withXrefStream(text, offsets, trailer);
  const offset = text.length;
  text += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const start of offsets.slice(1)) text += `${String(start).padStart(10, "0")} 00000 n \n`;
  text += `trailer\n<< /Size ${offsets.length} ${trailer} >>\nstartxref\n${offset}\n%%EOF\n`;
  return new TextEncoder().encode(text);
}

async function expectTextFiles(pdf: Uint8Array, names: string[]) {
  const listed = listPdfAttachments(pdf);
  const extracted = await extractPdfAttachments(pdf, {
    maxTotalBytes: abc.length * Math.max(1, names.length),
  });
  expect.soft(listed.map((item) => item.fileName).sort()).toEqual(names);
  expect(extracted.map((item) => item.fileName).sort()).toEqual(names);
  for (const file of extracted) {
    const meta = listed.find((item) => item.fileName === file.fileName);
    expect(meta).toMatchObject({ id: file.id, compressedSize: 3, mimeType: "text/plain" });
    expect(file.size).toBe(3);
    expect(file.data).toEqual(abc);
    expect(file.skippedReason).toBeUndefined();
  }
}

describe("nested PDF portfolios (#1132)", () => {
  it.each([false, true])(
    "exposes only inner.pdf when it has a text attachment: %s",
    async (hasText) => {
      const textFile = { fileName: "x.txt", mimeType: "text/plain", bytes: abc };
      const inner = createPdfPortfolio(hasText ? [textFile] : []);
      const outer = createPdfPortfolio([
        { fileName: "inner.pdf", mimeType: "application/pdf", bytes: inner },
      ]);
      const expected = { fileName: "inner.pdf", mimeType: "application/pdf", compressed: false };
      const listed = listPdfAttachments(outer);
      const files = await extractPdfAttachments(outer, { maxTotalBytes: inner.byteLength });
      expect.soft(listed).toMatchObject([{ ...expected, compressedSize: inner.byteLength }]);
      expect(files).toMatchObject([{ ...expected, size: inner.byteLength, id: listed[0]?.id }]);
      expect(files[0]?.skippedReason).toBeUndefined();
      expect(files[0]?.data).toEqual(inner);
      await expectTextFiles(inner, hasText ? ["x.txt"] : []);
    },
  );
});

describe("attachment paths from the active PDF catalog (#1135)", () => {
  it("requires the trailer root generation to match the catalog object", async () => {
    await expectTextFiles(singlePage({ catalog: namesX, root: "1 1 R" }), []);
  });

  it.each([
    { kind: "string", trailerExtra: "/Note (Original /Root 9 0 R)" },
    { kind: "comment", trailerExtra: "% Original /Root 9 0 R\n" },
  ])("ignores a root reference in a trailer $kind", async ({ trailerExtra }) => {
    const pdf = singlePage({
      catalog: namesX,
      trailerExtra,
      extra: ["null", "null", "<< /Type /Catalog /Pages 2 0 R /AF [5 0 R] >>"],
    });
    await expectTextFiles(pdf, ["x.txt"]);
  });

  it("uses the replacement catalog in the latest incremental update", async () => {
    const initial = singlePage({ catalog: namesX });
    await expectTextFiles(initial, ["x.txt"]);
    const base = new TextDecoder().decode(initial);
    const previous = base.indexOf("xref\n");
    const next = `${base}7 0 obj\n<< /Type /Catalog /Pages 2 0 R /AF [5 0 R] >>\nendobj\n`;
    const update =
      `xref\n7 1\n${String(base.length).padStart(10, "0")} 00000 n \n` +
      `trailer\n<< /Size 8 /Root 7 0 R /Prev ${previous} >>\nstartxref\n${next.length}\n%%EOF\n`;
    await expectTextFiles(new TextEncoder().encode(next + update), ["y.txt"]);
  });

  it("reads the root in a cross-reference stream at startxref", async () => {
    await expectTextFiles(singlePage({ catalog: namesX, xrefStream: true }), ["x.txt"]);
  });

  it("reads a literal endobj.txt key inside an indirect Names array", async () => {
    const pdf = singlePage({
      catalog: "/Names << /EmbeddedFiles << /Names 7 0 R >> >>",
      objectFour: "<< /Type /Filespec /F (endobj.txt) /EF << /F 6 0 R >> >>",
      extra: ["[(endobj.txt) 4 0 R]"],
    });
    await expectTextFiles(pdf, ["endobj.txt"]);
  });

  it("lists the registered file when object 5 is an unrelated string", async () => {
    await expectTextFiles(singlePage({ catalog: namesX, objectFive: "(unrelated)" }), ["x.txt"]);
  });

  it("ignores an unregistered Filespec even when it shares the registered stream", async () => {
    await expectTextFiles(singlePage({ catalog: namesX }), ["x.txt"]);
  });

  it("keeps both registered Filespecs that share a stream", async () => {
    const catalog = "/Names << /EmbeddedFiles << /Names [(x.txt) 4 0 R (y.txt) 5 0 R] >> >>";
    await expectTextFiles(singlePage({ catalog }), ["x.txt", "y.txt"]);
  });

  it("follows an indirect name dictionary and indirect Kids and Names arrays", async () => {
    const pdf = singlePage({
      catalog: "/Names 7 0 R",
      extra: [
        "<< /EmbeddedFiles 8 0 R >>",
        "<< /Kids 9 0 R >>",
        "[10 0 R]",
        "<< /Limits [(x.txt) (x.txt)] /Names 11 0 R >>",
        "[(x.txt) 4 0 R]",
      ],
    });
    await expectTextFiles(pdf, ["x.txt"]);
  });

  it("follows an associated file registered only on the catalog", async () => {
    await expectTextFiles(singlePage({ catalog: "/AF [5 0 R]" }), ["y.txt"]);
  });

  it("follows an associated file registered only on a page", async () => {
    await expectTextFiles(singlePage({ page: "/AF [4 0 R]" }), ["x.txt"]);
  });

  it("follows a page FileAttachment annotation to its file specification", async () => {
    const pdf = singlePage({ page: "/Annots [7 0 R]", extra: [fileAnnotation] });
    await expectTextFiles(pdf, ["x.txt"]);
  });

  it.each(["8 0 R", "[8 0 R]"])(
    "follows a structure element's associated file through /K %s",
    async (kids) => {
      const pdf = singlePage({
        catalog: "/StructTreeRoot 7 0 R /MarkInfo << /Marked true >>",
        extra: [
          `<< /Type /StructTreeRoot /K ${kids} >>`,
          "<< /Type /StructElem /S /Document /P 7 0 R /AF 9 0 R >>",
          "[5 0 R]",
          "<< /Type /StructElem /S /Div /P 8 0 R /AF [4 0 R] >>",
        ],
      });
      await expectTextFiles(pdf, ["y.txt"]);
    },
  );

  it("follows associated files only on forms linked by page resources", async () => {
    const form = (id: number) =>
      `<< /Type /XObject /Subtype /Form /BBox [0 0 10 10] /AF [${id} 0 R] /Length 3 >>\nstream\nq Q\nendstream`;
    const pdf = singlePage({
      page: "/Contents 9 0 R",
      resources: "7 0 R",
      extra: [
        "<< /XObject << /Fm 8 0 R >> >>",
        form(4),
        "<< /Length 6 >>\nstream\n/Fm Do\nendstream",
        form(5),
      ],
    });
    await expectTextFiles(pdf, ["x.txt"]);
  });

  it("counts one file once across the name tree, associated files and an annotation", async () => {
    const pdf = singlePage({
      catalog: `${namesX} /AF [4 0 R 4 0 R]`,
      page: "/Annots [7 0 R] /AF [4 0 R]",
      extra: [fileAnnotation],
    });
    await expectTextFiles(pdf, ["x.txt"]);
  });

  it("skips repeated or cyclic Kids but visits the reachable leaf", async () => {
    const pdf = singlePage({
      catalog: "/Names << /EmbeddedFiles 7 0 R >>",
      extra: [
        "<< /Kids [7 0 R 8 0 R 8 0 R] >>",
        "<< /Limits [(x.txt) (x.txt)] /Names [(x.txt) 4 0 R] >>",
      ],
    });
    await expectTextFiles(pdf, ["x.txt"]);
  });

  it("excludes files on a page that is outside the catalog's page tree", async () => {
    const pdf = singlePage({
      extra: ["<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /AF [5 0 R] >>"],
    });
    await expectTextFiles(pdf, []);
  });

  it("disregards text that looks like a file reference inside a dictionary string", async () => {
    const pdf = singlePage({
      page: "/Annots [7 0 R]",
      extra: ["<< /Type /Annot /Subtype /Text /Rect [10 10 30 30] /Contents (See /AF [5 0 R]) >>"],
    });
    await expectTextFiles(pdf, []);
  });

  it("does not count a Filespec referenced only by unrelated catalog metadata", async () => {
    const metadata = "/PieceInfo << /Example << /LastModified (D:20250101) /Private 5 0 R >> >>";
    await expectTextFiles(singlePage({ catalog: `${namesX} ${metadata}` }), ["x.txt"]);
  });

  it("ignores a file annotation that no page references", async () => {
    await expectTextFiles(singlePage({ extra: [fileAnnotation] }), []);
  });

  it("requires a matching generation for every referenced Filespec", async () => {
    const catalog = "/Names << /EmbeddedFiles << /Names [(x.txt) 4 0 R (y.txt) 5 1 R] >> >>";
    await expectTextFiles(singlePage({ catalog, page: "/AF [5 1 R]" }), ["x.txt"]);
  });

  it("ignores an annotation reference with a stale generation", async () => {
    const pdf = singlePage({ page: "/Annots [7 1 R]", extra: [fileAnnotation] });
    await expectTextFiles(pdf, []);
  });

  it("does not infer registration from a standalone Filespec without a catalog", async () => {
    const fragment = new TextEncoder().encode(
      `%PDF-1.7\n4 0 obj\n${specX}\nendobj\n6 0 obj\n${embeddedText}\nendobj\n`,
    );
    await expectTextFiles(fragment, []);
  });
});
