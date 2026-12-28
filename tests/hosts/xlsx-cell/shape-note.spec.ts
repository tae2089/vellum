import { expect, test } from "@playwright/test";
import { comments } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";
import { annotationPdf, exportXfdf, openPdf, savePdf } from "./pdf-annot-fixture";

const NOTE = "Review this area";
const SQUARE = `<< /Type /Annot /Subtype /Square /Rect [50 420 230 470] /C [1 0 0] /Contents (${NOTE}) /NM (ref) /F 4 >>`;

// Needs a core WASM built from this tree: older builds have no field for the note.
test("#2466 the note of a square is listed, saved and exported", async ({ page: p }, info) => {
  await openPdf(p, annotationPdf([SQUARE]));
  await comments(p);
  await expect(p.locator(".review-preview")).toHaveText(NOTE);
  await captureSheet(p, info, 2466);
  expect(await exportXfdf(p, info)).toContain(`<contents>${NOTE}</contents>`);
  await openPdf(p, await savePdf(p, info));
  await comments(p);
  await expect(p.locator(".review-preview")).toHaveText(NOTE);
});
