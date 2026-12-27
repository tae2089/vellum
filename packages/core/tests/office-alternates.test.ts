import { expect, test } from "vitest";
import { stripAlternateContentFallbacks } from "../src/adapters/docx/docx-run-parser.js";
import { stripPptxAlternateContent } from "../src/adapters/pptx/pptx-style-refs.js";

const alt = (choices: string, fallback: string) =>
  `<mc:AlternateContent>${choices}<mc:Fallback>${fallback}</mc:Fallback></mc:AlternateContent>`;
const branch = (prefix: string, text: string) =>
  `<mc:Choice Requires="${prefix}">${text}</mc:Choice>`;

test("Requires checks every namespace and selects the first supported branch #2410", () => {
  const xml = alt(
    branch("a xyz", "wrong") + branch("a m", "first") + branch("m", "later"),
    "fallback",
  );
  for (const render of [stripAlternateContentFallbacks, stripPptxAlternateContent]) {
    expect(render(xml)).toBe("first");
    expect(render(alt(branch("xyz", "wrong"), "fallback"))).toBe("fallback");
    expect(
      render(
        '<mc:AlternateContent><mc:Choice Requires="xyz">wrong</mc:Choice></mc:AlternateContent>',
      ),
    ).toBe("");
  }
});
test("namespace aliases, scoped overrides and nested alternatives #2410", () => {
  const inner = alt(branch("wps", "shape"), "image");
  const xml = alt(branch("known", inner), "fallback");
  const open =
    '<w:document xmlns:known="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">';
  expect(
    stripAlternateContentFallbacks(
      `${open + xml}<w:p xmlns:wps="urn:unknown">${xml}</w:p>${xml}</w:document>`,
    ),
  ).toBe(`${open}shape<w:p xmlns:wps="urn:unknown">image</w:p>shape</w:document>`);
  expect(stripPptxAlternateContent(`${open + xml}</w:document>`)).toBe(
    `${open}fallback</w:document>`,
  );
});
test("PPTX still prefers a fallback picture for an embedded object #2410", () => {
  expect(stripPptxAlternateContent(alt(branch("p", "<p:oleObj/>"), "<p:pic/>"))).toBe("<p:pic/>");
});
