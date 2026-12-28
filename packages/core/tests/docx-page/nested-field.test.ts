import { describe, expect, it } from "vitest";
import { parseSingleRunBody } from "../../src/adapters/docx/docx-run-parser.js";
import type { DocxRun, DocxRunStyle } from "../../src/adapters/docx/docx-types.js";

export function parse(body: string) {
  const runs: DocxRun[] = [];
  parseSingleRunBody(body, {} as DocxRunStyle, undefined, () => runs, [], []);
  return runs.map((run) => run.text).join("");
}
const fld = (type: string, data = "") => `<w:fldChar w:fldCharType="${type}">${data}</w:fldChar>`;
const instr = (text: string) => `<w:instrText>${text}</w:instrText>`;
const t = (text: string) => `<w:t>${text}</w:t>`;

describe("#2629 nested fields", () => {
  it("shows only the result of the outer field", () => {
    const inner = `${fld("begin")}${instr("PAGE")}${fld("separate")}${t("1")}${fld("end")}`;
    const body = `${fld("begin")}${instr("IF ")}${inner}${instr(' = 1 "a" "b"')}${fld("separate")}${t("result")}${fld("end")}`;
    expect(parse(body)).toBe("result");
  });
});
