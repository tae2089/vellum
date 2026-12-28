import { expect, test } from "@playwright/test";
import { inkLines, openDocx } from "./docx-open";

test("DOCX a right-to-left run takes the complex-script font #3441", async ({ page: p }) => {
  const run = (fonts: string) =>
    `<w:p><w:r><w:rPr>${fonts}<w:rtl/><w:sz w:val="48"/><w:szCs w:val="48"/></w:rPr><w:t>llllllllll</w:t></w:r></w:p>`;
  const canvas = await openDocx(
    p,
    run('<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/>') +
      run('<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Courier New"/>'),
  );
  await expect.poll(async () => (await inkLines(canvas)).length).toBe(2);
  const [arial, courier] = await inkLines(canvas);
  // Monospaced letters take far more room than Arial's narrow l.
  const width = (line: typeof arial) => (line ? line.right - line.left : 0);
  expect(width(courier)).toBeGreaterThan(width(arial) * 1.8);
});
