import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseFootnotesXml } from "../../src/adapters/docx/docx-notes.js";
import { parsedDocx } from "../docx-page/parsed-docx.js";

const fld = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const page = `${fld("begin")}<w:r><w:instrText> PAGE </w:instrText></w:r>${fld("end")}`;

function laid(count: number) {
  const xml = Array.from(
    { length: count },
    (_, i) =>
      `<w:endnote w:id="${i + 1}"><w:p><w:r><w:t xml:space="preserve">on page </w:t></w:r>${page}</w:p></w:endnote>`,
  ).join("");
  const doc = parsedDocx(["body"], {
    endnotes: parseFootnotesXml(`<w:endnotes>${xml}</w:endnotes>`, "w:endnote"),
  });
  return layoutDocxDocument(doc).pages;
}

const numbers = (page: ReturnType<typeof laid>[number]) =>
  new Set(
    page.lines.flatMap((l) => /on page (\d+)/.exec(l.runs.map((r) => r.text).join(""))?.[1] ?? []),
  );

describe("#3545 page number inside an endnote", () => {
  it("is that of the page the endnote lands on", () => {
    const pages = laid(120);
    expect(pages.length).toBeGreaterThan(1);
    for (const [i, p] of pages.entries()) expect([...numbers(p)]).toEqual([String(i + 1)]);
    // Search reads the same numbers.
    expect(pages[1]?.fullText).toContain("on page 2");
  });

  it("keeps the last body page for endnotes that fit on it", () => {
    const [only, ...rest] = laid(2);
    expect(rest).toHaveLength(0);
    expect(only && [...numbers(only)]).toEqual(["1"]);
  });
});
