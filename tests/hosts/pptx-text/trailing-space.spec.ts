import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

const TEXT = Array(5).fill("HHHH").join(" ");
const WIDTH = 210;
const at = (i: number): [number, number] => [40 + (i % 2) * 320, 30 + Math.floor(i / 2) * 170];

test("PPTX wrapped lines align without their trailing space #2886", async ({ page: p }, info) => {
  const aligns = ["r", "ctr", "just", "dist"];
  const canvas = await openSlide(
    p,
    aligns
      .map((algn, i) =>
        textBox(...at(i), WIDTH, 150, para(run(TEXT, 'sz="2400"'), `<a:pPr algn="${algn}"/>`)),
      )
      .join(""),
  );
  await captureSlide(p, info, 2886);
  const line = (box: number, row: number) =>
    ink(canvas, [at(box)[0], at(box)[1] + 3.6 + row * 32.4 + 2, WIDTH, 26]);
  const edge = (box: number) => at(box)[0] + WIDTH - 7.2;
  const right = [await line(0, 0), await line(0, 2)];
  expect(Math.abs(right[0].right - right[1].right)).toBeLessThan(1.5);
  const center = await line(1, 0);
  const lead = center.left - (at(1)[0] + 7.2);
  expect(Math.abs(lead - (edge(1) - center.right))).toBeLessThan(3);
  for (const box of [2, 3]) {
    const first = await line(box, 0);
    expect(edge(box) - first.right).toBeLessThan(3.5);
  }
});
