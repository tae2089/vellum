import { describe, expect, it } from "vitest";
import { buildLatinTestFont } from "../../../tests/e2e/korean-font-fixture.js";
import { createPdfFromHtml, createPdfFromMarkdown } from "../src/pdf-convert-extract.js";
import { decodeRawLatin1 } from "../src/pdf-raw-latin1.js";

const ttfFontBytes = buildLatinTestFont();

describe("PDF conversion bold runs #4144", () => {
  it.each([
    { input: "Abc", bold: "A**b**c", convert: createPdfFromMarkdown },
    { input: "<p>Abc</p>", bold: "<p>A<strong>b</strong>c</p>", convert: createPdfFromHtml },
  ])(
    "strokes only the embedded $input bold run and resets fill for following text",
    ({ input, bold, convert }) => {
      const pdf = decodeRawLatin1(convert(bold, { ttfFontBytes, fontSize: 24 }));
      const commands = pdf.split("\n").filter((line) => line.includes(" Tj"));
      expect(commands).toHaveLength(3);
      expect(commands[0]).toMatch(/^\/F1 24 Tf .* Tj$/);
      expect(commands[1]).toMatch(/^\/F1 24 Tf 1(?:\.0+)? w 2 Tr <[0-9A-F]{4}> Tj 0 Tr$/);
      expect(commands[2]).toMatch(/^\/F1 24 Tf <[0-9A-F]{4}> Tj$/);
      expect(pdf).not.toContain("/F2");
      expect(pdf.match(/\/FontFile2\b/g)).toHaveLength(1);

      const plainEmbedded = decodeRawLatin1(convert(input, { ttfFontBytes, fontSize: 24 }));
      expect(plainEmbedded).not.toMatch(/\b[02] Tr\b/);
      const builtIn = decodeRawLatin1(convert(bold));
      const builtInFonts = builtIn
        .split("\n")
        .filter((line) => line.includes(" Tj"))
        .map((line) => line.split(" ")[0]);
      expect(builtInFonts).toEqual(["/F1", "/F2", "/F1"]);
      expect(builtIn).toContain("/BaseFont /Helvetica-Bold");
      expect(builtIn).not.toContain("2 Tr");
    },
  );
});
