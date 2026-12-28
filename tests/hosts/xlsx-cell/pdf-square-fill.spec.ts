import { expect, test } from "@playwright/test";
import { captureSheet } from "../xlsx-style-fixture";
import { annotationPdf, darkShare, exportXfdf, openPdf, savePdf } from "./pdf-annot-fixture";

const SQUARE =
  "<< /Type /Annot /Subtype /Square /Rect [50 420 230 470] /C [1 0 0] /BS << /W 3 >> /Contents (Reference) /NM (ref) /F 4 >>";

test("#2465 a border-only square stays see-through after Save", async ({ page: p }, info) => {
  await openPdf(p, annotationPdf([SQUARE]));
  expect(await exportXfdf(p, info)).not.toContain("interior-color");
  const saved = await savePdf(p, info);
  expect(saved.toString("latin1")).not.toContain("/IC");
  await openPdf(p, saved);
  await captureSheet(p, info, 2465);
  // Only the word under the square is dark, not the square itself.
  expect(await darkShare(p, ".annot-rect")).toBeLessThan(0.2);
});
