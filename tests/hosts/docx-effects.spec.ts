import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { evidence } from "./edit-fixture";

function file(effect: string) {
  const props =
    effect === "words" || effect === "single"
      ? `<w:u w:val="${effect}"/>`
      : effect
        ? `<w:${effect}/>`
        : "";
  const content = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:sz w:val="56"/>${props}</w:rPr><w:t xml:space="preserve">TEST    WORDS</w:t></w:r></w:p></w:body></w:document>`;
  return {
    name: `${effect || "plain"}.docx`,
    mimeType: "application/octet-stream",
    buffer: Buffer.from(
      buildStoredZip([{ name: "word/document.xml", data: new TextEncoder().encode(content) }]),
    ),
  };
}
test("DOCX emboss, imprint, shadow and words-only underline #2415", async ({ page: p }) => {
  const render = async (effect: string) => {
    await p.goto("/");
    await p.locator("#file-picker").setInputFiles(file(effect));
    const canvas = p.locator(".page-slot canvas").first();
    await expect(canvas).toBeVisible();
    await expect(p.locator(".text-layer").first()).toContainText("TEST");
    const ink = () =>
      canvas.evaluate((c: HTMLCanvasElement) => {
        const ctx = c.getContext("2d");
        if (!ctx) return 0;
        const pixels = ctx.getImageData(0, 0, c.width, Math.floor(c.height / 3)).data;
        let total = 0;
        for (let i = 0; i < pixels.length; i += 4) total += (255 - pixels[i]) * pixels[i + 3];
        return total;
      });
    await expect.poll(ink).toBeGreaterThan(0);
    return {
      ink: await ink(),
      image: await canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL()),
    };
  };
  const out = new Set<string>();
  for (const effect of ["", "emboss", "imprint", "shadow"]) out.add((await render(effect)).image);
  expect(out.size).toBe(4);
  const full = await render("single");
  const words = await render("words");
  expect(words.ink).toBeLessThan(full.ink);
  await evidence(p, 2415);
});
