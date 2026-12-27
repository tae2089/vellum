import { expect, it, vi } from "vitest";
import { VellumError } from "../src/errors.js";
import { listPdfAttachments } from "../src/pdf-attachments.js";
import { zlibDeflateSync } from "../src/pdf-flate.js";
import * as inflate from "../src/pdf-flate-inflate.js";
import { extractPdfLayers } from "../src/pdf-layers.js";
import { parseAllPdfObjects } from "../src/pdf-objstm.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import {
  extractAllXfaXmlFromPdf,
  extractXfaXmlFromPdf,
  saveXfaValuesToPdf,
} from "../src/xfa-writer.js";

// Exercise exact boundaries on ordinary short streams, including the remaining
// allowance on the last stream. Browser tests also use the production limits.
vi.mock("../src/pdf-data-limits.js", async (importOriginal) => {
  const limits: [string, number][] = [
    ["MAX_OBJECT_STREAMS", 3],
    ["MAX_OBJECTS_PER_STREAM", 3],
    ["MAX_TOTAL_STREAM_OBJECTS", 4],
    ["MAX_OBJECT_STREAM_BYTES", 64],
    ["MAX_TOTAL_OBJECT_STREAM_BYTES", 96],
    ["MAX_XFA_BYTES", 32],
    ["MAX_XFA_PACKETS", 4],
  ];
  return {
    ...(await importOriginal<typeof import("../src/pdf-data-limits.js")>()),
    ...Object.fromEntries(limits),
  };
});

function stream(data: string, entries = "", flate = false) {
  const body = flate ? decodeRawLatin1(zlibDeflateSync(encodeRawLatin1(data))) : data;
  const filter = flate ? "/Filter /FlateDecode" : "";
  return `<< ${entries} ${filter} /Length ${body.length} >>\nstream\n${body}\nendstream`;
}

function pdf(...bodies: string[]) {
  return encodeRawLatin1(
    `%PDF-1.7\n${bodies.map((s, i) => `${i + 1} 0 obj\n${s}\nendobj\n`).join("")}trailer << /Root 1 0 R >>\n%%EOF\n`,
  );
}

function packed(ids: number[], bytes = 0, flate = false) {
  const header = ids.map((n, i) => `${n} ${i * 4} `).join("");
  const data = header + "(a) ".repeat(ids.length);
  return stream(
    data.padEnd(bytes),
    `/Type /ObjStm /N ${ids.length} /First ${header.length}`,
    flate,
  );
}

function limit(read: () => unknown, kind: string, max: number) {
  expect(read).toThrowError(
    expect.objectContaining({
      code: "PDF_DATA_LIMIT_EXCEEDED",
      details: { kind, limit: max },
    }),
  );
}

it.each([false, true])(
  "counts decoded and raw bytes together (last stream flate = %s)",
  (flate) => {
    const source = (size: number) => pdf(packed([10], 64, !flate), packed([11], size, flate));
    for (const n of [31, 32]) expect(parseAllPdfObjects(source(n))).toHaveLength(4);
    for (const read of [parseAllPdfObjects, listPdfAttachments, extractPdfLayers]) {
      limit(() => read(source(33)), "object-stream-bytes", 96);
    }
    limit(() => parseAllPdfObjects(pdf(packed([10], 65, flate))), "object-stream-bytes", 64);
  },
);

it("counts stream objects even if another stream contains an earlier version", () => {
  const first = packed([10, 11, 12]);
  expect(parseAllPdfObjects(pdf(first, packed([13])))).toHaveLength(6);
  limit(() => parseAllPdfObjects(pdf(first, packed([11, 12]))), "stream-objects", 4);
  limit(() => parseAllPdfObjects(pdf(packed([10, 11, 12, 13]))), "objects-per-stream", 3);
  const three = [packed([10]), packed([11]), packed([12])];
  expect(parseAllPdfObjects(pdf(...three))).toHaveLength(6);
  limit(() => parseAllPdfObjects(pdf(...three, packed([13]))), "object-streams", 3);
});

function form(size: number, datasetsCount = 3) {
  const refs = "(datasets) 3 0 R ".repeat(datasetsCount);
  return pdf(
    `<< /XFA [(template) 2 0 R ${refs}] >>`,
    stream("<form/>".padEnd(23)),
    stream("<data/>".padEnd(size), "", true),
  );
}

it("inflates a repeated XFA packet exactly once and charges its decoded bytes once", () => {
  const decode = vi.spyOn(inflate, "zlibInflateSync");
  try {
    expect(extractAllXfaXmlFromPdf(form(9))).toBe("<form/>                \n<data/>  ");
    expect(decode).toHaveBeenCalledTimes(1);
    expect(extractAllXfaXmlFromPdf(form(8))).toBe("<form/>                \n<data/> ");
    limit(() => extractAllXfaXmlFromPdf(form(10)), "xfa-bytes", 32);
    limit(() => extractXfaXmlFromPdf(form(33)), "xfa-bytes", 32);
    decode.mockClear();
    for (const read of [extractAllXfaXmlFromPdf, extractXfaXmlFromPdf]) {
      limit(() => read(form(8, 4)), "xfa-packets", 4);
    }
    expect(decode).not.toHaveBeenCalled();
  } finally {
    decode.mockRestore();
  }
});

it("raises a domain error when the next stream starts with no bytes left", () => {
  const source = pdf(packed([10], 64), packed([11], 32), packed([12], 16, true));
  expect(() => parseAllPdfObjects(source)).toThrowError(VellumError);
});

it("checks edited datasets with the other packets before saving", () => {
  const source = pdf(
    "<< /XFA [(template) 2 0 R (datasets) 3 0 R] >>",
    stream("<form/>"),
    stream("<data><a>1</a></data>"),
  );
  limit(() => saveXfaValuesToPdf(source, { a: "한글" }), "xfa-bytes", 32);
});
