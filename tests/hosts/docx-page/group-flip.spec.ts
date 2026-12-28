import { expect, test } from "@playwright/test";
import { anchor, openFloats, spans } from "./float-fixture";

const xf = (x: number) =>
  `<a:xfrm><a:off x="${x}" y="0"/><a:ext cx="635000" cy="381000"/></a:xfrm>`;
const box = (x: number, value: string) =>
  `<wps:wsp><wps:spPr>${xf(x)}</wps:spPr><wps:txbx><w:txbxContent><w:p><w:r><w:t>${value}</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp>`;

test("#3547 DOCX flipped group mirrors where its members stand", async ({ page: p }) => {
  const group = `<wpg:wgp><wpg:grpSpPr><a:xfrm flipH="1"><a:off x="0" y="0"/><a:ext cx="1905000" cy="381000"/><a:chOff x="0" y="0"/><a:chExt cx="1905000" cy="381000"/></a:xfrm></wpg:grpSpPr>${box(0, "first")}${box(1270000, "second")}</wpg:wgp>`;
  await openFloats(
    p,
    `<w:p>${anchor(group, { width: 150, height: 30 })}<w:r><w:t>body</w:t></w:r></w:p>`,
  );
  const x = async (value: string) => (await spans(p)).find((s) => s.text === value)?.x ?? 0;
  await expect.poll(() => x("second")).toBeGreaterThan(0);
  expect(await x("first")).toBeGreaterThan(await x("second"));
});
