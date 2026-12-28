import { expect, test } from "vitest";
import { resolveParaFlowMetrics } from "../../src/adapters/docx/docx-layout-extras.js";
import {
  DEFAULT_RUN_STYLE,
  type DocxParagraph,
  type DocxTable,
} from "../../src/adapters/docx/docx-types.js";

function para(text: string, flags: Partial<DocxParagraph> = {}): DocxParagraph {
  return {
    kind: "paragraph",
    align: "left",
    indentLeft: 0,
    spaceBefore: 0,
    spaceAfter: 0,
    lineSpacing: { rule: "exact", line: 320 },
    runs: [{ text, style: DEFAULT_RUN_STYLE }],
    ...flags,
  };
}
const leader = para("Keep this title", { keepNext: true });

test("#2506 keepNext also fits a following keepLines paragraph or a chain", () => {
  const body = para("First\nSecond\nThird", { keepLines: true });
  expect(resolveParaFlowMetrics(leader, undefined, body, 0, 100, 300).needKeepHeight).toBe(64);
  const middle = para("Keep this subtitle", { keepNext: true });
  expect(
    resolveParaFlowMetrics(leader, undefined, middle, 0, 100, 300, [middle, body]).needKeepHeight,
  ).toBe(80);
});

test("#2506 measures the first keepNext table row without charging later rows", () => {
  const cell = { paragraphs: [para("Row")], colSpan: 1, rowSpan: 1 };
  const table: DocxTable = {
    kind: "table",
    rows: [[cell], [cell]],
    colWidths: [120],
    rowHeights: [
      { heightPt: 40, rule: "exact" },
      { heightPt: 80, rule: "exact" },
    ],
  };
  expect(resolveParaFlowMetrics(leader, undefined, table, 0, 100, 300).needKeepHeight).toBe(56);
});
