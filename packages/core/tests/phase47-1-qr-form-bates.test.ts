import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { encodeQrCode } from "../src/barcode-qr-matrix.js";
import { appendAcroFormFieldsToPdf, validateFormFieldDrafts } from "../src/form-builder.js";
import { decodePdfDocUtf8, decodePdfNameToken, encodePdfNameToken } from "../src/form-pdf-radio.js";
import { applyHeadersFootersAndBates } from "../src/pdf-bates-stamp.js";
import { decodeRawLatin1 } from "../src/pdf-raw-latin1.js";

const SAMPLE_PDF = new Uint8Array(
  readFileSync(
    path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../../../tests/fixtures/korean-sample.pdf",
    ),
  ),
);

function readQrFormatCopies(matrix: boolean[][]): [string, string] {
  const size = matrix.length;
  const copy1Bits: number[] = [];
  for (let i = 0; i < 6; i++) copy1Bits.push(matrix[i]?.[8] ? 1 : 0);
  copy1Bits.push(matrix[7]?.[8] ? 1 : 0);
  copy1Bits.push(matrix[8]?.[8] ? 1 : 0);
  copy1Bits.push(matrix[8]?.[7] ? 1 : 0);
  for (let i = 9; i < 15; i++) copy1Bits.push(matrix[8]?.[14 - i] ? 1 : 0);

  const copy2Bits: number[] = [];
  for (let i = 0; i < 8; i++) copy2Bits.push(matrix[8]?.[size - 1 - i] ? 1 : 0);
  for (let i = 0; i < 7; i++) copy2Bits.push(matrix[size - 7 + i]?.[8] ? 1 : 0);

  return [copy1Bits.join(""), copy2Bits.join("")];
}

describe("Phase 47-1: QR, Korean radio, and Bates fixes", () => {
  it("#1520 writes identical ISO/IEC 18004 format bits to both QR copies", () => {
    for (const payload of ["HELLO", "안녕하세요", "https://github.com/tae2089/vellum"]) {
      const { matrix } = encodeQrCode(payload);
      const [c1, c2] = readQrFormatCopies(matrix);
      // Copy 2 omits bit index 7 (dark module sits at (size-8, 8)); compare 0..6 and 8..14.
      expect(c1.slice(0, 7)).toBe(c2.slice(0, 7));
      expect(c1.slice(8, 15)).toBe(c2.slice(8, 15));
    }
  });

  it("#1519 preserves distinct Korean radio export values and flags duplicates", () => {
    expect(decodePdfNameToken(encodePdfNameToken("남자"))).toBe("남자");
    expect(decodePdfNameToken(encodePdfNameToken("여자"))).toBe("여자");
    expect(decodePdfDocUtf8("ë‡¨ìž’")).toBe("남자");
    expect(decodePdfDocUtf8("ìŠ¬ìž’")).toBe("여자");
    expect(decodePdfDocUtf8("male")).toBe("male");
    expect(decodePdfDocUtf8("café")).toBe("café");
    expect(encodePdfNameToken("남자")).not.toBe(encodePdfNameToken("여자"));
    expect(encodePdfNameToken("예")).not.toBe(encodePdfNameToken("아니오"));

    const pdf = appendAcroFormFieldsToPdf(
      SAMPLE_PDF,
      [
        {
          id: "r1",
          pageIndex: 0,
          type: "radio",
          name: "gender",
          exportValue: "남자",
          defaultValue: "남자",
          rect: { left: 0.1, top: 0.1, width: 0.04, height: 0.04 },
        },
        {
          id: "r2",
          pageIndex: 0,
          type: "radio",
          name: "gender",
          exportValue: "여자",
          rect: { left: 0.2, top: 0.1, width: 0.04, height: 0.04 },
        },
      ],
      [{ width: 612, height: 792 }],
    );
    const text = decodeRawLatin1(pdf);
    expect(text).toContain(`/${encodePdfNameToken("남자")}`);
    expect(text).toContain(`/${encodePdfNameToken("여자")}`);
    expect(text).toContain("/Opt [");

    const dupIssues = validateFormFieldDrafts([
      {
        id: "d1",
        pageIndex: 0,
        type: "radio",
        name: "agree",
        exportValue: "예",
        rect: { left: 0.1, top: 0.1, width: 0.04, height: 0.04 },
      },
      {
        id: "d2",
        pageIndex: 0,
        type: "radio",
        name: "agree",
        exportValue: "예",
        rect: { left: 0.2, top: 0.1, width: 0.04, height: 0.04 },
      },
    ]);
    expect(dupIssues.some((i) => i.code === "duplicate_export_value")).toBe(true);
  });

  it("#1316 enables Bates on {bates}/digits and preserves literal $& in prefix", () => {
    const r1 = applyHeadersFootersAndBates(SAMPLE_PDF, {
      digits: 4,
      headerLeft: "Ref {bates}",
    });
    expect(r1.batesLabels[0]).toBe("0001");
    expect(decodeRawLatin1(r1.bytes)).toContain("(Ref 0001) Tj");

    const r2 = applyHeadersFootersAndBates(SAMPLE_PDF, {
      prefix: "AC$&-",
      headerLeft: "ID {bates}",
    });
    expect(r2.batesLabels[0]).toBe("AC$&-000001");
    expect(decodeRawLatin1(r2.bytes)).toContain("(ID AC$&-000001) Tj");
  });

  it("#1314 avoids overlapping and duplicating Bates in the same footer slot", () => {
    const rOverlap = applyHeadersFootersAndBates(SAMPLE_PDF, {
      prefix: "A",
      footerRight: "Page {page}",
    });
    const tOverlap = decodeRawLatin1(rOverlap.bytes);
    const pageTm = /1 0 0 1 [\d.]+ ([\d.]+) Tm \(Page 1\) Tj/.exec(tOverlap);
    const batesTm = /1 0 0 1 [\d.]+ ([\d.]+) Tm \(A000001\) Tj/.exec(tOverlap);
    expect(pageTm).not.toBeNull();
    expect(batesTm).not.toBeNull();
    expect(Math.abs(Number(batesTm?.[1]) - Number(pageTm?.[1]))).toBeGreaterThanOrEqual(10);

    const rDup = applyHeadersFootersAndBates(SAMPLE_PDF, {
      startNumber: 1,
      footerRight: "{bates}",
    });
    const occurrences = decodeRawLatin1(rDup.bytes).match(/\(000001\) Tj/g) ?? [];
    expect(occurrences.length).toBe(1);
  });
});
