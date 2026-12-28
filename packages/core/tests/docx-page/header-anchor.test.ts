import { describe, expect, it } from "vitest";
import { extractHeaderFooterEntry } from "../../src/adapters/docx/docx-header-footer.js";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parsedDocx } from "./parsed-docx.js";

const emu = (pt: number) => pt * 12700;
const rels = new Map([["bg", { id: "bg", target: "media/bg.png", type: "image" }]]);
const anchored = (behind: string) =>
  `<w:p><w:r><w:drawing><wp:anchor behindDoc="${behind}"><wp:positionH relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="${emu(595)}" cy="${emu(842)}"/><wp:wrapNone/><a:blip r:embed="bg"/></wp:anchor></w:drawing></w:r></w:p>`;

function page(header: string) {
  const entry = extractHeaderFooterEntry(header, "", rels);
  const headers = { defaultText: entry.text, tabs: { default: entry.tabs ?? [] } };
  return layoutDocxDocument(parsedDocx(["body"], { headers })).pages[0];
}

describe("#2511 floating pictures in a header", () => {
  it("places a full-page background without moving the body", () => {
    for (const behind of ["1", "0"]) {
      const laid = page(anchored(behind));
      expect(laid?.lines[0]?.y).toBe(page("")?.lines[0]?.y);
      expect(laid?.images.map((i) => [i.x, i.y, i.width, i.height])).toEqual([[0, 0, 595, 842]]);
      expect(laid?.images[0]).toMatchObject({ behindDoc: true, underText: true });
    }
  });

  it("keeps the text of the same paragraph where it was", () => {
    const header = anchored("1").replace("</w:p>", "<w:r><w:t>title</w:t></w:r></w:p>");
    const plain = "<w:p><w:r><w:t>title</w:t></w:r></w:p>";
    const [floated, without] = [page(header), page(plain)].map((p) => p?.headerFooter?.[0]);
    expect([floated?.y, floated?.height, floated?.runs[0]?.x]).toEqual([
      without?.y,
      without?.height,
      without?.runs[0]?.x,
    ]);
  });
});
