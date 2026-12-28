import { expect, test } from "@playwright/test";
import { button } from "../edit-fixture";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, textBox } from "./fixture";

const r = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;

test("#3406 PPTX fraction is stacked and still searchable", async ({ page: p }, info) => {
  const math = `<a:p><a14:m><m:oMath><m:f><m:num>${r("alpha")}</m:num><m:den>${r("beta")}</m:den></m:f></m:oMath></a14:m></a:p>`;
  const canvas = await openSlide(p, textBox(40, 40, 400, 120, math));
  await captureSlide(p, info, 3406);
  const painted = await ink(canvas, [40, 40, 400, 120]);
  // Two rows of text and a bar, not one line.
  expect(painted.bottom - painted.top).toBeGreaterThan(20);
  expect(painted.right - painted.left).toBeLessThan(80);
  await button(p, "Search").click();
  await p.locator(".search-input").fill("alpha");
  await p.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
  await expect(p.locator(".search-bar")).toContainText("1 / 1");
});
