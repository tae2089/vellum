import { describe, expect, it } from "vitest";
import {
  extractHeaderFooterEntry,
  resolveHeaderFooterForPage,
} from "../../src/adapters/docx/docx-header-footer.js";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parsedDocx } from "./parsed-docx.js";

const run = (text: string, props = "") => `<w:r><w:rPr>${props}</w:rPr><w:t>${text}</w:t></w:r>`;
const rels = new Map([["logo", { id: "logo", target: "media/logo.png", type: "image" }]]);
const logo =
  '<w:p><w:r><w:drawing><wp:inline><wp:extent cx="1270000" cy="508000"/><a:blip r:embed="logo"/></wp:inline></w:drawing></w:r></w:p>';
const header = `${logo}<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="8" w:color="FF0000"/></w:pBdr></w:pPr>${run("Title", '<w:b/><w:color w:val="FF0000"/><w:sz w:val="36"/>')}${run("note", '<w:i/><w:color w:val="0000FF"/>')}</w:p>`;
const cell = (text: string) => `<w:tc><w:p>${run(text)}</w:p></w:tc>`;
const table = `<w:tbl><w:tblPr><w:tblBorders><w:top w:val="single"/><w:left w:val="single"/><w:insideV w:val="single"/></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid><w:tr>${cell("left")}${cell("right")}</w:tr></w:tbl>`;

function page() {
  const entry = extractHeaderFooterEntry(header, "", rels);
  const foot = extractHeaderFooterEntry(table);
  const doc = parsedDocx(["body"], {
    headers: { defaultText: entry.text, tabs: { default: entry.tabs ?? [] } },
    footers: { defaultText: foot.text, tabs: { default: foot.tabs ?? [] } },
  });
  return layoutDocxDocument(doc).pages[0];
}

describe("#2511 header and footer contents", () => {
  it("keeps run formatting, pictures and borders", () => {
    const laid = page();
    const runs = laid?.headerFooter?.flatMap((line) => line.runs) ?? [];
    const title = runs.find((r) => r.text === "Title");
    expect([title?.style.bold, title?.style.color, title?.style.fontSize]).toEqual([
      true,
      "#ff0000",
      18,
    ]);
    const note = runs.find((r) => r.text === "note");
    expect([note?.style.italic, note?.style.color, note?.style.bold]).toEqual([
      true,
      "#0000ff",
      false,
    ]);
    expect(laid?.images.map((i) => [i.mediaPath, i.width, i.height])).toEqual([
      ["word/media/logo.png", 100, 40],
    ]);
    expect(laid?.paraBoxes?.some((box) => box.borders?.bottom?.color === "#ff0000")).toBe(true);
    // The body starts under the tall header.
    expect(laid?.lines[0]?.y).toBeGreaterThan(54 + 20);
  });

  it("lays a table out as cells with borders", () => {
    const laid = page();
    const [left, right] = ["left", "right"].map((text) =>
      laid?.headerFooter?.flatMap((l) => l.runs).find((r) => r.text === text),
    );
    expect(right?.x).toBe((left?.x ?? 0) + 200);
    expect(laid?.paraBoxes?.filter((box) => box.borders?.left)).toHaveLength(2);
  });

  it("leaves the marks out of plain text", () => {
    const entry = extractHeaderFooterEntry(header, "", rels);
    expect(resolveHeaderFooterForPage({ defaultText: entry.text }, "", 1, 1)).toBe("Titlenote");
  });
});
