import { describe, expect, it } from "vitest";
import { parseSingleRunBody } from "../../src/adapters/docx/docx-run-parser.js";
import type { DocxRun, DocxRunStyle } from "../../src/adapters/docx/docx-types.js";

function parse(body: string) {
  const runs: DocxRun[] = [];
  parseSingleRunBody(body, {} as DocxRunStyle, undefined, () => runs, [], []);
  return runs.map((run) => run.text).join("");
}
const fld = (type: string, data = "") => `<w:fldChar w:fldCharType="${type}">${data}</w:fldChar>`;
const text = (value: string) =>
  `<w:ffData><w:textInput><w:default w:val="${value}"/></w:textInput></w:ffData>`;
const field = (data: string, result: string) =>
  `${fld("begin", data)}<w:instrText>FORMTEXT</w:instrText>${fld("separate")}${result}${fld("end")}`;

describe("#2634 legacy form field values", () => {
  it("shows the saved result alone", () => {
    expect(parse(field(text("default"), "<w:t>typed</w:t>"))).toBe("typed");
    expect(parse(field(text("default"), "<w:t>default</w:t>"))).toBe("default");
  });

  it("uses the field settings only without a result", () => {
    expect(parse(field(text("default"), ""))).toBe("default");
    const box = "<w:ffData><w:checkBox><w:checked/></w:checkBox></w:ffData>";
    expect(parse(`${fld("begin", box)}<w:instrText>FORMCHECKBOX</w:instrText>${fld("end")}`)).toBe(
      "☑",
    );
  });
});
