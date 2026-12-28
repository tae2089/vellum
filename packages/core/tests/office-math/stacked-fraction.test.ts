import { describe, expect, it } from "vitest";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { mathRunHeight, mathRunWidth } from "../../src/adapters/office-math/run-box.js";

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';
const r = (t: string) => `<m:r><m:t>${t}</m:t></m:r>`;
const f = (num: string, den: string, pr = "") =>
  `<m:f>${pr}<m:num>${num}</m:num><m:den>${den}</m:den></m:f>`;

async function runs(math: string) {
  const xml = `<w:document ${NS}><w:body><w:p><m:oMath>${math}</m:oMath></w:p></w:body></w:document>`;
  const bytes = buildStoredZip([
    { name: "word/document.xml", data: new TextEncoder().encode(xml) },
  ]);
  const [block] = (await parseDocxArchive(bytes, "a.docx")).blocks;
  return block?.kind === "paragraph" ? block.runs : [];
}
const text = async (math: string) => (await runs(math)).map((run) => run.text).join("");

describe("DOCX stacked fractions (#3406)", () => {
  it("carries numerator and denominator and keeps the linear text", async () => {
    const found = await runs(`${r("y=")}${f(r("a+1"), r("b"))}${r("+c")}`);
    expect(found.map((run) => run.text).join("")).toBe(
      "y=((a+1)/b)+c".replace("((a+1)/b)", "((a+1)/b)"),
    );
    expect(found.map((run) => run.style.math)).toEqual([
      undefined,
      [{ num: ["a+1"], den: ["b"], bar: true }],
      undefined,
    ]);
    expect(found.every((run) => run.style.italic)).toBe(true);
  });

  it("stacks fractions inside brackets, roots and other fractions", async () => {
    const nested = `<m:d><m:e>${f(f(r("a"), r("b")), r("c"))}</m:e></m:d>`;
    const [run] = await runs(nested);
    expect(run?.style.math).toEqual([
      "(",
      { num: [{ num: ["a"], den: ["b"], bar: true }], den: ["c"], bar: true },
      ")",
    ]);
    const [root] = await runs(`<m:rad><m:deg/><m:e>${f(r("x"), r("2"))}</m:e></m:rad>`);
    expect(root?.style.math).toEqual(["√(", { num: ["x"], den: ["2"], bar: true }, ")"]);
    const [binomial] = await runs(
      `<m:d><m:e>${f(r("n"), r("k"), '<m:fPr><m:type m:val="noBar"/></m:fPr>')}</m:e></m:d>`,
    );
    expect(binomial?.text).toBe("C(n,k)");
    expect(binomial?.style.math).toEqual(["(", { num: ["n"], den: ["k"], bar: false }, ")"]);
  });

  it("leaves formulas without a fraction as they were", async () => {
    const found = await runs(
      "<m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup>",
    );
    expect(found.map((run) => [run.text, run.style.math])).toEqual([["x^2", undefined]]);
    expect(await text(r("a=b"))).toBe("a=b");
  });

  it("is narrower than the one line and taller than plain text", () => {
    const style = { fontSize: 12, math: [{ num: ["aaaa"], den: ["bb"], bar: true }] };
    const measure = (value: string, at: { fontSize: number }) => value.length * at.fontSize * 0.5;
    expect(mathRunWidth(style, measure)).toBeCloseTo(4 * 9 * 0.5 + 12 * 0.24);
    expect(mathRunHeight(style)).toBeGreaterThan(12 * 1.5);
    expect(mathRunHeight({ fontSize: 12 })).toBe(0);
  });
});
