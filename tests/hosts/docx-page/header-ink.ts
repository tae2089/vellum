import type { Page } from "@playwright/test";

/** Which horizontal tenths of the top of page 1 hold ink, as fractions of the page width. */
export function headerInk(p: Page, bottom = 50 / 842) {
  return p
    .locator('.page-slot[data-page="0"] canvas')
    .first()
    .evaluate((canvas: HTMLCanvasElement, share) => {
      const height = Math.floor(canvas.height * share);
      const data = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, height).data;
      const columns: number[] = [];
      if (!data) return columns;
      for (let x = 0; x < canvas.width; x++)
        for (let y = 0; y < height; y++)
          if ((data[(y * canvas.width + x) * 4] ?? 255) < 200) {
            columns.push(x / canvas.width);
            break;
          }
      return columns;
    }, bottom);
}
