import { expect, test } from "@playwright/test";
import { captureSlide, fill, openSlide } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

const line = (w: number, dash: string) => `<a:ln w="${w * 12700}">${fill("C00000")}${dash}</a:ln>`;
const connector = (y: number, style: string) =>
  `<p:cxnSp><p:spPr><a:xfrm><a:off x="508000" y="${y * 12700}"/><a:ext cx="2032000" cy="0"/></a:xfrm>${style}</p:spPr></p:cxnSp>`;

test("#2664 long dash-dot-dot and custom dash render with real gaps", async ({ page }, info) => {
  const preset = line(2, '<a:prstDash val="lgDashDotDot"/>');
  const custom = line(4, '<a:custDash><a:ds d="300000" sp="100000"/></a:custDash>');
  const canvas = await openSlide(
    page,
    connector(60, preset) + connector(80, custom) + shape(40, 110, preset),
  );
  const red = [192, 0, 0, 255];
  const white = [255, 255, 255, 255];
  const checks: [number, number][] = [48, 60, 65, 69, 74, 79].map((x) => [x, 60]);
  checks.push([49, 80], [54, 80], [58, 80], [60, 110], [65, 110]);
  expect(await canvas.evaluate(pixels, checks)).toEqual([
    red,
    white,
    red,
    white,
    red,
    white,
    red,
    white,
    red,
    white,
    red,
  ]);
  await captureSlide(page, info, 2664);
});
