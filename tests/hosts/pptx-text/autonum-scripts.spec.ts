import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { marker, numbered } from "./autonum-fixture";
import { textBox } from "./fixture";

const TYPES = [
  "ea1ChsPeriod",
  "thaiAlphaPeriod",
  "thaiNumPeriod",
  "hindiNumPeriod",
  "hebrew2Minus",
  "arabicPeriod",
];

test("PPTX draws script auto-numbers and warns about unsupported ones #2814", async ({
  page: p,
}, info) => {
  const canvas = await openSlide(
    p,
    TYPES.map((type, i) => textBox(40, 20 + i * 50, 200, 40, numbered(type, 1, 2))).join("") +
      textBox(280, 20, 200, 40, numbered("hindiAlphaPeriod", 1, 2)),
  );
  const banner = p.getByTestId("document-warnings-banner");
  await expect(banner).toBeVisible();
  await p.getByTestId("document-warnings-toggle").click();
  await expect(banner).toContainText(/number format|번호 형식/i);
  await captureSlide(p, info, 2814);
  const shapes = [];
  for (let i = 0; i < TYPES.length; i++) {
    const m = await marker(canvas, 40, 20 + i * 50, 0);
    shapes.push(`${m.count}:${Math.round(m.left)}:${Math.round(m.top - i * 50)}`);
  }
  // Every script draws something different from the Arabic "2." in the last row.
  expect(shapes.slice(0, -1)).not.toContain(shapes.at(-1));
});
