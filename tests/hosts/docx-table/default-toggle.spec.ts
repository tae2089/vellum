import { expect, test } from "@playwright/test";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX default bold stays on under a character style #3440", async ({ page: p }) => {
  const styles = `<w:docDefaults><w:rPrDefault><w:rPr><w:b/><w:sz w:val="72"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="C"><w:rPr><w:color w:val="111827"/></w:rPr></w:style>`;
  const run = (props: string) => `<w:p><w:r><w:rPr>${props}</w:rPr><w:t>MMMM</w:t></w:r></w:p>`;
  const canvas = await openDocx(
    p,
    run("") + run('<w:rStyle w:val="C"/>') + run('<w:b w:val="0"/>'),
    styles,
  );
  // Lines are 52pt tall and 6pt apart; bold letters leave far more ink.
  const ink = async (line: number) =>
    (await countColors(canvas, { x: 54, y: 54 + line * 58, width: 150, height: 52 })).dark;
  await expect.poll(() => ink(0)).toBeGreaterThan(200);
  const [plain, styled, regular] = [await ink(0), await ink(1), await ink(2)];
  expect(styled).toBeGreaterThan(plain * 0.85);
  expect(regular).toBeLessThan(plain * 0.85);
});
