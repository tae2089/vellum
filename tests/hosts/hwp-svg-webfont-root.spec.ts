import { expect, test } from "@playwright/test";

const svg = `<!-- HWP page artwork -->
<svg xmlns="http://www.w3.org/2000/svg" aria-label="A > B" viewBox="0 0 400 250">
  <rect width="400" height="250" fill="#154f83" font-family="Fixture Font"/>
  <text x="200" y="130" font-family="sans-serif" font-size="34" fill="white" text-anchor="middle">HWP Page</text>
</svg>`;

test("HWP page rasterizes after injecting webfonts into the SVG root #4218", async ({ page }) => {
  await page.addInitScript((fixtureSvg) => {
    // Supply the authored SVG at the worker boundary before the real adapter renders it.
    window.Worker = class extends window.Worker {
      constructor(url: URL | string, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener("message", (event) => {
          if (event.data?.type === "renderSvg") event.data.svg = fixtureSvg;
        });
      }
    };
  }, svg);
  await page.route("**/issue-4218/fonts.json", (route) =>
    route.fulfill({
      json: {
        fontList: [{ id: "Fixture", family: "Fixture Font", file: "fixture.woff2" }],
      },
    }),
  );
  // Only the rectangle declares this family, so rasterization exercises the
  // style insertion without needing to decode or display a font fixture.
  await page.route("**/issue-4218/fixture.woff2", (route) =>
    route.fulfill({ body: "wOF2", contentType: "font/woff2" }),
  );
  await page.goto("/");
  await page.locator("vellum-viewer").evaluate((viewer) => {
    viewer.setAttribute("custom-font-url", "/issue-4218");
  });
  const fontResponse = page.waitForResponse("**/issue-4218/fixture.woff2");
  await page.locator("#file-picker").setInputFiles("tests/fixtures/korean-sample.hwp");
  expect((await fontResponse).ok()).toBe(true);

  const canvas = page.locator(".page-slot canvas").first();
  await expect(canvas).toBeVisible();
  await expect
    .poll(() =>
      canvas.evaluate((element: HTMLCanvasElement) => {
        const context = element.getContext("2d");
        const x = Math.floor(element.width / 2);
        const y = Math.floor(element.height * 0.4);
        return context ? Array.from(context.getImageData(x, y, 1, 1).data) : [];
      }),
    )
    .toEqual([21, 79, 131, 255]);
});
