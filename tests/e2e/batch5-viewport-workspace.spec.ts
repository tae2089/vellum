import path from "node:path";
import { expect, test } from "@playwright/test";

const PDF_FIXTURE = path.resolve(process.cwd(), "tests/fixtures/korean-sample.pdf");

function buildMinimalPdf(pageCount: number): Buffer {
  const objects: string[] = [];
  const addObj = (body: string): number => {
    objects.push(body);
    return objects.length;
  };
  const catalogId = addObj("");
  const pagesId = addObj("");
  const fontId = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const pageIds: number[] = [];

  for (let i = 1; i <= pageCount; i++) {
    const stream = `BT /F1 18 Tf 56 720 Td (Batch5 Page ${i}) Tj ET`;
    const contentId = addObj(
      `<< /Length ${Buffer.byteLength(stream, "ascii")} >>\nstream\n${stream}\nendstream`,
    );
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    pageIds.push(pageId);
  }
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] =
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageCount} >>`;

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(pdf, "ascii"));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf, "ascii");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, "ascii");
}

test("#287/#288/#289/#307: virtualized 120-page scroll, spacer jump, thumbnails, and facing mode", async ({
  page,
}) => {
  const pdfBuffer = buildMinimalPdf(120);
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();

  await viewer.locator("#file-picker").setInputFiles({
    name: "batch5-120p.pdf",
    mimeType: "application/pdf",
    buffer: pdfBuffer,
  });
  await expect(viewer.locator("text=/ 120")).toBeVisible({ timeout: 20_000 });

  // #287: Jump to page 40, scroll down 1500px, ensure scroll stops instead of running away to 120.
  await viewer.evaluate((el) => {
    (el as unknown as { goToPage(p: number): void }).goToPage(40);
  });
  await expect
    .poll(() =>
      viewer.evaluate(
        (el) =>
          (el as unknown as { getEngine(): { getState(): { currentPage: number } } })
            .getEngine()
            .getState().currentPage,
      ),
    )
    .toBe(40);

  await viewer.evaluate((el) => {
    const vp = el.shadowRoot?.querySelector<HTMLElement>(".viewport");
    if (vp) vp.scrollTop += 1500;
  });
  await page.waitForTimeout(400);
  const pageAfterScroll = await viewer.evaluate(
    (el) =>
      (el as unknown as { getEngine(): { getState(): { currentPage: number } } })
        .getEngine()
        .getState().currentPage,
  );
  expect(pageAfterScroll).toBeGreaterThanOrEqual(40);
  expect(pageAfterScroll).toBeLessThan(70);

  // #288: Far jump directly into virtual spacer (approx page 90).
  await viewer.evaluate((el) => {
    const vp = el.shadowRoot?.querySelector<HTMLElement>(".viewport");
    if (vp) vp.scrollTop = Math.round(vp.scrollHeight * 0.75);
  });
  await expect
    .poll(
      () =>
        viewer.evaluate(
          (el) =>
            (el as unknown as { getEngine(): { getState(): { currentPage: number } } })
              .getEngine()
              .getState().currentPage,
        ),
      { timeout: 5_000 },
    )
    .toBeGreaterThan(75);
  const slotCountAfterJump = await viewer.evaluate(
    (el) => el.shadowRoot?.querySelectorAll(".page-slot").length ?? 0,
  );
  expect(slotCountAfterJump).toBeGreaterThan(0);

  // #289: Scroll thumbnail sidebar independently to middle and check thumbnail tags.
  await viewer.evaluate((el) => {
    const sc = el.shadowRoot?.querySelector<HTMLElement>(".sidebar-content");
    if (sc) {
      sc.scrollTop = Math.round(sc.scrollHeight * 0.5);
      sc.dispatchEvent(new Event("scroll"));
    }
  });
  await expect
    .poll(
      () =>
        viewer.evaluate((el) => {
          const thumbs = Array.from(el.shadowRoot?.querySelectorAll(".thumb-item") ?? []);
          return thumbs.some(
            (t) =>
              Number((t as HTMLElement).dataset.thumbPage) >= 50 &&
              Number((t as HTMLElement).dataset.thumbPage) <= 70,
          );
        }),
      { timeout: 5_000 },
    )
    .toBe(true);

  await viewer.evaluate((el) => {
    (el as unknown as { goToPage(p: number): void }).goToPage(120);
  });
  await expect
    .poll(
      () =>
        viewer.evaluate((el) => {
          const canvas = el.shadowRoot?.querySelector<HTMLCanvasElement>(
            '.thumb-canvas[data-page="119"]',
          );
          return canvas?.dataset.renderedPage ?? "";
        }),
      { timeout: 10_000 },
    )
    .toBe("119");
  await expect(viewer.locator('.thumb-canvas[data-page="119"]')).toBeInViewport();

  // #307: Switch to facing (2-up) mode and scroll through document from start toward end.
  await viewer.locator("select.view-mode-select").selectOption("facing");
  await viewer.evaluate((el) => {
    (el as unknown as { goToPage(p: number): void }).goToPage(1);
  });
  await page.waitForTimeout(200);
  await viewer.evaluate((el) => {
    const vp = el.shadowRoot?.querySelector<HTMLElement>(".viewport");
    if (vp) vp.scrollTop = Math.round(vp.scrollHeight * 0.85);
  });
  await expect
    .poll(
      () =>
        viewer.evaluate(
          (el) =>
            (el as unknown as { getEngine(): { getState(): { currentPage: number } } })
              .getEngine()
              .getState().currentPage,
        ),
      { timeout: 5_000 },
    )
    .toBeGreaterThan(70);
  const facingSlots = await viewer.evaluate(
    (el) => el.shadowRoot?.querySelectorAll(".page-slot").length ?? 0,
  );
  expect(facingSlots).toBeGreaterThan(0);
});

test("#306: loadDocument called immediately after DOM append succeeds and clearing src closes", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForFunction(() => Boolean(customElements.get("vellum-viewer")));
  const pdfBytes = Array.from(buildMinimalPdf(2));

  const pageCount = await page.evaluate(async (bytes) => {
    const root = document.getElementById("root");
    if (!root) return 0;
    root.innerHTML = "";
    const viewer = document.createElement("vellum-viewer") as HTMLElement & {
      loadDocument(src: File): Promise<void>;
      getEngine(): { getState(): { document: { pageCount: number } | null } };
      src: string;
    };
    viewer.setAttribute("assets-path", "/vellum-assets");
    root.appendChild(viewer);
    const file = new File([new Uint8Array(bytes)], "immediate.pdf", { type: "application/pdf" });
    await viewer.loadDocument(file);
    return viewer.getEngine().getState().document?.pageCount ?? 0;
  }, pdfBytes);
  expect(pageCount).toBe(2);

  // Clearing a previously non-empty src still closes the document.
  await page.evaluate(async () => {
    const viewer = document.querySelector("vellum-viewer") as HTMLElement & {
      src: string;
      updateComplete: Promise<boolean>;
    };
    viewer.src = "/samples/korean-sample.pdf";
    await viewer.updateComplete;
    viewer.src = "";
    await viewer.updateComplete;
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const viewer = document.querySelector("vellum-viewer") as HTMLElement & {
          getEngine(): { getState(): { document: unknown } };
        };
        return viewer.getEngine().getState().document === null;
      }),
    )
    .toBe(true);
  await expect(page.locator("vellum-viewer .empty-state")).toBeVisible();
});

test("#311: workspace clears file-loaded tab on + Tab and restores it when switching back", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForFunction(() => Boolean(customElements.get("vellum-workspace")));
  await page.evaluate(() => {
    const root = document.getElementById("root");
    if (!root) return;
    root.innerHTML = "";
    const ws = document.createElement("vellum-workspace");
    ws.style.width = "100vw";
    ws.style.height = "100vh";
    ws.setAttribute("assets-path", "/vellum-assets");
    root.appendChild(ws);
  });

  const ws = page.locator("vellum-workspace");
  const primary = ws.locator('vellum-viewer[data-pane="primary"]');
  await primary.locator("#file-picker").setInputFiles(PDF_FIXTURE);
  await expect(primary.locator(".page-slot").first()).toBeVisible({ timeout: 15_000 });

  // Open new empty tab -> previous file-loaded document must clear.
  await ws.locator('button[data-action="add-tab"]').click();
  await expect(primary.locator(".empty-state")).toBeVisible({ timeout: 10_000 });

  // Switch back to tab-1 -> previous file-loaded document must restore.
  await ws.locator('.tab-bar [data-tab-id="tab-1"]').click();
  await expect(primary.locator(".page-slot").first()).toBeVisible({ timeout: 15_000 });
  await expect(primary.locator('.page-slot[data-page="0"] .text-layer')).toContainText(
    "Vellum 한글",
  );
  expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);
});
