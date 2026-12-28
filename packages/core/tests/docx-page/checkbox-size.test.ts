import { describe, expect, it } from "vitest";
import { parseSingleRunBody } from "../../src/adapters/docx/docx-run-parser.js";
import type { DocxRun, DocxRunStyle } from "../../src/adapters/docx/docx-types.js";

function parse(size: string) {
  const runs: DocxRun[] = [];
  const data = `<w:ffData><w:checkBox>${size}<w:default w:val="1"/></w:checkBox></w:ffData>`;
  parseSingleRunBody(
    `<w:fldChar w:fldCharType="begin">${data}</w:fldChar><w:instrText>FORMCHECKBOX</w:instrText><w:fldChar w:fldCharType="end"/>`,
    { fontSize: 11 } as DocxRunStyle,
    undefined,
    () => runs,
    [],
    [],
  );
  return runs.map((run) => [run.text, run.style.fontSize]);
}

describe("#2635 check box size", () => {
  it("uses the stated size and follows the text otherwise", () => {
    expect(parse('<w:size w:val="48"/>')).toEqual([["☑", 24]]);
    expect(parse("<w:sizeAuto/>")).toEqual([["☑", 11]]);
  });
});
