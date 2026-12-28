import { expect, test } from "@playwright/test";
import { captureSheet } from "../xlsx-style-fixture";
import { annotationPdf, exportXfdf, openPdf, savePdf } from "./pdf-annot-fixture";

const SQUARE =
  "<< /Type /Annot /Subtype /Square /Rect [50 420 230 470] /C [1 0 0] /BS << /W 7 >> /IC [1 1 0] /NM (ref) /F 4 >>";

test("#2467 the 7pt border of a square survives Save", async ({ page: p }, info) => {
  await openPdf(p, annotationPdf([SQUARE]));
  expect(await exportXfdf(p, info)).toContain('width="7.0000"');
  await openPdf(p, await savePdf(p, info));
  await expect(p.locator(".annot-rect")).toHaveCSS("border-top-width", "7px");
  await captureSheet(p, info, 2467);
});
