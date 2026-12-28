import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseFootnotesXml } from "../../src/adapters/docx/docx-notes.js";
import { parsedDocx } from "../docx-page/parsed-docx.js";

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const table = `<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc>${p("left")}</w:tc><w:tc>${p("right")}</w:tc></w:tr></w:tbl>`;
const notes = (body: string) =>
  parseFootnotesXml(
    `<w:footnotes><w:footnote w:id="1">${body}</w:footnote></w:footnotes>`,
    "w:footnote",
  );

describe("#3418 table inside a footnote", () => {
  it("stands its cells side by side with their borders", () => {
    const [page] = layoutDocxDocument(parsedDocx(["body"], { footnotes: notes(table) })).pages;
    const row = page?.lines.find((l) => l.runs.some((r) => r.text === "left"));
    const at = (text: string) => row?.runs.find((r) => r.text === text)?.x ?? 0;
    expect(at("right") - at("left")).toBeCloseTo(100);
    expect(page?.paraBoxes?.map((box) => box.width)).toEqual([100, 150]);
    expect(page?.fullText).toContain("left right");
  });

  // The note text stays as before, and a note without a table is not changed.
  it("keeps the note text and plain notes", () => {
    expect(notes(p("intro") + table)[0]?.text).toBe("intro\nleft | right");
    expect(notes(p("plain"))[0]).toEqual({ id: "1", text: "plain" });
  });
});
