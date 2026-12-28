import { expect, test } from "@playwright/test";
import { captureSlide, openSlide, row, table } from "../pptx-table-fixture";

test("PPTX warns about unsupported numbering inside a table cell #2814", async ({
  page: p,
}, info) => {
  const list = `<a:tc><a:txBody><a:bodyPr/><a:p><a:pPr><a:buAutoNum type="hindiAlphaPeriod"/></a:pPr><a:r><a:t>in a cell</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>`;
  await openSlide(p, table(row(list), [300], 40));
  const banner = p.getByTestId("document-warnings-banner");
  await expect(banner).toBeVisible();
  await p.getByTestId("document-warnings-toggle").click();
  await expect(banner).toContainText(/number format|번호 형식/i);
  await captureSlide(p, info, 2814);
});
