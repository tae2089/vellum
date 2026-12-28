import { expect, test } from "vitest";
import { layoutParagraphIntoLines } from "../../src/adapters/docx/docx-layout-extras.js";
import type { DocxParagraph } from "../../src/adapters/docx/docx-types.js";
import { DEFAULT_RUN_STYLE } from "../../src/adapters/docx/docx-types.js";

const text = "한글English한글123한글";
const paragraph: DocxParagraph = {
  kind: "paragraph",
  align: "left",
  indentLeft: 0,
  spaceBefore: 0,
  spaceAfter: 0,
  runs: [
    { text: "한글", style: DEFAULT_RUN_STYLE },
    { text: text.slice(2), style: DEFAULT_RUN_STYLE },
  ],
};

test("#2548 default, DE and DN reserve spacing independently without inserting text", () => {
  const layout = (attrs: Partial<DocxParagraph>) =>
    layoutParagraphIntoLines({ ...paragraph, ...attrs }, 0, 0, 500).lines[0];
  const noSpace = layout({ autoSpaceDE: false, autoSpaceDN: false })?.width ?? 0;
  const de = layout({ autoSpaceDN: false })?.width ?? 0;
  const dn = layout({ autoSpaceDE: false })?.width ?? 0;
  const defaults = layout({});
  expect(de - noSpace).toBeCloseTo(5.5);
  expect(dn - noSpace).toBeCloseTo(5.5);
  expect((defaults?.width ?? 0) - noSpace).toBeCloseTo(11);
  expect(defaults?.runs.map((run) => run.text).join("")).toBe(text);
});
