import { describe, expect, it } from "vitest";
import { deduplicatePdfStreams } from "../src/pdf-optimizer-gc.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import {
  pdfReferenceNumbers,
  pdfReferenceStrings,
  scanPdfReferences,
} from "../src/pdf-reference-scan.js";

function measureReads(repetitions: number) {
  const text = "[1 0 R (7 0 R) /Id 20 1 R % caption\n 19 0 R] ".repeat(repetitions);
  let reads = 0;
  // Count indexed reads in the actual scanner without relying on machine speed.
  const input = new Proxy<ArrayLike<string>>(
    { length: text.length },
    {
      get(target, key) {
        if (key === "length") return target.length;
        reads++;
        return text[Number(key)];
      },
    },
  );
  expect(Array.from(scanPdfReferences(input))).toHaveLength(3 * repetitions);
  expect(reads).toBeGreaterThanOrEqual(text.length);
  expect(reads).toBeLessThan(10 * text.length);
  return reads;
}

describe("PDF indirect reference scanning (#1658)", () => {
  it("doubles character reads when the input doubles", () => {
    const reads = measureReads(128);
    expect(measureReads(256) / reads).toBeCloseTo(2, 2);
  });

  it("remaps only object numbers, leaving captions and stream bytes untouched", () => {
    const stream = "<< /Length 5 >>\nstream\n7 0 R\nendstream";
    const body = "<< /Title (7 0 R) /Contents [7\t0 R 7 % page\n0 R] >>";
    const result = deduplicatePdfStreams(
      [body, stream, stream].map((value, index) => ({
        objectNumber: index + 5,
        generationNumber: 0,
        bodyBytes: encodeRawLatin1(value),
      })),
    );
    expect(result.objects.map((obj) => decodeRawLatin1(obj.bodyBytes))).toEqual([
      "<< /Title (7 0 R) /Contents [6\t0 R 6 % page\n0 R] >>",
      stream,
    ]);
  });

  it("returns zero-based, end-exclusive offsets for each object number and full reference", () => {
    const text = "<< /A 12 2 R /B 3 0 R >>";
    expect([...scanPdfReferences(text)]).toEqual([
      { objectNumber: 12, generationNumber: 2, start: 6, numberEnd: 8, end: 12 },
      { objectNumber: 3, generationNumber: 0, start: 16, numberEnd: 17, end: 21 },
    ]);
  });

  it("returns the original token spelling and duplicate numbers in the helper results", () => {
    const text = "[0005 03 R (7 0 R) 9\t0 R 5 % generation\n1 R]";
    expect(pdfReferenceNumbers(text)).toEqual([5, 9, 5]);
    expect(pdfReferenceStrings(text)).toEqual(["0005 03 R", "9\t0 R", "5 % generation\n1 R"]);
  });

  it("preserves reference order and repeated occurrences inside arrays and dictionaries", () => {
    const text = "<< /Contents [27 0 R 4 8 R 27 0 R] /Resources << /F1 9 1 R>> >>";
    const refs = [...scanPdfReferences(text)];
    expect(
      refs.map(({ objectNumber, generationNumber }) => [objectNumber, generationNumber]),
    ).toEqual([
      [27, 0],
      [4, 8],
      [27, 0],
      [9, 1],
    ]);
    expect(refs.map(({ start, end }) => text.slice(start, end))).toEqual([
      "27 0 R",
      "4 8 R",
      "27 0 R",
      "9 1 R",
    ]);
    expect(refs.map(({ start }) => start)).toEqual([
      text.indexOf("27"),
      text.indexOf("4 8"),
      text.lastIndexOf("27"),
      text.indexOf("9 1"),
    ]);
  });

  it.each([" ", "\t", "\r", "\n", "\r\n", "\f", "\0", " \r\n\t "])(
    "accepts PDF whitespace %j between all reference tokens",
    (space) => {
      const reference = ["15", "3", "R"].join(space);
      const text = `[${reference}]`;
      expect([...scanPdfReferences(text)]).toEqual([
        {
          objectNumber: 15,
          generationNumber: 3,
          start: 1,
          numberEnd: 3,
          end: 1 + reference.length,
        },
      ]);
    },
  );

  it("includes intervening comments in the span and skips reference-like comment text", () => {
    const before = "% Original 41 0 R\r\n/Contents ";
    const reference = "0025 % page content 39 0 R\r\n 02% revision\nR";
    const text = `${before}${reference}% old value 15 0 R`;
    expect([...scanPdfReferences(text)]).toEqual([
      {
        objectNumber: 25,
        generationNumber: 2,
        start: before.length,
        numberEnd: before.length + 4,
        end: before.length + reference.length,
      },
    ]);
  });

  it("ignores nested and escaped strings, names and hex strings before a reference", () => {
    const prefix = [
      "<< /Label (sheet (12 0 R) \\(13 1 R\\) \\\\ 14 2 R)",
      "/Code <313520302052> /Name /16#200#20R /Title (50% complete)",
      "/Resources ",
    ].join(" ");
    const text = `${prefix}17 3 R>>`;
    expect([...scanPdfReferences(text)]).toEqual([
      {
        objectNumber: 17,
        generationNumber: 3,
        start: prefix.length,
        numberEnd: prefix.length + 2,
        end: prefix.length + 6,
      },
    ]);
  });

  it("distinguishes name tokens from object numbers and the R operator", () => {
    for (const text of ["/12 0 R", "/Font12 0 R", "12 0 /R", "0 1 1 RG"]) {
      expect([...scanPdfReferences(text)]).toEqual([]);
    }
  });

  it("does not consume the next reference when matching ordinary numbers in an array", () => {
    const text = "[12 9 36 4 0 R 27 11 5 2 R]";
    const refs = [...scanPdfReferences(text)];
    expect(refs.map(({ start, end }) => text.slice(start, end))).toEqual(["4 0 R", "5 2 R"]);
  });

  it("skips ordinary number arrays, including real and negative values", () => {
    const text = "<< /MediaBox [0 0 612 792] /Matrix [1 0 0 1 -2.5 4] /Widths [278 944 556] >>";
    expect([...scanPdfReferences(text)]).toEqual([]);
  });

  it.each([
    { number: "0000000001", generation: "00000", objectNumber: 1, generationNumber: 0 },
    {
      number: "2147483647",
      generation: "65535",
      objectNumber: 2147483647,
      generationNumber: 65535,
    },
  ])(
    "accepts the complete boundary tokens $number $generation R",
    ({ number, generation, objectNumber, generationNumber }) => {
      const text = [number, generation, "R"].join(" ");
      expect([...scanPdfReferences(text)]).toEqual([
        { objectNumber, generationNumber, start: 0, numberEnd: 10, end: 18 },
      ]);
    },
  );

  it.each(["0 0 R", "0000 1 R", "2147483648 0 R", "1 65536 R", "00000000001 0 R", "1 000001 R"])(
    "excludes %s without losing the following valid reference",
    (invalid) => {
      const text = `[${invalid} 7 1 R]`;
      const start = text.indexOf("7 1 R");
      expect([...scanPdfReferences(text)]).toEqual([
        {
          objectNumber: 7,
          generationNumber: 1,
          start,
          numberEnd: start + 1,
          end: text.length - 1,
        },
      ]);
    },
  );
});
