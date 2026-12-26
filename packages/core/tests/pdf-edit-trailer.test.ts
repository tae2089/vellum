import { describe, expect, it, vi } from "vitest";
import { VellumError } from "../src/errors.js";
import {
  MAX_EDIT_TRAILER_BYTES,
  MAX_EDIT_TRAILERS,
  PdfEditTrailerReader,
} from "../src/pdf-edit-trailer.js";
import { loadEditablePdfContext } from "../src/pdf-page-tree.js";
import * as pageTree from "../src/pdf-page-tree-parse.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { savePageLabelsToPdf } from "../src/pdf-structure-edit.js";

function sample({
  count = 1,
  length,
  content = "",
}: {
  count?: number;
  length?: number;
  content?: string;
} = {}) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>",
    `<< /Length 5 0 R >>\nstream\n${content}\nendstream`,
    String(content.length),
    "<< /Title (Notes about trailer << >>) >>",
  ];
  let text = "%PDF-1.7\n";
  const entries = ["0000000000 65535 f \n"];
  for (const [i, body] of objects.entries()) {
    entries.push(`${String(text.length).padStart(10, "0")} 00000 n \n`);
    text += `${i + 1} 0 obj\n${body}\nendobj\n`;
  }
  let prevXref = 0;
  for (let i = 0; i < count; i++) {
    const offset = text.length;
    const table = i ? [entries[0]] : entries;
    text += `xref\n0 ${table.length}\n${table.join("")}`;
    const dict = i
      ? `<< /Size 7 /Root 1 0 R /Prev ${prevXref} >>`
      : "<< /Size 7 /Root 1 0 R /Info 6 0 R /ID [<ABC0> <ABC1>] >>";
    const padded = length ? `${dict.slice(0, -2).padEnd(length - 2, " ")}>>` : dict;
    text += `trailer\n${padded}\nstartxref\n${offset}\n%%EOF\n`;
    prevXref = offset;
  }
  return { bytes: encodeRawLatin1(text), prevXref };
}

function edit(bytes: Uint8Array) {
  return savePageLabelsToPdf(bytes, [{ startPage: 0, style: "D", start: 3 }]);
}

function expectLimit(bytes: Uint8Array, kind: string, limit: number) {
  const original = bytes.slice();
  const run = () => edit(bytes);
  expect(run).toThrowError(VellumError);
  expect(run).toThrowError(
    expect.objectContaining({
      code: "PDF_TRAILER_LIMIT_EXCEEDED",
      details: { kind, limit },
    }),
  );
  expect(bytes.every((value, i) => value === original[i])).toBe(true);
}

function measuredScan(count: number) {
  const section = encodeRawLatin1(
    "xref\n0 1\n0000000000 65535 f \ntrailer << /Size 7 /Root 1 0 R >>\nstartxref\n18\n%%EOF\n".repeat(
      count,
    ),
  );
  // Count both the outer walk and the actual dictionary input sent to the parser.
  let reads = 0;
  const measured = new Proxy(section, {
    get(target, key) {
      if (key === "length") return target.length;
      if (key === "subarray") return target.subarray.bind(target);
      reads++;
      return target[Number(key)];
    },
  });
  const parser = vi.spyOn(pageTree, "mergeTrailerMeta");
  try {
    new PdfEditTrailerReader().read(measured);
    expect(parser).toHaveBeenCalledTimes(count);
    const decoded = parser.mock.calls.reduce((sum, [, dict]) => sum + dict.length, 0);
    expect(reads).toBeGreaterThan(0);
    return { reads, decoded };
  } finally {
    parser.mockRestore();
  }
}

describe("classic PDF metadata for editing (#1403)", () => {
  it("visits every dictionary once and scales reads with input length", () => {
    const first = measuredScan(64);
    const second = measuredScan(128);
    expect(second.reads / first.reads).toBeCloseTo(2, 2);
    expect(second.decoded).toBe(2 * first.decoded);
  });

  it("keeps the latest supplied value per field across classic trailer sections", () => {
    const reader = new PdfEditTrailerReader();
    reader.read(encodeRawLatin1("trailer << /Size 5 /Root 1 0 R /Info 4 0 R >>\nstartxref\n11\n"));
    reader.read(encodeRawLatin1("trailer << /Root 7 2 R /ID [<ABCD> <EF01>] >>\nstartxref\n35\n"));
    reader.read(
      encodeRawLatin1("trailer << /Size 12 >>\nstartxref\n95\n%%EOF\n% trailer << /Root 8 0 R >>"),
    );
    expect(reader.meta).toEqual({
      size: 12,
      rootRef: "7 2 R",
      infoRef: "4 0 R",
      idFirstHex: "ABCD",
    });
    expect(reader.prevXref).toBe(95);
  });

  it("excludes stream contents and retains /Prev plus inherited /Info and /ID", () => {
    const content = "(trailer << /Size 8 >>) Tj\n".repeat(MAX_EDIT_TRAILERS);
    const { bytes, prevXref } = sample({ count: 2, content });
    const saved = edit(bytes);
    const update = decodeRawLatin1(saved.subarray(bytes.length));
    expect(update).toContain("/PageLabels");
    expect(update).toContain(`/Prev ${prevXref} /Info 6 0 R /ID [<ABC0>`);
  });

  it("keeps object references in trailer notes inside the same section", () => {
    const source = decodeRawLatin1(sample().bytes);
    const notes = "% see 6 0 obj for file info\n/Notes (see 4 0 obj for contents)";
    const bytes = encodeRawLatin1(source.replace("trailer\n<<", `trailer\n<< ${notes}`));
    const context = loadEditablePdfContext(edit(bytes), "labels");
    expect(context.infoRef).toBe("6 0 R");
    expect(context.idFirstHex).toBe("ABC0");
    expect(context.pages).toHaveLength(1);
  });

  it("accepts the final allowed revision and counts the newly appended trailer", () => {
    const saved = edit(sample({ count: MAX_EDIT_TRAILERS - 1 }).bytes);
    expect(loadEditablePdfContext(saved, "labels").pages).toHaveLength(1);
    expectLimit(saved, "count", MAX_EDIT_TRAILERS);
    expectLimit(sample({ count: MAX_EDIT_TRAILERS + 1 }).bytes, "count", MAX_EDIT_TRAILERS);
  });

  it("accepts the byte limit inclusively and stops on the next byte", () => {
    const { bytes } = sample({ length: MAX_EDIT_TRAILER_BYTES });
    expect(loadEditablePdfContext(bytes, "labels").rootRef).toBe("1 0 R");
    expectLimit(
      sample({ length: MAX_EDIT_TRAILER_BYTES + 1 }).bytes,
      "bytes",
      MAX_EDIT_TRAILER_BYTES,
    );
  });
});
