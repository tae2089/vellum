import path from "node:path";
import { expect, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { mountDownloadNames, probeDispositionNames } from "./download-names-fixture";
import { buildVersionPdf } from "./range-version-fixture";

test("attachment badges and downloads keep distinct, sanitized extensions (#1372)", async ({
  page,
}) => {
  await page.goto("/");
  const { panel, downloads } = await mountDownloadNames(page);
  const shortened = `${"a".repeat(115)}…`;
  const expected = ["short.pdf", `${shortened}.pdf`, `${shortened}.csv`, "Team Notes.PdF"];
  const rows = panel.getByRole("listitem");
  await expect(rows).toHaveCount(expected.length);
  for (const [index, fullName] of expected.entries()) {
    const row = rows.nth(index);
    await expect(row.locator(".att-sub")).toContainText("application/octet-stream");
    const suffix = fullName.slice(-4).toLowerCase();
    await expect(row.locator(".att-name")).toHaveAttribute("title", fullName);
    await expect(row.locator(".att-base")).toHaveText(fullName.slice(0, -4));
    const badge = row.locator(".att-ext");
    await expect(badge).toHaveText(suffix);
    await expect(badge).toHaveAttribute("data-ext", suffix);
    await expect(badge).toBeInViewport();
    const clipped = await badge.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const name = element.closest(".att-name")?.getBoundingClientRect();
      return !name || bounds.left < name.left - 1 || bounds.right > name.right + 1;
    });
    expect(clipped).toBe(false);
    const button = row.locator('[data-action="download"]');
    await expect(button).toHaveAccessibleName(`Download ${fullName}`);
    await button.click();
    expect(await downloads()).toEqual(expected.slice(0, index + 1));
  }
});

for (const ranged of [false, true]) {
  test(`URL filenames preserve spaces, escaped quotes and filename* via ${ranged ? "206" : "200"} (#1446)`, async ({
    page,
  }) => {
    await page.goto("/");
    const results = await probeDispositionNames(page, ranged);
    expect(results.map(({ fileName }) => fileName)).toEqual([
      "My Report.pdf",
      'a;b "quote".pdf',
      "보고서 1.pdf",
      "safe.pdf",
      "safe.pdf",
    ]);
    for (const { requests } of results) {
      expect(requests).toEqual(ranged ? ["HEAD", "206", "206"] : ["GET"]);
    }
  });
}

test("#4192 saving a URL PDF uses the valid fallback filename", async ({ page }) => {
  await page.goto("/");
  const url = new URL("/unsafe-extended-name.pdf", page.url()).href;
  await page.route(url, (route) =>
    route.fulfill({
      headers: {
        "content-type": "application/pdf",
        "content-disposition": "attachment; filename=safe.pdf; filename*=UTF-8''%FF.pdf",
      },
      body: buildVersionPdf("A"),
    }),
  );
  const viewer = page.locator("vellum-viewer");
  await viewer.evaluate(
    (el, url) => (el as VellumViewerElement).loadDocument(url, { enableRangeStreaming: false }),
    url,
  );
  await expect(viewer.locator(".text-layer").first()).toContainText("Project plan");

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    viewer.locator('button[data-action="save-pdf"]').click(),
  ]);
  try {
    expect(download.suggestedFilename()).toBe("safe-edited.pdf");
    expect(await download.failure()).toBeNull();
  } finally {
    await download.delete();
  }
});

for (const ranged of [false, true]) {
  test(`progressive PDF loading honors the header and explicit host name (ranges: ${ranged}, #1446)`, async ({
    page,
  }) => {
    await page.goto("/");
    const pdf = buildVersionPdf("A");
    const url = new URL("/report.pdf?version=2", page.url()).href;
    const disposition = String.raw`attachment; filename="My; \"Final\" Report.pdf"`;
    const responses: number[] = [];
    await page.route(url, (route) => {
      const request = route.request();
      const headers = {
        "content-type": "application/pdf",
        etag: '"A"',
        "content-disposition": disposition,
      };
      if (request.method() === "HEAD") {
        return route.fulfill({
          headers: {
            ...headers,
            "content-length": String(pdf.length),
            "accept-ranges": ranged ? "bytes" : "none",
          },
        });
      }
      const range = request.headers().range?.match(/^bytes=(\d+)-(\d+)$/);
      if (!range) {
        responses.push(200);
        return route.fulfill({ headers, body: pdf });
      }
      const start = Number(range[1]);
      const end = Number(range[2]);
      responses.push(206);
      return route.fulfill({
        status: 206,
        headers: { ...headers, "content-range": `bytes ${start}-${end}/${pdf.length}` },
        body: pdf.subarray(start, end + 1),
      });
    });
    const names = await page.evaluate(
      async ({ api, url }) => {
        const {
          VellumEngine,
          PdfWasmDocumentAdapter,
        }: typeof import("../../packages/core/src/index.js") = await import(api);
        const engine = new VellumEngine({ assetsPath: "/vellum-assets" });
        const adapter = new PdfWasmDocumentAdapter();
        try {
          const first = await engine.load(url, {
            enableProgressiveStreaming: true,
            rangeChunkSize: 4096,
          });
          const second = await adapter.loadProgressive(url, {
            fileName: "Host.pdf",
            chunkSize: 4096,
            assetsPath: "/vellum-assets",
          });
          return [first.title, second.title];
        } finally {
          engine.dispose();
          adapter.dispose();
        }
      },
      { url, api: `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}` },
    );
    expect(names).toEqual(['My; "Final" Report.pdf', "Host.pdf"]);
    expect([...new Set(responses)]).toEqual([ranged ? 206 : 200]);
  });
}
