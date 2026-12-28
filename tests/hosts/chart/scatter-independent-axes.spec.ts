import { expect, test } from "@playwright/test";
import { openChart } from "./chart-fixture";

test("#3742 keeps both colors visible at the coordinate of their own scatter axes", async ({
  page,
}) => {
  const chart = (x: number, y: number, vx: number, vy: number, hex: string) =>
    `<c:scatterChart><c:ser><c:spPr><a:solidFill><a:srgbClr val="${hex}"/></a:solidFill></c:spPr><c:xVal><c:v>${vx}</c:v></c:xVal><c:yVal><c:v>${vy}</c:v></c:yVal></c:ser><c:axId val="${x}"/><c:axId val="${y}"/></c:scatterChart>`;
  const axis = (id: number, pos: string, max: number) =>
    `<c:valAx><c:axId val="${id}"/><c:axPos val="${pos}"/><c:scaling><c:min val="0"/><c:max val="${max}"/></c:scaling></c:valAx>`;
  const canvas = await openChart(
    page,
    chart(3, 5, 2.5, 6, "00A854") +
      chart(4, 6, 75, 140, "FA0080") +
      axis(3, "b", 10) +
      axis(4, "t", 100) +
      axis(5, "l", 20) +
      axis(6, "r", 200),
  );
  const markers = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Canvas not available");
    const frame = ctx.getImageData(0, 0, c.width, c.height);
    let green = -1;
    let pink = -1;
    for (let i = 0; i < frame.data.length; i += 4) {
      const [r, g, b] = [frame.data[i], frame.data[i + 1], frame.data[i + 2]];
      if (r === 0 && g === 168 && b === 84) green = i / 4;
      if (r === 250 && g === 0 && b === 128) pink = i / 4;
    }
    return { green, pink, width: c.width };
  });
  expect(markers.green).toBeGreaterThan(0);
  expect(markers.pink).toBeGreaterThan(0);
  expect((markers.pink % markers.width) - (markers.green % markers.width)).toBeGreaterThan(
    markers.width * 0.25,
  );
  expect(markers.pink).toBeLessThan(markers.green);
});
