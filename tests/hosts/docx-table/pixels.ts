import type { Page } from "@playwright/test";

type Box = { x: number; y: number; width: number; height: number };
export type Color = "ink" | "dark" | "white" | "red" | "green" | "blue" | "yellow" | "orange";

/**
 * Pixels of each named colour inside a box given in page points (page width 595). `ink` is every
 * pixel that is not white: use it to find text, since fonts differ in how dark they paint.
 */
export function countColors(canvas: ReturnType<Page["locator"]>, box: Box) {
  return canvas.evaluate((c: HTMLCanvasElement, at: Box) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw Error("No canvas");
    const scale = c.width / 595;
    const px = ctx.getImageData(
      at.x * scale,
      at.y * scale,
      at.width * scale,
      at.height * scale,
    ).data;
    // One digit per channel: 0 low, 1 middle, 2 high.
    const names: Record<string, string> = {
      "000": "dark",
      "222": "white",
      "200": "red",
      "020": "green",
      "002": "blue",
      "220": "yellow",
      "221": "yellow",
      "210": "orange",
    };
    const count: Record<string, number> = { ink: 0 };
    for (const name of Object.values(names)) count[name] = 0;
    for (let i = 0; i < px.length; i += 4) {
      const key = [px[i], px[i + 1], px[i + 2]].map((v) => (v > 200 ? 2 : v < 90 ? 0 : 1)).join("");
      if (key !== "222") count.ink++;
      const name = names[key];
      if (name) count[name]++;
    }
    return count as Record<Color, number>;
  }, box);
}
