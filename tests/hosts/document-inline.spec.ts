import { expect, test } from "@playwright/test";
import { drawingDocument, inlineDrawing, picture } from "./document-drawing";

test("inline DOCX pictures and shapes stay between neighboring words #2429", async ({
  page: p,
}, info) => {
  await p.goto("/");
  const image = inlineDrawing(picture());
  const shape = inlineDrawing(
    '<wps:wsp><wps:spPr><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FF00FF"/></a:solidFill></wps:spPr></wps:wsp>',
  );
  const xml = `<w:p><w:r><w:t>First</w:t>${image}<w:t>Second</w:t></w:r><w:r>${shape}</w:r><w:r><w:t>Third</w:t></w:r><w:r>${image}</w:r><w:r><w:t>End</w:t></w:r></w:p>`;
  await p.locator("#file-picker").setInputFiles(await drawingDocument(p, xml));
  const spans = p.locator(".text-layer span");
  await expect(spans).toHaveCount(4);
  const boxes = await spans.evaluateAll((els) =>
    els.map((el) => el.getBoundingClientRect().toJSON()),
  );
  for (const box of boxes) expect(box.y).toBeCloseTo(boxes[0].y);
  for (let i = 1; i < boxes.length; i++)
    expect(boxes[i].x - boxes[i - 1].right).toBeGreaterThan(49);
  const canvas = p.locator(".page-slot canvas").first();
  await expect
    .poll(() =>
      canvas.evaluate((el, boxes) => {
        if (!(el instanceof HTMLCanvasElement)) return [];
        const ctx = el.getContext("2d");
        if (!ctx) return [];
        const rect = el.getBoundingClientRect();
        return boxes
          .slice(1)
          .map((b) =>
            Array.from(
              ctx.getImageData(
                ((b.x - rect.x - 12) * el.width) / rect.width,
                ((b.y - rect.y) * el.height) / rect.height,
                1,
                1,
              ).data,
            ).slice(0, 3),
          );
      }, boxes),
    )
    .toEqual([
      [255, 255, 0],
      [255, 0, 255],
      [255, 255, 0],
    ]);
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc-chromium")
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2429.png` });
});
