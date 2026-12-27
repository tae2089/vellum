import { expect, it } from "vitest";
import { parseSingleRunBody } from "../src/adapters/docx/docx-run-parser.js";
import { DEFAULT_RUN_STYLE, type DocxRun } from "../src/adapters/docx/docx-types.js";
import { wrapRuns } from "../src/adapters/docx/docx-wrap.js";
import { hasUnsupportedDocxWasmFeatures } from "../src/adapters/office-wasm-parity.js";

it("keeps a ruby base together at the line break and reserves room above it", () => {
  const xml =
    "<w:ruby><w:rt><w:r><w:t>한자</w:t></w:r></w:rt><w:rubyBase><w:r><w:t>漢字</w:t></w:r></w:rubyBase></w:ruby>";
  expect(hasUnsupportedDocxWasmFeatures(xml)).toBe(true);
  const runs: DocxRun[] = [];
  parseSingleRunBody(xml, { ...DEFAULT_RUN_STYLE, fontSize: 16 }, undefined, () => runs, []);
  expect(runs.map((r) => r.text)).toEqual(["漢字"]);
  expect(runs[0]?.style.ruby).toMatchObject({ text: "한자", fontSize: 8 });
  const plain = { text: "가", style: { ...DEFAULT_RUN_STYLE, fontSize: 16 } };
  const lines = wrapRuns([plain, ...runs], 40);
  expect(lines[1]?.runs[0]?.text).toBe("漢字");
  expect(lines[1]?.height).toBeGreaterThan(lines[0]?.height ?? 0);
});
