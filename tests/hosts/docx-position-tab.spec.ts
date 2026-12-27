import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { evidence } from "./edit-fixture";

const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>LEFT</w:t><w:ptab w:relativeTo="margin" w:alignment="right" w:leader="dot"/><w:t>RIGHT</w:t></w:r></w:p>
<w:p><w:pPr><w:tabs><w:tab w:val="bar" w:pos="2000"/></w:tabs></w:pPr><w:r><w:t>BAR</w:t></w:r></w:p>
<w:sectPr><w:pgSz w:w="12000" w:h="16000"/><w:pgMar w:left="1200" w:right="1200" w:top="1200" w:bottom="1200"/></w:sectPr>
</w:body></w:document>`;
test("DOCX margin leader and vertical bar tab #2413", async ({ page: p }) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "tabs.docx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(
      buildStoredZip([{ name: "word/document.xml", data: new TextEncoder().encode(xml) }]),
    ),
  });
  const layer = p.locator(".page-slot .text-layer").first();
  await expect(layer).toContainText("RIGHT");
  await expect(layer).toContainText("....");
  const right = await layer.getByText("RIGHT", { exact: true }).boundingBox();
  const box = await layer.boundingBox();
  if (!right || !box) throw new Error("No text span");
  expect((right.x - box.x) / box.width).toBeGreaterThan(0.78);
  const canvas = p.locator(".page-slot canvas").first();
  await expect
    .poll(() =>
      canvas.evaluate((c: HTMLCanvasElement) => {
        const ctx = c.getContext("2d");
        if (!ctx) return 0;
        const x = Math.round((c.width * 160) / 600);
        const pixels = ctx.getImageData(x - 2, 0, 5, c.height).data;
        let dark = 0;
        for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 3] > 0 && pixels[i] < 225) dark++;
        return dark;
      }),
    )
    .toBeGreaterThan(7);
  await evidence(p, 2413);
});
