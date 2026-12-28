import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, textBox } from "./fixture";

test("PPTX list style underline, strike, caps and gradient #2765", async ({ page: p }, info) => {
  const text = para("<a:r><a:t>hhhh hhhh</a:t></a:r>");
  const level = (attrs: string, fill = "") =>
    `<a:lvl1pPr><a:defRPr sz="3200" ${attrs}>${fill}</a:defRPr></a:lvl1pPr>`;
  const red = '<a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs>';
  const gradient = `<a:gradFill><a:gsLst>${red}<a:gs pos="100000"><a:srgbClr val="FF0000"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>`;
  const canvas = await openSlide(
    p,
    textBox(40, 40, 400, 60, text, level("")) +
      textBox(40, 120, 400, 60, text, level('u="sng" cap="all" spc="600"')) +
      textBox(40, 200, 400, 60, text, level("", gradient)),
  );
  await captureSlide(p, info, 2765);
  const plain = await ink(canvas, [40, 40, 400, 60]);
  const styled = await ink(canvas, [40, 120, 400, 60]);
  expect(styled.right - styled.left).toBeGreaterThan((plain.right - plain.left) * 1.3);
  expect(styled.bottom - 120).toBeGreaterThan(plain.bottom - 40 + 2);
  const colored = await canvas.evaluate((c: HTMLCanvasElement) => {
    const scale = c.width / 720;
    const data = c.getContext("2d")?.getImageData(40 * scale, 200 * scale, 200 * scale, 60 * scale);
    let red = 0;
    for (let i = 0; i < (data?.data.length ?? 0); i += 4) {
      const [r, g, b] = [data?.data[i], data?.data[i + 1], data?.data[i + 2]];
      if ((r ?? 0) > 200 && (g ?? 255) < 80 && (b ?? 255) < 80) red += 1;
    }
    return red;
  });
  expect(colored).toBeGreaterThan(100);
});
