import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { estimateTextWidth } from "../../src/adapters/docx/docx-metrics.js";
import {
  headerFooterLines,
  textChunks,
} from "../../src/adapters/docx/docx-page/header-footer-lines.js";
import { parsedDocx } from "./parsed-docx.js";

function header(text: string, stops: Array<{ posPt: number; align: string; leader?: string }>) {
  const doc = parsedDocx(["body"], {
    headers: { defaultText: text, tabs: { default: [stops] } } as never,
  });
  const page = layoutDocxDocument(doc).pages[0];
  if (!page) throw new Error("no page");
  const line = headerFooterLines(page, doc, 1)[0];
  if (!line) throw new Error("no header");
  return line;
}

describe("#3409 header decimal tabs and tab fill", () => {
  it("puts the decimal point on the stop", () => {
    const line = header("\t123.45", [{ posPt: 200, align: "decimal" }]);
    const run = line.runs.find((r) => r.text === "123.45");
    if (!run) throw new Error("no number");
    expect(run.x + estimateTextWidth("123", run.style)).toBeCloseTo(200);
  });

  it("fills the gap before a stop with its leader, outside the page text", () => {
    const line = header("A\t9", [{ posPt: 300, align: "right", leader: "dot" }]);
    const fill = line.runs.find((r) => r.text.startsWith("..."));
    expect(fill?.width).toBeGreaterThan(200);
    expect(textChunks(line).flatMap((c) => c.runs.map((r) => r.text))).toEqual(["A", "9"]);
  });

  // Ordinary left, centre and right stops keep their places and add nothing.
  it("leaves plain tab stops as they were", () => {
    const line = header("A\tB", [{ posPt: 100, align: "left" }]);
    expect(line.runs.map((r) => [r.text, r.x])).toEqual([
      ["A", 0],
      ["B", 100],
    ]);
  });
});
