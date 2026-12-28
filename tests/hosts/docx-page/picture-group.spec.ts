import { expect, test } from "@playwright/test";
import { anchor, openFloats, spans } from "./float-fixture";

const xfrm = (x: number) =>
  `<a:xfrm><a:off x="${x}" y="0"/><a:ext cx="1270000" cy="762000"/></a:xfrm>`;
const pic = `<pic:pic><pic:blipFill><a:blip r:embed="img"/></pic:blipFill><pic:spPr>${xfrm(0)}</pic:spPr></pic:pic>`;
const box = `<wps:wsp><wps:spPr>${xfrm(1270000)}<a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></wps:spPr><wps:txbx><w:txbxContent><w:p><w:r><w:t>beside</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp>`;
const group = `<wpg:wgp><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2540000" cy="762000"/><a:chOff x="0" y="0"/><a:chExt cx="2540000" cy="762000"/></a:xfrm></wpg:grpSpPr>${pic}${box}</wpg:wgp>`;

test("#3431 DOCX group of a picture and a shape shows both", async ({ page: p }) => {
  await openFloats(
    p,
    `<w:p>${anchor(group, { width: 200, height: 60 })}<w:r><w:t>body</w:t></w:r></w:p>`,
  );
  await expect.poll(async () => (await spans(p)).some((s) => s.text === "beside")).toBe(true);
  // The box stands in the right half of the group, next to the picture.
  expect((await spans(p)).find((s) => s.text === "beside")?.x).toBeGreaterThan(150);
});
