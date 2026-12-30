import { expect, test } from "@playwright/test";
import { serializePdfObjects } from "../../packages/core/src/adapters/docx/docx-pdf-text.js";
import type { VellumEngine } from "../../packages/core/src/engine.js";

function combiningMarkSearchPdf() {
  const enc = new TextEncoder();
  const stream = (body: string) =>
    `<< /Length ${enc.encode(body).length} >>\nstream\n${body}\nendstream`;
  const content = [
    "BT 1 0 0 1 45 252 Tm /F 21 Tf (cafe) Tj /C 21 Tf <01> Tj ET",
    "BT 1 0 0 1 45 214 Tm /F 21 Tf (cafe.) Tj ET",
    "BT 1 0 0 1 45 165 Tm /F 21 Tf (foo) Tj 0 -24 Td (bar) Tj /C 21 Tf <01> Tj ET",
    "BT 1 0 0 1 45 92 Tm /F 21 Tf (foo) Tj 0 -24 Td (bar!) Tj ET",
  ].join("\n");
  // A zero-advance Type 3 glyph paints the acute over the preceding Latin letter.
  const cmap = [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /VellumCombiningAcute def",
    "/CMapType 2 def",
    "1 begincodespacerange",
    "<00> <FF>",
    "endcodespacerange",
    "1 beginbfchar",
    "<01> <0301>",
    "endbfchar",
    "endcmap",
    "CMapName currentdict /CMap defineresource pop",
    "end",
    "end",
  ].join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 340 285] /Resources << /Font << /F 5 0 R /C 6 0 R >> >> /Contents 4 0 R >>",
    stream(content),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type3 /FontBBox [-525 560 0 880] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /acute 7 0 R >> /Encoding << /Type /Encoding /Differences [1 /acute] >> /FirstChar 1 /LastChar 1 /Widths [0] /Resources << >> /ToUnicode 8 0 R >>",
    stream("0 0 -525 560 0 880 d1 -355 579 m -222 776 l -125 776 l -296 579 l h f"),
    stream(cmap),
    "<< /Title (Combining mark boundaries) >>",
  ];
  return Buffer.from(
    serializePdfObjects(
      objects.map((body) => enc.encode(body)),
      9,
      enc,
    ),
  );
}

test("excludes partial matches before a combining mark in whole-word PDF search #4249", async ({
  page,
}) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await viewer.locator("#file-picker").setInputFiles({
    name: "PDF combining-mark boundaries.pdf",
    mimeType: "application/pdf",
    buffer: combiningMarkSearchPdf(),
  });
  await expect(viewer.locator(".viewport canvas").first()).toBeVisible();
  const text = await viewer.evaluate(async (target) => {
    const engine = (target as HTMLElement & { getEngine(): VellumEngine }).getEngine();
    return (await engine.getPageText(0)).fullText;
  });
  expect(text.replaceAll("\r\n", "\n")).toBe("cafe\u0301\ncafe.\nfoo\nbar\u0301\nfoo\nbar!");

  await viewer.getByRole("button", { name: "Search" }).click();
  await viewer.locator('button[data-action="toggle-whole-word"]').click();
  const input = viewer.locator(".search-input");
  const count = viewer.locator(".search-count");
  for (const query of ["cafe", "cafe\u0301", "foo bar", "foo bar\u0301"]) {
    await input.fill(query);
    await input.press("Enter");
    await expect(count).toHaveText("1 / 1");
  }
});
