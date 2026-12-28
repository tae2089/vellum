import { expect, test } from "@playwright/test";
import { anchor, openFloats, picture, spans, words } from "./float-fixture";

test("#3725 DOCX through wrap lets text into the hollow", async ({ page: p }) => {
  const point = (tag: string, x: number, y: number) => `<wp:${tag} x="${x}" y="${y}"/>`;
  const u = [
    [0, 0],
    [3000, 0],
    [3000, 18000],
    [18600, 18000],
    [18600, 0],
    [21600, 0],
    [21600, 21600],
    [0, 21600],
  ];
  const polygon = `<wp:wrapPolygon edited="0">${u.map(([x = 0, y = 0], i) => point(i ? "lineTo" : "start", x, y)).join("")}</wp:wrapPolygon>`;
  const float = anchor(picture, {
    width: 400,
    height: 120,
    wrap: `<wp:wrapThrough wrapText="bothSides">${polygon}</wp:wrapThrough>`,
  });
  await openFloats(p, `<w:p>${float}<w:r><w:t>${words(120)}</w:t></w:r></w:p>`);
  // The picture starts at the left of the column (54pt); its hollow runs from 110pt to 398pt.
  await expect
    .poll(async () => (await spans(p)).filter((s) => s.y < 130 && s.x > 100 && s.x < 200).length)
    .toBeGreaterThan(0);
});
