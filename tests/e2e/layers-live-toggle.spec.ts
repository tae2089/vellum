import { expect, type Locator, type Page, test } from "@playwright/test";
import { getMessages } from "../../packages/core/src/i18n.js";
import { extractPdfLayers } from "../../packages/core/src/pdf-layers.js";
import { replaceDocument } from "./replace-document";

function buildTwoLayerPdfBytes(hideBlue = false): Buffer {
  const pageStream =
    "/OC /L1 BDC 0.88 0.16 0.16 rg 40 480 220 210 re f EMC\n" +
    "/OC /L2 BDC 0.12 0.36 0.90 rg 320 480 220 210 re f EMC\n";
  const objs = [
    `1 0 obj\n<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [4 0 R 5 0 R] /D << /BaseState /ON /OFF [${hideBlue ? "5 0 R" : ""}] /Order [4 0 R 5 0 R] >> >> >>\nendobj\n`,
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Properties << /L1 4 0 R /L2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /OCG /Name (Red Layer) >>\nendobj\n",
    "5 0 obj\n<< /Type /OCG /Name (Blue Layer) >>\nendobj\n",
    `6 0 obj\n<< /Length ${pageStream.length} >>\nstream\n${pageStream}endstream\nendobj\n`,
  ];
  let out = "%PDF-1.7\n";
  const offs = [0];
  for (const o of objs) {
    offs.push(out.length);
    out += o;
  }
  const xref = out.length;
  out += `xref\n0 ${offs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offs.length; i++) out += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${offs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "ascii");
}

type Locale = "ko" | "en";

async function openViewer(page: Page, locale: Locale, hideBlue = false) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  await viewer.evaluate((el, locale) => el.setAttribute("locale", locale), locale);
  await replaceDocument(viewer, {
    name: "layers.pdf",
    mimeType: "application/pdf",
    buffer: buildTwoLayerPdfBytes(hideBlue),
  });
  return viewer;
}

async function openLayers(viewer: Locator, locale: Locale) {
  const ui = getMessages(locale).ui;
  const tools = viewer.locator("vellum-tools-hub");
  await tools.getByRole("button", { name: ui.toolsHub, exact: true }).click();
  await tools.getByRole("tab", { name: ui.toolLayers, exact: true }).click();
  const panel = tools.locator("vellum-layer-panel");
  await expect(panel.getByRole("checkbox")).toHaveCount(2);
  return panel;
}

async function expectPixels(viewer: Locator, red: boolean, blue: boolean) {
  const colors = [red ? "red" : "white", blue ? "blue" : "white"];
  await expect
    .poll(
      () =>
        viewer.evaluate((el) => {
          const sample = (selector: string) => {
            const canvas = el.shadowRoot?.querySelector<HTMLCanvasElement>(selector);
            const ctx = canvas?.getContext("2d");
            if (!canvas || !ctx || !canvas.width || !canvas.height) return null;
            return [0.25, 0.71].map((x) => {
              const { data } = ctx.getImageData(
                Math.floor(canvas.width * x),
                Math.floor(canvas.height * 0.27),
                1,
                1,
              );
              const [r, g, b, a] = data;
              if (a === 255 && r > 240 && g > 240 && b > 240) return "white";
              if (r > 180 && g < 80 && b < 80) return "red";
              if (b > 180 && r < 80 && g < 130) return "blue";
              return Array.from(data);
            });
          };
          return { page: sample(".viewport canvas"), thumb: sample(".thumb-canvas") };
        }),
      { timeout: 15_000 },
    )
    .toEqual({ page: colors, thumb: colors });
}

test("toggling OCG layer updates canvas pixels, thumbnail, and preserves annotations (#508)", async ({
  page,
}) => {
  const viewer = await openViewer(page, "en");
  await expectPixels(viewer, true, true);

  await viewer.evaluate(async (el) => {
    const host = el as unknown as {
      getEngine: () => { addAnnotation: (a: unknown) => Promise<string> };
    };
    await host.getEngine().addAnnotation({
      id: "layer-keep-annot",
      pageIndex: 0,
      rect: { x: 0.56, y: 0.44, width: 0.25, height: 0.08 },
      color: { r: 250, g: 204, b: 21, a: 255 },
      author: "e2e",
      createdAt: null,
      kind: { type: "redact", overlayText: null, applied: false },
    });
  });

  const panel = await openLayers(viewer, "en");
  await panel.getByRole("checkbox", { name: "Red Layer" }).uncheck();
  await expectPixels(viewer, false, true);

  const annotCount = await viewer.evaluate(async (el) => {
    const host = el as unknown as {
      getEngine: () => { listAnnotations: () => Promise<unknown[]> };
    };
    return (await host.getEngine().listAnnotations()).length;
  });
  expect(annotCount).toBe(1);
});

async function savePdf(viewer: Locator) {
  const result = await viewer.evaluateHandle((el) => ({
    bytes: new Promise<number[]>((resolve) => {
      el.addEventListener(
        "vellum-pdf-save",
        (event) => {
          const { bytes } = (event as CustomEvent<{ bytes: Uint8Array }>).detail;
          resolve(Array.from(bytes));
        },
        { once: true },
      );
    }),
  }));
  try {
    await viewer.locator('button[data-action="save-pdf"]').click();
    return Buffer.from(await result.evaluate(({ bytes }) => bytes));
  } finally {
    await result.dispose();
  }
}

for (const locale of ["ko", "en"] as const) {
  test(`hidden layer notice tracks visibility and survives a real PDF save and reopen in ${locale} (#1118)`, async ({
    page,
  }) => {
    const ui = getMessages(locale).ui;
    const viewer = await openViewer(page, locale, true);
    const panel = await openLayers(viewer, locale);
    const red = panel.getByRole("checkbox", { name: "Red Layer" });
    const blue = panel.getByRole("checkbox", { name: "Blue Layer" });
    const notice = panel.locator('.layer-notice[role="status"]');
    const showAll = panel.getByRole("button", { name: ui.showAll, exact: true });
    const expectState = async (showRed: boolean, showBlue: boolean) => {
      await expect(red).toBeChecked({ checked: showRed });
      await expect(blue).toBeChecked({ checked: showBlue });
      if (showRed && showBlue) {
        await expect(notice).toBeHidden();
        await expect(panel.getByRole("list")).toHaveAccessibleDescription("");
      } else {
        await expect(notice).toBeVisible();
        await expect(notice).toHaveText(ui.hiddenLayersNotice);
        await expect(notice).not.toContainText(/Red Layer|Blue Layer/);
        await expect(panel.getByRole("list")).toHaveAccessibleDescription(ui.hiddenLayersNotice);
      }
      await expectPixels(viewer, showRed, showBlue);
    };

    await expectState(true, false);
    await blue.check();
    await expectState(true, true);
    await panel.getByRole("button", { name: ui.hideAll, exact: true }).click();
    await expectState(false, false);
    await showAll.click();
    await expectState(true, true);
    await red.uncheck();
    await expectState(false, true);

    const saved = await savePdf(viewer);
    await expectState(false, true);
    expect(extractPdfLayers(saved).map(({ name, visible }) => ({ name, visible }))).toEqual([
      { name: "Red Layer", visible: false },
      { name: "Blue Layer", visible: true },
    ]);
    // Change the live document first so stale UI cannot satisfy the saved file assertions.
    await showAll.click();
    await expectState(true, true);
    await viewer.locator('[data-action="close-tools-hub"]').click();
    await replaceDocument(viewer, {
      name: "saved.pdf",
      mimeType: "application/pdf",
      buffer: saved,
    });
    await openLayers(viewer, locale);
    await expectState(false, true);
    await red.check();
    await expectState(true, true);
  });
}
