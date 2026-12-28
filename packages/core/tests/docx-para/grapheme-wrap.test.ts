import { expect, test } from "vitest";
import { layoutTabbedParagraphLines } from "../../src/adapters/docx/docx-tab-wrap.js";
import { DEFAULT_RUN_STYLE } from "../../src/adapters/docx/docx-types.js";
import { wrapRuns } from "../../src/adapters/docx/docx-wrap.js";
import { graphemes } from "../../src/graphemes.js";

const inputs = ["👨‍👩‍👧‍👦👩🏽‍💻🇰🇷❤️1️⃣", "한글".normalize("NFD"), "e\u0301a\u0308n\u0303o\u0302"];

function expectWholeGraphemes(lines: Iterable<string>, source: string) {
  expect([...lines].flatMap((line) => [...graphemes(line)])).toEqual([...graphemes(source)]);
}

test.each(inputs)("#2888 wraps %s only at grapheme boundaries", (example) => {
  const text = example.repeat(12);
  const lines = wrapRuns([{ text, style: DEFAULT_RUN_STYLE }], 47);
  expect(lines.length).toBeGreaterThan(1);
  expectWholeGraphemes(
    lines.map((line) => line.runs.map((run) => run.text).join("")),
    text,
  );
});

test.each(inputs)("#2888 tab wrapping keeps %s intact", (example) => {
  const text = example.repeat(12);
  const lines =
    layoutTabbedParagraphLines(
      [{ text: `X\t${text}`, style: DEFAULT_RUN_STYLE }],
      [{ posPt: 20, align: "left" }],
      0,
      0,
      47,
      47,
    ) ?? [];
  expect(lines.length).toBeGreaterThan(1);
  expectWholeGraphemes(
    lines.map((line) => line.runs.map((run) => run.text).join("")),
    `X${text}`,
  );
});
