import { expect, test } from "@playwright/test";
import { anchor, emu, openFloats, picture, spans, words } from "./float-fixture";

test("#3466 DOCX picture above its paragraph stands where asked", async ({ page: p }) => {
  const float = anchor(picture, {
    width: 200,
    height: 80,
    vertical: `<wp:positionV relativeFrom="page"><wp:posOffset>${emu(72)}</wp:posOffset></wp:positionV>`,
    wrap: '<wp:wrapSquare wrapText="bothSides"/>',
  });
  const earlier = `<w:p><w:r><w:t>${words(60)}</w:t></w:r></w:p>`.repeat(3);
  await openFloats(p, `${earlier}<w:p>${float}<w:r><w:t>anchoring</w:t></w:r></w:p>`);
  await expect
    .poll(async () => (await spans(p)).some((s) => s.text.includes("anchoring")))
    .toBe(true);
  // No line runs under the picture, which covers the left of the page from 72pt to 152pt.
  const under = (await spans(p)).filter((s) => s.y > 74 && s.y + s.height < 150 && s.x < 250);
  expect(under).toEqual([]);
});
