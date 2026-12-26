import { afterEach, describe, expect, it, vi } from "vitest";
import {
  openAttachmentReader,
  readPdfAttachmentList,
  readPdfAttachments,
} from "../src/pdf-attachment-reader.js";
import * as flate from "../src/pdf-flate.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { PdfToolObjects } from "../src/pdf-tool-objects.js";

interface Stream {
  text: string;
  filter?: string;
}

// Every entry is a distinct inline Filespec, including aliases of the same stream.
function fixture(streams: Stream[], references = streams.map((_, i) => i)) {
  const specs = references.map(
    (index, i) => `<< /Type /Filespec /F (file-${i}.txt) /EF << /F ${index + 2} 0 R >> >>`,
  );
  const bodies = [`<< /Type /Catalog /AF [${specs.join(" ")}] >>`];
  for (const { text, filter } of streams) {
    const bytes = encodeRawLatin1(text);
    const payload = filter === "/FlateDecode" ? flate.zlibDeflateSync(bytes) : bytes;
    bodies.push(
      `<< /Type /EmbeddedFile /Length ${payload.byteLength} ${filter ? `/Filter ${filter}` : ""} >>\n` +
        `stream\n${decodeRawLatin1(payload)}\nendstream`,
    );
  }
  let pdf = "%PDF-2.0\n";
  const xref = ["0000000000 65535 f \n"];
  for (const [index, body] of bodies.entries()) {
    xref.push(`${String(pdf.length).padStart(10, "0")} 00000 n \n`);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const offset = pdf.length;
  pdf += `xref\n0 ${xref.length}\n${xref.join("")}`;
  pdf += `trailer\n<< /Size ${xref.length} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
  return encodeRawLatin1(pdf);
}

function compressed(text: string) {
  return { text, filter: "/FlateDecode" };
}

afterEach(() => vi.restoreAllMocks());

describe("on-demand PDF attachment reader (#1486)", () => {
  it("lists metadata without inflating and reads only the requested attachment", async () => {
    const inflate = vi.spyOn(flate, "zlibInflateAsync");
    const input = new PdfToolObjects(fixture([compressed("abc"), compressed("defg")]));
    const reader = openAttachmentReader(input);
    expect(reader.list).toEqual(readPdfAttachmentList(input));
    expect(reader.list.map((item) => item.fileName)).toEqual(["file-0.txt", "file-1.txt"]);
    for (const item of reader.list) expect(item).not.toHaveProperty("data");
    expect(inflate).not.toHaveBeenCalled();
    await expect(reader.read("absent")).rejects.toMatchObject({ code: "PDF_METADATA_FAILED" });
    expect(inflate).not.toHaveBeenCalled();
    const { id } = reader.list[1];
    reader.list[1].fileName = "renamed.txt";
    await expect(reader.read(id)).resolves.toMatchObject({
      id,
      fileName: "file-1.txt",
      size: 4,
      data: encodeRawLatin1("defg"),
    });
    expect(inflate).toHaveBeenCalledTimes(1);
  });

  it("decodes concurrent aliases once and returns independently transferable bytes", async () => {
    const inflate = vi.spyOn(flate, "zlibInflateAsync");
    const bytes = fixture([compressed("abc")], [0, 0]);
    const reader = openAttachmentReader(new PdfToolObjects(bytes), { maxTotalBytes: 6 });
    const [a, b] = reader.list;
    const [first, second, alias] = await Promise.all([
      reader.read(a.id),
      reader.read(a.id),
      reader.read(b.id),
    ]);
    expect(first.data.buffer).not.toBe(bytes.buffer);
    first.data.fill(0);
    expect(second.data).toEqual(encodeRawLatin1("abc"));
    structuredClone(second.data, { transfer: [second.data.buffer] });
    expect(alias.data).toEqual(encodeRawLatin1("abc"));
    const again = await reader.read(a.id);
    expect(again.data).toEqual(encodeRawLatin1("abc"));
    expect(inflate).toHaveBeenCalledTimes(1);
  });

  it("charges copied results separately from the cost of decoding their shared stream", async () => {
    const inflate = vi.spyOn(flate, "zlibInflateAsync");
    const bytes = fixture([compressed("abc"), compressed("d")], [0, 0, 0, 1]);
    const attachments = await readPdfAttachments(new PdfToolObjects(bytes), { maxTotalBytes: 7 });
    expect(attachments.map((item) => item.size)).toEqual([3, 3, 0, 1]);
    expect(attachments[2].skippedReason).toContain("size limit");
    expect(inflate.mock.calls.map(([, limit]) => limit)).toEqual([7, 1]);
  });

  it("charges a failed attempt only once and shares the remainder across pending reads", async () => {
    const inflate = vi.spyOn(flate, "zlibInflateAsync");
    const bytes = fixture([compressed("abcd"), compressed("xy"), compressed("z")], [0, 0, 1, 2]);
    const reader = openAttachmentReader(new PdfToolObjects(bytes), {
      maxTotalBytes: 5,
      maxAttachmentBytes: 3,
    });
    const files = await Promise.all(reader.list.map(({ id }) => reader.read(id)));
    expect(files.map((item) => item.size)).toEqual([0, 0, 2, 0]);
    for (const i of [0, 1, 3]) expect(files[i].skippedReason).toContain("size limit");
    await expect(reader.read(reader.list[0].id)).resolves.toMatchObject({ size: 0 });
    expect(inflate.mock.calls.map(([, limit]) => limit)).toEqual([3, 2]);
  });

  it("counts a rejected decoder attempt without blocking a cached alias", async () => {
    const inflate = vi.spyOn(flate, "zlibInflateAsync").mockRejectedValueOnce(new Error("decode"));
    const bytes = fixture([compressed("a"), compressed("abc"), compressed("d")], [0, 1, 1, 2]);
    const files = await readPdfAttachments(new PdfToolObjects(bytes), {
      maxTotalBytes: 6,
      maxAttachmentBytes: 3,
    });
    expect(files.map((item) => item.size)).toEqual([0, 3, 3, 0]);
    expect(inflate).toHaveBeenCalledTimes(2);
  });

  it.each([undefined, "/LZWDecode", "[/ASCII85Decode /FlateDecode]"])(
    "limits raw output without aliasing a host Buffer for filter %s",
    async (filter) => {
      const inflate = vi.spyOn(flate, "zlibInflateAsync");
      const pdf = Buffer.from(
        fixture([
          { text: "abc", filter },
          { text: "de", filter },
        ]),
      );
      const original = Buffer.from(pdf);
      const input = new PdfToolObjects(pdf);
      const reader = openAttachmentReader(input, { maxTotalBytes: 4 });
      const file = await reader.read(reader.list[0].id);
      expect(file.compressed).toBe(Boolean(filter));
      expect(file.data).toEqual(encodeRawLatin1("abc"));
      expect(file.data.buffer).not.toBe(pdf.buffer);
      file.data.fill(0);
      expect(pdf).toEqual(original);
      await expect(reader.read(reader.list[1].id)).resolves.toMatchObject({
        size: 0,
        skippedReason: expect.stringContaining("size limit"),
      });
      const files = await readPdfAttachments(input, { maxAttachmentBytes: 2 });
      expect(files.map((item) => item.size)).toEqual([0, 2]);
      const limited = await readPdfAttachments(input, { maxAttachmentBytes: 2, maxTotalBytes: 3 });
      expect(limited.map((item) => item.size)).toEqual([0, 0]);
      expect(inflate).not.toHaveBeenCalled();
    },
  );

  it("rejects attachment 257 before decoding even if all files share one stream", async () => {
    const inflate = vi.spyOn(flate, "zlibInflateAsync");
    const input = (count: number) =>
      new PdfToolObjects(fixture([compressed("a")], Array(count).fill(0)));
    expect(openAttachmentReader(input(256)).list).toHaveLength(256);
    const limit = expect.objectContaining({
      name: "VellumError",
      code: "PDF_ATTACHMENT_LIMIT_EXCEEDED",
      details: { limit: 256 },
    });
    const over = input(257);
    expect(() => openAttachmentReader(over)).toThrowError(limit);
    expect(() => readPdfAttachmentList(over)).toThrowError(limit);
    await expect(readPdfAttachments(over)).rejects.toThrowError(limit);
    expect(inflate).not.toHaveBeenCalled();
  });
});
