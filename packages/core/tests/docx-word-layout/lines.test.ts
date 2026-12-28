import { describe, expect, it } from "vitest";
import { fontLineRatio } from "../../src/adapters/docx/docx-para/font-line-height.js";
import { fitsByTightening } from "../../src/adapters/docx/docx-para/wrap-rules.js";
import { DEFAULT_RUN_STYLE } from "../../src/adapters/docx/docx-types.js";
import { wrapRuns } from "../../src/adapters/docx/docx-wrap.js";
import { lay, linesOf, p } from "./fixture.js";

const texts = (lines: ReturnType<typeof wrapRuns>) =>
  lines.map((line) =>
    line.runs
      .map((run) => run.text)
      .join("")
      .trim(),
  );

describe("#3722 lines are as tall as Word sets them", () => {
  it.each([
    ["맑은 고딕", 1.729],
    ["Malgun Gothic", 1.729],
    ["나눔고딕", 1.495],
    ["바탕", 1.3],
    ["Arial", 1.15],
    ["Aptos", 1.221],
  ])("%s takes %f of its size", (family, ratio) => {
    expect(fontLineRatio(family, "가")).toBeCloseTo(ratio, 2);
    expect(fontLineRatio(family.toUpperCase())).toBeCloseTo(ratio, 2);
  });

  it("uses usual heights for fonts it does not know", () => {
    expect(fontLineRatio("Some Font", "text")).toBe(1.17);
    expect(fontLineRatio("어떤 글꼴", "글")).toBe(1.5);
    expect(fontLineRatio(undefined)).toBe(1.15);
  });

  it("gives an empty paragraph the height of its own font", async () => {
    const empty =
      '<w:p><w:pPr><w:rPr><w:rFonts w:ascii="맑은 고딕"/><w:sz w:val="20"/></w:rPr></w:pPr></w:p>';
    const { pages } = await lay(empty + p("after"));
    expect(linesOf(pages[0])[0]?.height).toBeCloseTo(17.29, 1);
  });

  it("takes text without a size as 10pt, also below 6pt when stated", async () => {
    const styles =
      '<w:style w:type="paragraph" w:styleId="Tiny"><w:rPr><w:sz w:val="2"/></w:rPr></w:style>';
    const plain = "<w:p><w:r><w:t>plain</w:t></w:r></w:p>";
    const tiny = '<w:p><w:pPr><w:pStyle w:val="Tiny"/></w:pPr></w:p>';
    const [first, second] = linesOf((await lay(plain + tiny, { styles })).pages[0]);
    expect(first?.runs[0]?.style.fontSize).toBe(10);
    expect(second?.height).toBeLessThan(1.5);
  });
});

describe("#3722 lines break where Word breaks them", () => {
  const korean = "클라이언트와 서버가 암호화된 프로토콜을 사용하여 통신하는지";

  it("breaks Korean at its spaces, and anywhere with wordWrap off", () => {
    const runs = [{ text: korean, style: DEFAULT_RUN_STYLE }];
    const words = new Set(korean.split(" "));
    expect(
      texts(wrapRuns(runs, 80))
        .flatMap((line) => line.split(" "))
        .every((w) => words.has(w)),
    ).toBe(true);
    const free = texts(wrapRuns(runs, 80, 80, undefined, true, false));
    expect(free.flatMap((line) => line.split(" ")).every((w) => words.has(w))).toBe(false);
  });

  it("breaks Japanese and Chinese anywhere", () => {
    const lines = wrapRuns(
      [{ text: "通信を暗号化しています通信を暗号化しています", style: DEFAULT_RUN_STYLE }],
      90,
    );
    expect(lines.length).toBeGreaterThan(1);
    expect(lines[0]?.width).toBeGreaterThan(75);
  });

  it("reads wordWrap from the paragraph style", async () => {
    const styles =
      '<w:style w:type="paragraph" w:default="1" w:styleId="N"><w:pPr><w:wordWrap w:val="0"/></w:pPr></w:style>';
    const body = p(korean, '<w:ind w:right="7400"/>');
    const count = async (extra: object) => linesOf((await lay(body, extra)).pages[0]).length;
    expect(await count({ styles })).toBeLessThan(await count({}));
  });

  it("does not break inside a word that changes its format", () => {
    const bold = { ...DEFAULT_RUN_STYLE, bold: true };
    const lines = texts(
      wrapRuns(
        [
          { text: "Woodland or property n", style: DEFAULT_RUN_STYLE },
          { text: "ame here", style: bold },
        ],
        118,
      ),
    );
    expect(lines.join(" ")).toBe("Woodland or property name here");
  });

  // Measured in Word: `over`, `width` and `slack` in spaces of the same line.
  it.each([
    [0.75, 3, 23.06, true],
    [0.78, 3, 23.03, false],
    [1.35, 9, 2.65, true],
    [1.53, 9, 2.47, false],
    [3.75, 25, 7.46, true],
    [4, 25, 7.21, false],
  ])("justified text gives way by %f of %i spaces: %s", (over, count, slack, fits) => {
    expect(fitsByTightening(over, { count, width: count }, slack)).toBe(fits);
  });

  it("starts the later lines of a list item without a hanging indent at the margin", async () => {
    const { layoutParagraphIntoLines } = await import(
      "../../src/adapters/docx/docx-layout-extras.js"
    );
    const item = {
      kind: "paragraph" as const,
      align: "left" as const,
      headingLevel: null,
      indentLeft: 0,
      firstLineIndent: 0,
      spaceBefore: 0,
      spaceAfter: 0,
      listMarker: "1.",
      runs: [{ text: "one two three four five six seven eight nine", style: DEFAULT_RUN_STYLE }],
    };
    const { lines } = layoutParagraphIntoLines(item, 50, 0, 120);
    expect(lines[0]?.x).toBeGreaterThan(50);
    expect(lines[1]?.x).toBe(50);
  });
});
