import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("PPTX upright text stays visible with vertOverflow #2483", async ({ page: p }, info) => {
  const turns = [0, 90, 180, 270];
  const overflows = ["clip", "ellipsis"];
  const boxes = overflows.flatMap((overflow, row) =>
    turns.map((rot, column) =>
      textBox(20 + column * 175, 100 + row * 180, 150, 40, para(run("HH", 'sz="1400"')))
        .replace("<a:xfrm>", `<a:xfrm rot="${rot * 60000}">`)
        .replace("<a:bodyPr/>", `<a:bodyPr upright="1" vertOverflow="${overflow}"/>`),
    ),
  );
  const canvas = await openSlide(p, boxes.join(""));
  await captureSlide(p, info, 2483);
  for (const row of [0, 1]) {
    for (const column of [0, 1, 2, 3]) {
      // A square around the box center holds the box in either orientation.
      const seen = await ink(canvas, [15 + column * 175, 40 + row * 180, 160, 160]);
      expect(seen.count, `${overflows[row]} ${turns[column]}`).toBeGreaterThan(20);
    }
  }
});
