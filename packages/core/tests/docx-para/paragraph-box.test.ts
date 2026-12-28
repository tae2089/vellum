import { expect, test } from "vitest";
import { createEmptyDocxPage } from "../../src/adapters/docx/docx-layout-extras.js";
import { pushParagraphBox } from "../../src/adapters/docx/docx-paragraph-borders.js";
import type { DocxParagraph } from "../../src/adapters/docx/docx-types.js";

const paragraph: DocxParagraph = {
  kind: "paragraph",
  align: "left",
  runs: [],
  indentLeft: 72,
  indentRight: 12,
  spaceBefore: 0,
  spaceAfter: 0,
  shading: "#dce8f5",
};

test.each([
  [-36, 76, 252],
  [36, 112, 216],
])("#2955 fits first-line indent %i without moving the right edge", (firstLineIndent, x, width) => {
  const page = createEmptyDocxPage(1, 400, 600);
  pushParagraphBox(page, { ...paragraph, firstLineIndent }, 40, 300, 50, 80);
  expect(page.paraBoxes?.[0]).toMatchObject({ x, width });
});
