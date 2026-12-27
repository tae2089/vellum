import type { Page } from "@playwright/test";

/** Names of the saturated fill bands crossed by a vertical scan at `xPt` (page points). */
export function fillRows(canvas: ReturnType<Page["locator"]>, xPt: number) {
  return canvas.evaluate((c: HTMLCanvasElement, at: number) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw Error("No canvas");
    const x = Math.round((at * c.width) / 595);
    const px = ctx.getImageData(x, 0, 1, c.height).data;
    const names: Record<string, string> = {
      "001": "blue",
      "010": "green",
      "100": "red",
      "110": "yellow",
    };
    const bands: string[] = [];
    let last = "";
    for (let y = 0; y < c.height; y++) {
      const [r, g, b] = [px[y * 4], px[y * 4 + 1], px[y * 4 + 2]];
      // One letter per channel: saturated (1), dark (0) or in between (x).
      const key = [r, g, b].map((v) => (v > 200 ? "1" : v < 80 ? "0" : "x")).join("");
      const name = names[key] ?? "";
      if (name && name !== last) bands.push(name);
      last = name;
    }
    return bands;
  }, xPt);
}
