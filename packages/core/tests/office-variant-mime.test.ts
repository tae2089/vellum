import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolveMimeType } from "../src/document-loader.js";

const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../../tests/fixtures/${name}`, import.meta.url)));
const OOXML = "application/vnd.openxmlformats-officedocument";

describe("Office macro, template and slide show MIME types (#2684)", () => {
  it.each([
    [
      "rich-korean-sample.docx",
      `${OOXML}.wordprocessingml.document`,
      ["application/vnd.ms-word.document.macroEnabled.12", `${OOXML}.wordprocessingml.template`],
    ],
    [
      "korean-sample.xlsx",
      `${OOXML}.spreadsheetml.sheet`,
      ["application/vnd.ms-excel.sheet.macroEnabled.12", `${OOXML}.spreadsheetml.template`],
    ],
    [
      "korean-sample.pptx",
      `${OOXML}.presentationml.presentation`,
      [
        "application/vnd.ms-powerpoint.presentation.macroEnabled.12",
        `${OOXML}.presentationml.template`,
        `${OOXML}.presentationml.slideshow`,
      ],
    ],
  ])("opens %s content under the type the browser reports", (file, expected, reported) => {
    for (const type of reported) expect(resolveMimeType(type, fixture(file))).toBe(expected);
  });

  it("keeps the reported type when the content is not an Office package", () => {
    const type = "application/vnd.ms-excel.sheet.macroEnabled.12";
    expect(resolveMimeType(type, new Uint8Array([1, 2, 3]))).toBe(type);
  });
});
