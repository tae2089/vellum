import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseFootnotesXml } from "../../src/adapters/docx/docx-notes.js";
import { parsedDocx } from "./parsed-docx.js";

const fld = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const field = (name: string, saved?: string) =>
  `${fld("begin")}<w:r><w:instrText> ${name} </w:instrText></w:r>${saved === undefined ? "" : `${fld("separate")}${run(saved)}`}${fld("end")}`;
const notes = (body: string) =>
  parseFootnotesXml(
    `<w:footnotes><w:footnote w:id="1"><w:p>${body}</w:p></w:footnote></w:footnotes>`,
    "w:footnote",
  );

/** Text of the note line on each page of a two-page document with the reference on page 2. */
function noteText(body: string) {
  const footnotes = notes(body);
  const doc = parsedDocx(["first", "second"], { footnotes });
  const second = doc.blocks[1];
  if (second?.kind === "paragraph" && second.runs[0]) {
    second.pageBreakBefore = true;
    second.runs.push({ text: "[1]", style: second.runs[0].style, footnoteRefId: "1" });
  }
  const pages = layoutDocxDocument(doc).pages;
  return pages[1]?.lines
    .at(-1)
    ?.runs.map((r) => r.text)
    .join("");
}

describe("#3416 page fields inside footnotes", () => {
  it("shows the number of the page that carries the note", () => {
    expect(
      noteText(`${run("page ")}${field("PAGE", "9")}${run(" of ")}${field("NUMPAGES", "9")}`),
    ).toBe("[1] page 2 of 2");
    expect(noteText(`${run("page ")}${field("PAGE")}`)).toBe("[1] page 2");
    expect(noteText(`<w:fldSimple w:instr="PAGE">${run("9")}</w:fldSimple>`)).toBe("[1] 2");
  });

  // Common notes that pass through the same reader.
  it("keeps plain notes, other fields and the parsed text as they were", () => {
    expect(noteText(run("plain note"))).toBe("[1] plain note");
    expect(noteText(`${run("by ")}${field("AUTHOR", "Kim")}`)).toBe("[1] by Kim");
    expect(notes(`${run("page ")}${field("PAGE", "9")}`)[0]?.text).toBe("page 9");
  });
});
