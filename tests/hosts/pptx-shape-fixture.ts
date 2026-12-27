export const transform = (x: number, y: number, w: number, h: number) =>
  `<a:xfrm><a:off x="${x * 12700}" y="${y * 12700}"/><a:ext cx="${w * 12700}" cy="${h * 12700}"/></a:xfrm>`;
export const shape = (
  x: number,
  props: string,
  preset = "rect",
  av = "",
  y = 40,
  w = 160,
  h = 100,
) =>
  `<p:sp><p:spPr>${transform(x, y, w, h)}<a:prstGeom prst="${preset}"><a:avLst>${av}</a:avLst></a:prstGeom>${props}</p:spPr></p:sp>`;
export async function colors(c: import("@playwright/test").Locator, positions: number[][]) {
  return c.evaluate((canvas: HTMLCanvasElement, samples) => {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Missing canvas");
    const scale = canvas.width / 720;
    return samples.map(([x, y]) =>
      Array.from(ctx.getImageData(x * scale, y * scale, 1, 1).data.slice(0, 3)),
    );
  }, positions);
}
