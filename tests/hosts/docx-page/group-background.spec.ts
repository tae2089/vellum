import { expect, test } from "@playwright/test";
import { anchor, openFloats, spans } from "./float-fixture";

const xfrm = (y: number, h: number) =>
  `<a:xfrm><a:off x="0" y="${y}"/><a:ext cx="1905000" cy="${h}"/></a:xfrm>`;

test("#3551 DOCX group background grows with its auto-fit box", async ({ page: p }) => {
  const back = `<wps:wsp><wps:spPr>${xfrm(0, 762000)}<a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="00FF00"/></a:solidFill></wps:spPr></wps:wsp>`;
  const rows = "<w:p><w:r><w:t>row</w:t></w:r></w:p>".repeat(8);
  const box = `<wps:wsp><wps:spPr>${xfrm(63500, 381000)}</wps:spPr><wps:txbx><w:txbxContent>${rows}</w:txbxContent></wps:txbx><wps:bodyPr><a:spAutoFit/></wps:bodyPr></wps:wsp>`;
  const group = `<wpg:wgp><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1905000" cy="762000"/><a:chOff x="0" y="0"/><a:chExt cx="1905000" cy="762000"/></a:xfrm></wpg:grpSpPr>${back}${box}</wpg:wgp>`;
  await openFloats(
    p,
    `<w:p>${anchor(group, { width: 150, height: 60 })}<w:r><w:t>body</w:t></w:r></w:p>`,
  );
  await expect.poll(async () => (await spans(p)).filter((s) => s.text === "row").length).toBe(8);
  const last = (await spans(p)).filter((s) => s.text === "row").at(-1);
  if (!last) throw new Error("no row");
  // Beside the last row the background still paints.
  const pixel = () =>
    p
      .locator('.page-slot[data-page="0"] canvas')
      .first()
      .evaluate(
        (canvas: HTMLCanvasElement, y) => {
          const scale = canvas.width / 595;
          const data = canvas.getContext("2d")?.getImageData(180 * scale, y * scale, 1, 1).data;
          return data ? `${data[0]},${data[1]}` : "";
        },
        last.y + last.height / 2,
      );
  await expect.poll(pixel).toBe("0,255");
});
