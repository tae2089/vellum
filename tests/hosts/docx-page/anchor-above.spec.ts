import { expect, test } from "@playwright/test";
import { captureTable, paragraph } from "../docx-table-fixture";
import { anchor, emu, openFloats, picture, spans } from "./float-fixture";

test("#2931 DOCX wrapped picture does not cover earlier paragraphs", async ({ page: p }, info) => {
  const image = anchor(picture, {
    vertical: `<wp:positionV relativeFrom="page"><wp:posOffset>${emu(72)}</wp:posOffset></wp:positionV>`,
    wrap: '<wp:wrapSquare wrapText="bothSides"/>',
  });
  const before = Array.from({ length: 6 }, (_, i) => paragraph(`earlier${i}`)).join("");
  await openFloats(p, `${before}<w:p>${image}<w:r><w:t>anchoring</w:t></w:r></w:p>`);
  const found = await spans(p);
  const covered = found.filter((s) => s.text.startsWith("earlier"));
  expect(covered).toHaveLength(6);
  // The picture stands where asked and the earlier lines run beside it (#3466).
  for (const line of covered.filter((span) => span.y + span.height > 74 && span.y < 132))
    expect(line.x).toBeGreaterThanOrEqual(100);
  await captureTable(p, info, 2931);
});
