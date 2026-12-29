import { expect, test } from "@playwright/test";
import { annotate } from "../../more-menu";
import { button, form, openFile, save } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

test("#3754 a saved stamp keeps its tilt, uncut, and its place", async ({ page: p }, info) => {
  await openFile(p, form);
  await annotate(p);
  await button(p, "Stamp").click();
  await p
    .locator(".annotation-layer")
    .first()
    .click({ position: { x: 200, y: 400 } });
  await expect(p.locator(".annot-stamp")).toBeVisible();
  const before = await p.locator(".annot-stamp").boundingBox();
  const path = await save(p, info, "s.pdf");
  await openFile(p, path);
  await annotate(p);
  await expect(p.locator(".annot-stamp")).toBeVisible();
  // The widened rectangle does not move or grow the stamp on reopening.
  const after = await p.locator(".annot-stamp").boundingBox();
  expect(Math.abs((after?.width ?? 0) - (before?.width ?? 0))).toBeLessThan(2);
  expect(Math.abs((after?.x ?? 0) - (before?.x ?? 0))).toBeLessThan(2);
  await p
    .locator(".annotation-layer")
    .first()
    .evaluate((el: HTMLElement) => {
      el.style.visibility = "hidden";
    });
  // How far the stamp's top drops from its right side to its left.
  const drop = () =>
    p
      .locator(".viewport canvas")
      .first()
      .evaluate((c: HTMLCanvasElement) => {
        const data = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data ?? [];
        const points: [number, number][] = [];
        for (let i = 0; i < data.length; i += 4) {
          const [r = 255, g = 0, b = 0] = [data[i], data[i + 1], data[i + 2]];
          if (r < 200 && g > r + 25 && g > b + 15)
            points.push([(i / 4) % c.width, Math.floor(i / 4 / c.width)]);
        }
        if (points.length < 50) return 0;
        const xs = points.map(([x]) => x);
        const [l, r] = [Math.min(...xs), Math.max(...xs)];
        const topAt = (x: number) =>
          Math.min(...points.filter(([px]) => Math.abs(px - x) < 2).map(([, y]) => y));
        return topAt(l + 4) - topAt(r - 4);
      });
  await expect.poll(drop).toBeGreaterThan(5);
  await captureSheet(p, info, 3754);
});
