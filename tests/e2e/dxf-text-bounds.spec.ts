import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { VellumEngine } from "../../packages/core/src/index.js";

const composed = "Répété";
const decomposed = composed.normalize("NFD");
const fixture = (label: string) =>
  [
    0,
    "SECTION",
    2,
    "HEADER",
    9,
    "$ACADVER",
    1,
    "AC1021",
    0,
    "ENDSEC",
    0,
    "SECTION",
    2,
    "ENTITIES",
    0,
    "TEXT",
    10,
    0,
    20,
    0,
    40,
    10,
    50,
    90,
    1,
    label,
    0,
    "ENDSEC",
    0,
    "EOF",
    "",
  ].join("\n");

test("#4107 rotated DXF text fits identically for canonically equivalent labels", async ({
  page,
}, info) => {
  await page.addInitScript(() => {
    const fill = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (...args) {
      if (this.canvas.height >= 300 && args[0].normalize("NFC") === "Répété") {
        const { a, b, c, d, e, f } = this.getTransform();
        Reflect.set(window, "dxfTextDraw", {
          font: this.font,
          a,
          b,
          c,
          d,
          e,
          f,
          advance: this.measureText(args[0]).width,
          canvasHeight: this.canvas.height,
        });
      }
      fill.apply(this, args);
    };
  });
  const open = async (label: string) => {
    await page.goto("/");
    const viewer = page.locator("vellum-viewer");
    await expect(viewer).toBeVisible();
    await viewer.evaluate(
      async (element: HTMLElement & { getEngine(): VellumEngine }, url) => {
        const { DxfCadDocumentAdapter } = (await import(
          url
        )) as typeof import("../../packages/core/src/adapters/dxf-adapter.js");
        element.getEngine().registerAdapter(new DxfCadDocumentAdapter());
      },
      `/@fs/${resolve("packages/core/dist/adapters/dxf-adapter.js")}`,
    );
    await viewer.locator("#file-picker").setInputFiles({
      name: "rotated-text.dxf",
      mimeType: "image/vnd.dxf",
      buffer: Buffer.from(fixture(label)),
    });
    const draw = () => page.evaluate(() => Reflect.get(window, "dxfTextDraw"));
    await expect
      .poll(draw)
      .toEqual(expect.objectContaining({ font: expect.stringContaining("px") }));
    return draw();
  };

  const nfc = await open(composed);
  const nfd = await open(decomposed);
  expect(nfd).toEqual(nfc);
  // Rotated text uses the 600-unit viewport's full height minus its two 40-unit margins.
  expect(nfd.advance / nfd.canvasHeight).toBeCloseTo(520 / 600, 2);
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc") {
    await page.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/after.png` });
  }
});
