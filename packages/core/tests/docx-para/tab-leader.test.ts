import { expect, test } from "vitest";
import { layoutTabbedParagraphLines } from "../../src/adapters/docx/docx-tab-wrap.js";
import { DEFAULT_RUN_STYLE, type DocxTabStop } from "../../src/adapters/docx/docx-types.js";

function positioned(leader: DocxTabStop["leader"]) {
  return (
    layoutTabbedParagraphLines(
      [{ text: "Left\tRight", style: DEFAULT_RUN_STYLE }],
      [{ posPt: 100, align: "right", leader }],
      0,
      0,
      180,
      180,
    )?.[0]?.runs ?? []
  );
}

test("#2806 heavy and middle-dot leaders occupy the tab gap", () => {
  const heavy = positioned("heavy");
  expect(heavy[1]).toMatchObject({ heavyTabLeader: true, text: "" });
  expect(heavy[1]?.width).toBeGreaterThan(20);
  const middle = positioned("middleDot");
  expect(middle[1]?.text).toMatch(/^·{3,}$/);
  expect(middle[2]?.x).toBeCloseTo(heavy[2]?.x ?? 0);
});

test("#2613 default tab stops use a grid relative to the text area", () => {
  const runs = [{ text: "A\tFirst\tSecond", style: DEFAULT_RUN_STYLE }];
  const first = layoutTabbedParagraphLines(
    runs,
    [],
    10,
    0,
    200,
    200,
    undefined,
    undefined,
    true,
    true,
    72,
  )?.[0];
  expect(first?.runs.map(({ text }) => text).join("")).toBe("A\tFirst\tSecond");
  expect(first?.runs.filter(({ text }) => text !== "\t").map(({ text, x }) => [text, x])).toEqual([
    ["A", 0],
    ["First", 62],
    ["Second", 134],
  ]);
  const standard = layoutTabbedParagraphLines(runs, [], 0, 0, 200, 200)?.[0];
  expect(standard?.runs.filter(({ text }) => text !== "\t").map(({ x }) => x)).toEqual([0, 36, 72]);
});

test.each(["3", "128"])("#2507 right tab at the exact margin keeps %s on the line", (number) => {
  const width = 11906 / 20 - 144;
  const tab = 9026 / 20;
  const lines = layoutTabbedParagraphLines(
    [{ text: `Title\t${number}`, style: DEFAULT_RUN_STYLE }],
    [{ posPt: tab, align: "right", leader: "dot" }],
    0,
    0,
    width,
    width,
  );
  expect(lines).toHaveLength(1);
  const marker = lines?.[0]?.runs.at(-1);
  expect(marker?.text).toBe(number);
  expect((marker?.x ?? 0) + (marker?.width ?? 0)).toBeCloseTo(width);
});
