import type { PptxSlide, PptxTable } from "../pptx-types.js";

function collectTableMedia(table: PptxTable, paths: Set<string>): void {
  if (table.backgroundImage) paths.add(table.backgroundImage.path);
  for (const cell of table.cells?.flat() ?? []) {
    if (cell.fillImagePath) paths.add(cell.fillImagePath);
  }
}

export function collectSlideMediaPaths(slide: PptxSlide): string[] {
  const paths = new Set<string>(slide.images.map((img) => img.mediaPath));
  for (const img of slide.images) if (img.fillImage) paths.add(img.fillImage.path);
  for (const table of slide.tables) collectTableMedia(table, paths);
  if (slide.backgroundImagePath) paths.add(slide.backgroundImagePath);
  for (const box of slide.textBoxes) {
    if (box.fillImagePath) paths.add(box.fillImagePath);
    for (const para of box.paragraphs) {
      if (para.bulletImagePath) paths.add(para.bulletImagePath);
    }
  }
  return [...paths];
}
