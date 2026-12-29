import { expect, test } from "@playwright/test";
import { annotate } from "../../more-menu";
import { button, form, openFile, save } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

test("#3556 a saved stamp has its thick border and centred label, uncut", async ({
  page: p,
}, info) => {
  await openFile(p, form);
  await annotate(p);
  await button(p, "Stamp").click();
  await p
    .locator(".annotation-layer")
    .first()
    .click({ position: { x: 200, y: 400 } });
  await expect(p.locator(".annot-stamp")).toBeVisible();
  const path = await save(p, info, "s.pdf");
  await openFile(p, path);
  await expect(p.locator(".annot-stamp")).toBeVisible();
  await p
    .locator(".annotation-layer")
    .first()
    .evaluate((el: HTMLElement) => {
      el.style.visibility = "hidden";
    });
  // Green pixels of the stamp: its whole box, and a label centred in it.
  const look = () =>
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
        if (points.length < 50) return { centre: 1, height: 1 };
        const xs = points.map(([x]) => x);
        const ys = points.map(([, y]) => y);
        const [l, r, t, b] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
        const inside = points.filter(([x, y]) => x > l + 5 && x < r - 5 && y > t + 5 && y < b - 5);
        const middle = inside.reduce((sum, [x]) => sum + x, 0) / inside.length;
        return { centre: Math.abs(middle - (l + r) / 2) / (r - l), height: (b - t) / (r - l) };
      });
  await expect.poll(async () => (await look()).centre).toBeLessThan(0.1);
  await captureSheet(p, info, 3556);
  // The top and bottom of the border are both there.
  expect((await look()).height).toBeGreaterThan(0.15);
});
