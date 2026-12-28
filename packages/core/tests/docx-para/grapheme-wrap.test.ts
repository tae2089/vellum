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

test("#2887 keeps punctuation with adjacent characters even across styled runs", () => {
  const styles = [DEFAULT_RUN_STYLE, { ...DEFAULT_RUN_STYLE, bold: true }];
  const text = "(괄호)「낫표。」가".repeat(10);
  const runs = [...text].map((char, index) => ({
    text: char,
    style: styles[index % 2] ?? DEFAULT_RUN_STYLE,
  }));
  for (const width of [40, 49, 62]) {
    const lines = wrapRuns(runs, width).map((line) => line.runs.map((run) => run.text).join(""));
    expect(lines.join("")).toBe(text);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.slice(1).every((line) => !/^[)。」]/.test(line))).toBe(true);
    expect(lines.slice(0, -1).every((line) => !/[(「]$/.test(line))).toBe(true);
  }
  const disabled = wrapRuns(runs, 43, 43, undefined, false, false);
  expect(
    disabled.some(({ runs: parts }, index) => index > 0 && /^[)。」]/.test(parts[0]?.text ?? "")),
  ).toBe(true);
});

test("#2697 wordWrap=false fits the start of an English word on the current line", () => {
  const text = "한글한글 internationalization";
  const runs = [{ text, style: DEFAULT_RUN_STYLE }];
  const normal = wrapRuns(runs, 70);
  const anywhere = wrapRuns(runs, 70, 70, undefined, true, false);
  expect(normal[0]?.runs[0]?.text.trimEnd()).toBe("한글한글");
  expect(anywhere[0]?.runs[0]?.text).toMatch(/^한글한글 [a-z]+$/);
  expect(anywhere.flatMap((line) => line.runs.map((run) => run.text)).join("")).toBe(text);
});

test("#2887 applies punctuation rules to tabbed paragraphs", () => {
  const text = "(괄호)「낫표。」가".repeat(10);
  const lines =
    layoutTabbedParagraphLines(
      [{ text: `X\t${text}`, style: DEFAULT_RUN_STYLE }],
      [{ posPt: 20, align: "left" }],
      0,
      0,
      43,
      43,
    ) ?? [];
  const values = lines.map((line) => line.runs.map((run) => run.text).join(""));
  expect(values.join("")).toBe(`X${text}`);
  expect(values.slice(1).every((line) => !/^[)。」]/.test(line))).toBe(true);
  expect(values.slice(0, -1).every((line) => !/[(「]$/.test(line))).toBe(true);
});
