import { expect, type Locator, type Page, test } from "@playwright/test";
import { replaceDocument } from "./replace-document";

const SIZES = [
  [300, 400],
  [1600, 900],
  [595, 842],
] as const;

function mixedPagePdf(): Buffer {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R 6 0 R 8 0 R] /Count 3 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (const [index, [width, height]] of SIZES.entries()) {
    const label = `Page ${index + 1}   /   ${width} x ${height}`;
    const stream = [
      `0.12 0.35 0.68 RG 4 w 8 8 ${width - 16} ${height - 16} re S`,
      `BT /F1 ${width / 20} Tf 0.12 0.35 0.68 rg ${width / 5} ${height / 2} Td (${label}) Tj ET`,
    ].join("\n");
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    );
  }

  // ASCII throughout, so each character contributes one byte to the xref offsets.
  let pdf = "%PDF-1.4\n";
  const offsets = ["0000000000 65535 f "];
  for (const [i, object] of objects.entries()) {
    offsets.push(`${String(pdf.length).padStart(10, "0")} 00000 n `);
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const start = pdf.length;
  pdf += `xref\n0 ${offsets.length}\n${offsets.join("\n")}\n`;
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(pdf, "ascii");
}

async function openMixedPdf(page: Page) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  await replaceDocument(viewer, {
    name: "mixed-pages.pdf",
    mimeType: "application/pdf",
    buffer: mixedPagePdf(),
  });
  return viewer;
}

/** CSS pixels kept clear between a fitted page and the page bar below it. */
const PAGE_BAR_GAP = 8;

async function expectFit(
  viewer: Locator,
  action: "Fit Page" | "Fit Width",
  pageNumber: number,
  rotated = false,
) {
  const [w, h] = SIZES[pageNumber - 1];
  const [width, height] = rotated ? [h, w] : [w, h];
  const canvas = viewer.locator(`.page-slot[data-page="${pageNumber - 1}"] canvas`);
  await viewer.getByRole("button", { name: action, exact: true }).click();
  await expect(async () => {
    const bounds = await canvas.evaluate((el) => {
      const viewport = el.closest(".viewport");
      if (!viewport) throw new Error("Page canvas missing its scroll viewport");
      const view = viewport.getBoundingClientRect();
      const page = el.getBoundingClientRect();
      const style = getComputedStyle(viewport);
      const dock = (el.getRootNode() as ShadowRoot).querySelector<HTMLElement>(".viewer-dock");
      if (!dock) throw new Error("Page bar missing");
      return {
        left: page.left - view.left,
        top: page.top - view.top,
        width: page.width,
        height: page.height,
        viewWidth: viewport.clientWidth,
        viewHeight: viewport.clientHeight,
        padX: Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight),
        padY: Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom),
        dockHeight: dock.offsetHeight,
        dockTop: dock.getBoundingClientRect().top - view.top,
      };
    });
    // Fit leaves the viewport padding, and Fit Page also the page bar, whose height varies. Zoom
    // rounds to the nearest percent, hence the tolerance.
    const fitWidth = (bounds.viewWidth - bounds.padX) / width;
    const room = bounds.viewHeight - bounds.padY - bounds.dockHeight - PAGE_BAR_GAP;
    const fitPage = Math.min(fitWidth, room / height);
    const scale = action === "Fit Page" ? fitPage : fitWidth;
    expect(Math.abs(bounds.width - width * scale)).toBeLessThanOrEqual(width * 0.005 + 1);
    expect(Math.abs(bounds.height - height * scale)).toBeLessThanOrEqual(height * 0.005 + 1);
    expect(bounds.left).toBeGreaterThanOrEqual(0);
    expect(bounds.left + bounds.width).toBeLessThanOrEqual(bounds.viewWidth);
    if (action === "Fit Page") {
      expect(bounds.top).toBeGreaterThanOrEqual(0);
      expect(bounds.top + bounds.height).toBeLessThanOrEqual(bounds.dockTop);
    }
  }).toPass({ timeout: 10_000 });
  await expect(viewer.locator(".page-input")).toHaveValue(String(pageNumber));
}

// Make Fit Page height-limited even before rotating, so a no-op Fit Width cannot pass.
test.use({ viewport: { width: 1360, height: 700 } });

for (const mode of ["single", "continuous"]) {
  test(`fits the current mixed-size PDF page before and after rotation in ${mode} mode (#1261)`, async ({
    page,
  }) => {
    const viewer = await openMixedPdf(page);
    await viewer.locator(`[data-view-mode="${mode}"]`).click();
    await expect(viewer.locator(".page-slot")).toHaveCount(mode === "single" ? 1 : 3);
    if (mode === "single") {
      await viewer.getByRole("button", { name: "Next", exact: true }).click();
    } else {
      // Let scroll detection select page 2 with its top edge initially clipped.
      await viewer.locator('.page-slot[data-page="1"]').evaluate((slot) => {
        slot.closest(".viewport")?.scrollTo({ top: (slot as HTMLElement).offsetTop + 90 });
      });
    }
    await expect(viewer.locator(".page-input")).toHaveValue("2");
    await expectFit(viewer, "Fit Page", 2);
    await expectFit(viewer, "Fit Width", 2);
    await viewer.getByRole("button", { name: "Rotate", exact: true }).click();
    await expectFit(viewer, "Fit Page", 2, true);
    await expectFit(viewer, "Fit Width", 2, true);
  });
}

test("fits the narrow cover after panning across a wider page in continuous mode (#1261)", async ({
  page,
}) => {
  const viewer = await openMixedPdf(page);
  const viewport = viewer.locator(".viewport.view-continuous");
  await expect(viewport.locator(".page-slot")).toHaveCount(3);
  for (const action of ["Fit Page", "Fit Width"] as const) {
    // Page 2 keeps the horizontal scrollbar active even after page 1 fits.
    const left = await viewport.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
      const cover = el.querySelector('.page-slot[data-page="0"]');
      if (!cover) throw new Error("Missing cover");
      return cover.getBoundingClientRect().left - el.getBoundingClientRect().left;
    });
    expect(left).toBeLessThan(0);
    await expect(viewer.locator(".page-input")).toHaveValue("1");
    await expectFit(viewer, action, 1);
  }
});
