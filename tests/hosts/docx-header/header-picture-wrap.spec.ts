import { expect, test } from "@playwright/test";
import { anchor, openFloats, picture, spans, words } from "../docx-page/float-fixture";
import { captureTable } from "../docx-table-fixture";

test("#3465 DOCX body wraps around a floating header picture", async ({ page: p }, info) => {
  const float = anchor(picture, {
    width: 200,
    height: 120,
    vertical:
      '<wp:positionV relativeFrom="page"><wp:posOffset>508000</wp:posOffset></wp:positionV>',
    wrap: '<wp:wrapSquare wrapText="bothSides"/>',
  });
  const rels = (target: string) =>
    `<Relationships><Relationship Id="img" Type="image" Target="${target}"/></Relationships>`;
  await openFloats(
    p,
    `<w:p><w:r><w:t>${words(80)}</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rh"/></w:sectPr>`,
    {
      "word/_rels/document.xml.rels":
        '<Relationships><Relationship Id="rh" Type="header" Target="header1.xml"/></Relationships>',
      "word/header1.xml": `<w:hdr><w:p>${float}</w:p></w:hdr>`,
      "word/_rels/header1.xml.rels": rels("media/dot.png"),
    },
  );
  await captureTable(p, info, 3465);
  const [first] = await spans(p);
  expect(first?.x ?? 0).toBeGreaterThan(250);
});
