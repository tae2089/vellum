import { expect, test } from "@playwright/test";
import { serializePdfObjects } from "../../packages/core/src/adapters/docx/docx-pdf-text.js";
import type { VellumEngine } from "../../packages/core/src/engine.js";

function supplementarySearchPdf() {
  const enc = new TextEncoder();
  const stream = (body: string) =>
    `<< /Length ${enc.encode(body).length} >>\nstream\n${body}\nendstream`;
  const content = [
    "BT 1 0 0 1 45 246 Tm /C 21 Tf <01> Tj /F 21 Tf (foo) Tj 0 -24 Td (bar) Tj ET",
    "BT 1 0 0 1 45 186 Tm /F 21 Tf (foo) Tj 0 -24 Td (bar) Tj /C 21 Tf <01> Tj ET",
    "BT 1 0 0 1 45 126 Tm /F 21 Tf (\\(foo) Tj 0 -24 Td (bar\\)) Tj ET",
    "BT 1 0 0 1 45 66 Tm /C 21 Tf <01> Tj /F 21 Tf ( foo) Tj 0 -24 Td (bar ) Tj /C 21 Tf <01> Tj ET",
  ].join("\n");
  // The synthetic Type 3 glyph maps to U+20000 via the UTF-16BE surrogate pair.
  const cmap = [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /VellumSupplementary def",
    "/CMapType 2 def",
    "1 begincodespacerange",
    "<00> <FF>",
    "endcodespacerange",
    "1 beginbfchar",
    "<01> <D840DC00>",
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
    "<< /Type /Font /Subtype /Type3 /FontBBox [0 -80 760 850] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /han 7 0 R >> /Encoding << /Type /Encoding /Differences [1 /han] >> /FirstChar 1 /LastChar 1 /Widths [760] /Resources << >> /ToUnicode 8 0 R >>",
    stream(
      "760 0 0 -80 760 850 d1 89 738 582 70 re f 331 753 m 408 753 l 357 453 l 643 453 l 586 131 l 535 64 l 396 75 l 383 148 l 502 131 l 530 177 l 565 378 l 266 378 l h f",
    ),
    stream(cmap),
    "<< /Title (Supplementary letter boundaries) >>",
  ];
  return Buffer.from(
    serializePdfObjects(
      objects.map((body) => enc.encode(body)),
      9,
      enc,
    ),
  );
}

test("does not treat a supplementary CJK neighbor as a whole-word boundary #4248", async ({
  page,
}) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await viewer.locator("#file-picker").setInputFiles({
    name: "PDF whole-word boundaries.pdf",
    mimeType: "application/pdf",
    buffer: supplementarySearchPdf(),
  });
  await expect(viewer.locator(".viewport canvas").first()).toBeVisible();
  const text = await viewer.evaluate(async (target) => {
    const engine = (target as HTMLElement & { getEngine(): VellumEngine }).getEngine();
    return (await engine.getPageText(0)).fullText;
  });
  expect(text.replaceAll("\r\n", "\n")).toBe("𠀀foo\nbar\nfoo\nbar𠀀\n(foo\nbar)\n𠀀 foo\nbar 𠀀");

  await viewer.getByRole("button", { name: "Search" }).click();
  const wholeWord = viewer.locator('button[data-action="toggle-whole-word"]');
  const input = viewer.locator(".search-input");
  const count = viewer.locator(".search-count");
  await wholeWord.click();
  await input.fill("foo bar");
  await input.press("Enter");
  await expect(count).toHaveText("1 / 2");

  await wholeWord.click();
  await input.press("Enter");
  await expect(count).toHaveText("1 / 4");
});
