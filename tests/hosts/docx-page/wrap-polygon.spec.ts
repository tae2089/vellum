import { expect, test } from "@playwright/test";
import { anchor, openFloats, picture, spans, words } from "./float-fixture";

test("#3413 DOCX tight wrap follows the polygon", async ({ page: p }) => {
  const point = (tag: string, x: number, y: number) => `<wp:${tag} x="${x}" y="${y}"/>`;
  const polygon = `<wp:wrapPolygon edited="0">${point("start", 0, 0)}${point("lineTo", 0, 21600)}${point("lineTo", 21600, 21600)}${point("lineTo", 0, 0)}</wp:wrapPolygon>`;
  const float = anchor(picture, {
    width: 200,
    height: 120,
    wrap: `<wp:wrapTight wrapText="right">${polygon}</wp:wrapTight>`,
  });
  await openFloats(p, `<w:p>${float}<w:r><w:t>${words(300)}</w:t></w:r></w:p>`);
  // Lines start further right the lower they are, as the triangle widens.
  const starts = async () => {
    const lines = new Map<number, number>();
    for (const s of await spans(p)) {
      const y = Math.round(s.y);
      if (y < 160) lines.set(y, Math.min(lines.get(y) ?? Number.POSITIVE_INFINITY, s.x));
    }
    return [...lines.values()];
  };
  await expect.poll(async () => (await starts()).length).toBeGreaterThan(4);
  const [first = 0, , , fourth = 0] = await starts();
  expect(fourth).toBeGreaterThan(first + 20);
});
