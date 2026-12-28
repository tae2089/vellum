import { describe, expect, it } from "vitest";
import { extractHeaderFooterEntry } from "../../src/adapters/docx/docx-header-footer.js";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parsedDocx } from "../docx-page/parsed-docx.js";

const EMU = 12700;
const header = (wrap: string, behind = "0") =>
  `<w:p><w:r><w:drawing><wp:anchor behindDoc="${behind}" distL="0" distR="0" distT="0" distB="0"><wp:positionH relativeFrom="margin"><wp:align>left</wp:align></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>${40 * EMU}</wp:posOffset></wp:positionV><wp:extent cx="${200 * EMU}" cy="${120 * EMU}"/>${wrap}<a:blip r:embed="img"/></wp:anchor></w:drawing></w:r></w:p>`;

function firstLine(wrap: string, behind?: string) {
  const rels = new Map([["img", { id: "img", target: "media/a.png" }]]);
  const entry = extractHeaderFooterEntry(header(wrap, behind), "", rels as never);
  const doc = parsedDocx(["body text"], { headers: { defaultText: entry.text } });
  const [page] = layoutDocxDocument(doc).pages;
  const line = page?.lines[0];
  return {
    x: (line?.x ?? 0) + (line?.runs[0]?.x ?? 0),
    images: page?.images.length,
    left: page?.pageSetup?.marginLeft ?? doc.pageSetup.marginLeft,
  };
}

describe("DOCX wrapped header picture #3465", () => {
  it("moves the body beside a square wrapped picture", () => {
    const { x, images, left } = firstLine('<wp:wrapSquare wrapText="bothSides"/>');
    expect(x).toBeGreaterThanOrEqual(left + 200);
    expect(images).toBe(1);
  });

  it("leaves the body under a picture that does not wrap", () => {
    for (const [wrap, behind] of [["<wp:wrapNone/>"], ["<wp:wrapSquare/>", "1"]]) {
      const { x, left } = firstLine(wrap ?? "", behind);
      expect(x).toBe(left);
    }
  });
});
