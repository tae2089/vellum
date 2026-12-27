import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { extractPdfLayers } from "../../packages/core/src/pdf-layers.js";
import { buildTwoLayerPdfBytes } from "../e2e/layers-fixture";
import { button, form, openFile, save } from "./edit-fixture";

const file = {
  name: "layers.pdf",
  mimeType: "application/pdf",
  buffer: buildTwoLayerPdfBytes(true),
};

async function layers(p: Page) {
  await button(p, "Tools").click();
  await p.getByRole("tab", { name: "Layers" }).click();
  const panel = p.locator("vellum-layer-panel");
  await expect(panel.getByRole("checkbox")).toHaveCount(2);
  return {
    red: panel.getByRole("checkbox", { name: "Red Layer" }),
    blue: panel.getByRole("checkbox", { name: "Blue Layer" }),
  };
}

async function expectColors(p: Page, index: number, red: boolean, blue: boolean) {
  for (const selector of [".viewport canvas", ".thumb-canvas"]) {
    await expect
      .poll(() =>
        p
          .locator(selector)
          .nth(index)
          .evaluate((c: HTMLCanvasElement) => {
            const ctx = c.getContext("2d");
            if (!ctx || !c.width || !c.height) return [];
            return [0.25, 0.71].map((x) => {
              const [r, g, b] = ctx.getImageData(
                Math.floor(c.width * x),
                Math.floor(c.height * 0.27),
                1,
                1,
              ).data;
              if (r > 240 && g > 240 && b > 240) return "white";
              if (r > 180 && g < 80 && b < 80) return "red";
              if (b > 180 && r < 80 && g < 130) return "blue";
              return [r, g, b];
            });
          }),
      )
      .toEqual([red ? "red" : "white", blue ? "blue" : "white"]);
  }
}

for (const mode of ["extract", "changed", "merge"]) {
  test(`PDF layer visibility and controls survive ${mode} #2390`, async ({ page: p }, info) => {
    const merge = mode === "merge";
    const changed = mode === "changed";
    let path: string;
    if (merge) {
      await openFile(p, form);
      await p.locator("#merge-picker").setInputFiles(file);
      await expect(button(p, "Page 2")).toBeVisible();
      const live = await layers(p);
      await expect(live.red).toBeChecked();
      await expect(live.blue).not.toBeChecked();
      await button(p, "Tools").click();
      path = await save(p, info, "merged.pdf");
    } else {
      await p.goto("/");
      await p.locator("#file-picker").setInputFiles(file);
      await expect(button(p, "Page 1")).toBeVisible();
      if (changed) {
        const { red, blue } = await layers(p);
        await blue.check();
        await expectColors(p, 0, true, true);
        await red.uncheck();
        await expectColors(p, 0, false, true);
        await button(p, "Tools").click();
        const updated = await save(p, info, "changed.pdf");
        await p.goto("/");
        await p.locator("#file-picker").setInputFiles(updated);
        await expectColors(p, 0, false, true);
      }
      const download = p.waitForEvent("download");
      await button(p, "Extract Page").first().click();
      path = info.outputPath("extracted.pdf");
      await (await download).saveAs(path);
    }
    const groups = extractPdfLayers(await readFile(path));
    expect(groups.map((g) => [g.name, g.visible])).toEqual([
      ["Red Layer", !changed],
      ["Blue Layer", changed],
    ]);
    await p.goto("/");
    await p.locator("#file-picker").setInputFiles(path);
    const index = merge ? 1 : 0;
    await button(p, `Page ${index + 1}`).click();
    await expectColors(p, index, !changed, changed);
    const { red, blue } = await layers(p);
    await expect(red).toBeChecked({ checked: !changed });
    await expect(blue).toBeChecked({ checked: changed });
    if (merge && process.env.VELLUM_EVIDENCE && info.project.name === "wc")
      await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2390.png` });
    await (changed ? red : blue).check();
    await expectColors(p, index, true, true);
  });
}
