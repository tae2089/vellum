import { describe, expect, it } from "vitest";
import { parseFootnotesXml } from "../../src/adapters/docx/docx-notes.js";

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const gone = '<w:pPr><w:rPr><w:del w:id="1" w:author="a"/></w:rPr></w:pPr>';
const read = (body: string) =>
  parseFootnotesXml(`<w:footnotes>${body}</w:footnotes>`, "w:footnote").map((note) => note.text);
const note = (id: number, inner: string) => `<w:footnote w:id="${id}">${inner}</w:footnote>`;

describe("#3364 deleted paragraph mark inside a footnote", () => {
  it("joins the two paragraphs of that note only", () => {
    const xml = note(1, `<w:p>${gone}${run("one ")}</w:p><w:p>${run("two")}</w:p>`);
    expect(read(xml + note(2, `<w:p>${run("other")}</w:p>`))).toEqual(["one two", "other"]);
  });

  // Notes without tracked deletions read as before.
  it("keeps paragraphs, insertions and a note whose text was all deleted out", () => {
    expect(read(note(1, `<w:p>${run("a")}</w:p><w:p>${run("b")}</w:p>`))).toEqual(["a\nb"]);
    expect(read(note(1, `<w:p><w:ins w:id="2" w:author="a">${run("new")}</w:ins></w:p>`))).toEqual([
      "new",
    ]);
    const deleted = `<w:p><w:del w:id="3" w:author="a"><w:r><w:delText>old</w:delText></w:r></w:del></w:p>`;
    expect(read(note(1, deleted))).toEqual([]);
  });
});
