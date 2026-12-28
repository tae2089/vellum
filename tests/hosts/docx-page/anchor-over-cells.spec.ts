import { expect, test } from "@playwright/test";
import { captureTable, table } from "../docx-table-fixture";
import { anchor, emu, openFloats, picture, spans } from "./float-fixture";

test("#2931 DOCX wrapped picture does not cover table cells", async ({ page: p }, info) => {
  const para = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const image = anchor(picture, {
    vertical: `<wp:positionV relativeFrom="page"><wp:posOffset>${emu(54)}</wp:posOffset></wp:positionV>`,
    wrap: '<wp:wrapSquare wrapText="bothSides"/>',
  });
  const cells = Array.from({ length: 5 }, (_, i) => para(`cell${i}`)).join("");
  await openFloats(
    p,
    `${table(`<w:tr><w:tc>${cells}</w:tc></w:tr>`, "", [6000])}<w:p>${image}<w:r><w:t>anchoring</w:t></w:r></w:p>`,
  );
  const last = (await spans(p)).find((s) => s.text === "cell4");
  const top = await p
    .locator('.page-slot[data-page="0"] canvas')
    .first()
    .evaluate((c: HTMLCanvasElement) => {
      const data = c.getContext("2d")?.getImageData((c.width * 100) / 595, 0, 1, c.height).data;
      for (let y = 0; data && y < c.height; y++)
        if ((data[y * 4] ?? 0) > 180 && (data[y * 4 + 1] ?? 255) < 80) return (y / c.height) * 842;
      return -1;
    });
  expect(top).toBeGreaterThan((last?.y ?? 0) + 8);
  await captureTable(p, info, 2931);
});
