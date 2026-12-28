import { expect, test } from "vitest";
import { layoutParagraphIntoLines } from "../../src/adapters/docx/docx-layout-extras.js";
import { estimateTextWidth } from "../../src/adapters/docx/docx-metrics.js";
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
  expect(de - noSpace).toBeCloseTo(DEFAULT_RUN_STYLE.fontSize / 2);
  expect(dn - noSpace).toBeCloseTo(DEFAULT_RUN_STYLE.fontSize / 2);
  expect((defaults?.width ?? 0) - noSpace).toBeCloseTo(DEFAULT_RUN_STYLE.fontSize);
  expect(defaults?.runs.map((run) => run.text).join("")).toBe(text);
});

test.each([false, true])(
  "#3372 trims only automatic advance at a physical line edge (tabs: %s)",
  (tabbed) => {
    const style = { ...DEFAULT_RUN_STYLE, fontSize: 20, charSpacingPt: 1 };
    const label = "AAAAAAAA";
    const text = `${label}한글${tabbed ? "\t끝" : ""}`;
    const width = estimateTextWidth(label, style) + 8;
    const layout = (autoSpaceDE: boolean) =>
      layoutParagraphIntoLines({ ...paragraph, autoSpaceDE, runs: [{ text, style }] }, 0, 0, width);
    const on = layout(true).lines[0];
    const off = layout(false).lines[0];
    expect(on?.runs.map(({ text }) => text).join("")).toBe(label);
    expect(off?.runs.map(({ text }) => text).join("")).toBe(label);
    expect(on?.width).toBeCloseTo(off?.width ?? 0);
    expect(on?.runs.at(-1)?.style.charSpacingPt).toBe(1);
  },
);
