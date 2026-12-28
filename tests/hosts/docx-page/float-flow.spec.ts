import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { anchor, openFloats, picture, spans, words } from "./float-fixture";

const center = '<wp:positionH relativeFrom="column"><wp:align>center</wp:align></wp:positionH>';

test("#2934 DOCX text returns to full width below a floating picture", async ({
  page: p,
}, info) => {
  const image = anchor(picture, {
    horizontal: center,
    wrap: '<wp:wrapSquare wrapText="bothSides"/>',
  });
  await openFloats(p, `<w:p>${image}<w:r><w:t>${words(300)}</w:t></w:r></w:p>`);
  const lines = await spans(p);
  const below = lines.filter((s) => s.y > 54 + 70).slice(0, -1);
  expect(below.length).toBeGreaterThan(3);
  for (const line of below) expect(line.width).toBeGreaterThan(400);
  await captureTable(p, info, 2934);
});
