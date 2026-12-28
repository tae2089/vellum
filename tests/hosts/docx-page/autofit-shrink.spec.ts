import { expect, test } from "@playwright/test";
import { anchor, openFloats, spans } from "./float-fixture";

test("#3485 DOCX tall auto-fit box shrinks to its text", async ({ page: p }) => {
  const box =
    '<wps:wsp><wps:spPr><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="00FF00"/></a:solidFill></wps:spPr><wps:txbx><w:txbxContent><w:p><w:r><w:t>one line</w:t></w:r></w:p></w:txbxContent></wps:txbx><wps:bodyPr><a:spAutoFit/></wps:bodyPr></wps:wsp>';
  await openFloats(
    p,
    `<w:p>${anchor(box, { width: 150, height: 200 })}<w:r><w:t>body</w:t></w:r></w:p>`,
  );
  await expect.poll(async () => (await spans(p)).some((s) => s.text === "one line")).toBe(true);
  // Red and green 100pt below the top of the box: the page, not the fill.
  const pixel = () =>
    p
      .locator('.page-slot[data-page="0"] canvas')
      .first()
      .evaluate((canvas: HTMLCanvasElement) => {
        const scale = canvas.width / 595;
        const data = canvas.getContext("2d")?.getImageData(130 * scale, 154 * scale, 1, 1).data;
        return data ? `${data[0]},${data[1]}` : "";
      });
  await expect.poll(pixel).toBe("255,255");
});
