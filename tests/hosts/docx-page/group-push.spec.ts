import { expect, test } from "@playwright/test";
import { anchor, openFloats, spans } from "./float-fixture";

const xfrm = (y: number) =>
  `<a:xfrm><a:off x="0" y="${y}"/><a:ext cx="1905000" cy="381000"/></a:xfrm>`;
const box = (y: number, extra: string, rows: string[]) =>
  `<wps:wsp><wps:spPr>${xfrm(y)}</wps:spPr><wps:txbx><w:txbxContent>${rows.map((row) => `<w:p><w:r><w:t>${row}</w:t></w:r></w:p>`).join("")}</w:txbxContent></wps:txbx><wps:bodyPr>${extra}</wps:bodyPr></wps:wsp>`;

test("#3495 DOCX grown box in a group does not cover the shape below", async ({ page: p }) => {
  const rows = ["a1", "a2", "a3", "a4", "a5", "a6"];
  const group = `<wpg:wgp><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1905000" cy="762000"/><a:chOff x="0" y="0"/><a:chExt cx="1905000" cy="762000"/></a:xfrm></wpg:grpSpPr>${box(0, "<a:spAutoFit/>", rows)}${box(381000, "", ["under"])}</wpg:wgp>`;
  await openFloats(
    p,
    `<w:p>${anchor(group, { width: 150, height: 60 })}<w:r><w:t>body</w:t></w:r></w:p>`,
  );
  await expect.poll(async () => (await spans(p)).some((s) => s.text === "under")).toBe(true);
  const drawn = await spans(p);
  const under = drawn.find((s) => s.text === "under");
  const last = drawn.find((s) => s.text === "a6");
  expect(under?.y).toBeGreaterThan(last?.y ?? Number.POSITIVE_INFINITY);
});
