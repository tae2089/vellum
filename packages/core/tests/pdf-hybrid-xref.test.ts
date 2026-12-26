import { expect, it } from "vitest";
import { parseAllPdfObjects } from "../src/pdf-objstm.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";

function row(offset: number, generation = 0) {
  return `${String(offset).padStart(10, "0")} ${String(generation).padStart(5, "0")} n \n`;
}

function objectStream(id: number, name: string) {
  const body = `4 0 (${name})`;
  return `${id} 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Length ${body.length} >>\nstream\n${body}\nendstream\nendobj\n`;
}

function hybrid() {
  let pdf = "%PDF-1.7\n";
  const catalog = pdf.length;
  pdf += "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Example 4 0 R >>\nendobj\n";
  const pages = pdf.length;
  pdf += "2 0 obj\n<< /Type /Pages /Count 0 /Kids [] >>\nendobj\n";
  const old = pdf.length;
  pdf += "4 0 obj\n(Draft)\nendobj\n";
  const initial = pdf.length;
  pdf += `xref\n0 3\n0000000000 65535 f \n${row(catalog)}${row(pages)}4 1\n${row(old)}trailer\n<< /Root 1 0 R /Size 5 >>\nstartxref\n${initial}\n%%EOF\n`;

  const packed = pdf.length;
  pdf += objectStream(5, "Final");
  const supplement = pdf.length;
  pdf +=
    "6 0 obj\n<< /Type /XRef /Index [4 1] /W [1 1 1] /Size 7 /Length 3 >>\nstream\n\x02\x05\x00\nendstream\nendobj\n";
  const current = pdf.length;
  pdf += `xref\n4 3\n0000000000 00000 f \n${row(packed)}${row(supplement)}trailer\n<< /Root 1 0 R /Size 7 /XRefStm ${supplement} /Prev ${initial} >>\nstartxref\n${current}\n%%EOF\n`;
  return { pdf, current, old };
}

function read(input: string) {
  const value = parseAllPdfObjects(encodeRawLatin1(input)).find((obj) => obj.objectNumber === 4);
  return value && decodeRawLatin1(value.bodyBytes).trim();
}

it("lets a hybrid supplement override a classic placeholder in the same revision", () => {
  expect(read(hybrid().pdf)).toBe("(Final)");
});

it("uses the most recent classic row, including a free entry, ahead of earlier type 2 rows", () => {
  const { pdf, current, old } = hybrid();
  const revised = `${pdf}4 0 obj\n(Archived)\nendobj\n`;
  const tail = (entry: string) =>
    `xref\n4 1\n${entry}trailer\n<< /Root 1 0 R /Size 7 /Prev ${current} >>\nstartxref\n${revised.length}\n%%EOF\n`;
  expect(read(revised + tail(row(pdf.length)))).toBe("(Archived)");
  expect(read(revised + tail(row(old)))).toBe("(Draft)");
  expect(read(revised + tail("0000000000 00001 f \n"))).toBeUndefined();
});

it("does not substitute older content if the supplementary stream cannot be read", () => {
  const { pdf } = hybrid();
  const unavailable = pdf.replace("/W [1 1 1]", "/W [1 1 2]");
  expect(() => read(unavailable)).toThrowError(
    expect.objectContaining({ code: "PAGE_OPERATION_FAILED" }),
  );
});
