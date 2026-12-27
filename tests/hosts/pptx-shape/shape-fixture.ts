export function shape(
  x: number,
  y: number,
  properties: string,
  preset = "rect",
  width = 80,
  height = 80,
  transform = "",
) {
  return `<p:sp><p:spPr><a:xfrm ${transform}><a:off x="${x * 12700}" y="${y * 12700}"/><a:ext cx="${width * 12700}" cy="${height * 12700}"/></a:xfrm><a:prstGeom prst="${preset}"/>${properties}</p:spPr></p:sp>`;
}

export function pixels(canvas: HTMLCanvasElement, points: [number, number][]): number[][] {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Missing slide canvas context");
  return points.map(([x, y]) =>
    Array.from(
      ctx.getImageData(
        Math.round((x * canvas.width) / 720),
        Math.round((y * canvas.height) / 405),
        1,
        1,
      ).data,
    ),
  );
}
