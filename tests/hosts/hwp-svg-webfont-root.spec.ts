import { expect, type Page, test } from "@playwright/test";

const svg = `<!-- HWP page artwork -->
<svg xmlns="http://www.w3.org/2000/svg" aria-label="A > B" viewBox="0 0 400 250">
  <rect width="400" height="250" fill="#154f83" font-family="Fixture Font"/>
  <text x="200" y="130" font-family="sans-serif" font-size="34" fill="white" text-anchor="middle">HWP Page</text>
</svg>`;

async function supplyWorkerSvg(page: Page, fixture: string): Promise<void> {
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
  }, fixture);
}

async function observeRenderedSvg(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const createObjectURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob) => {
      if (blob instanceof Blob && blob.type.startsWith("image/svg+xml")) {
        void blob.text().then((source) => {
          document.documentElement.dataset.renderedSvg = source;
        });
      }
      return createObjectURL(blob);
    };
  });
}

test("HWP page rasterizes after injecting webfonts into the SVG root #4218", async ({ page }) => {
  await supplyWorkerSvg(page, svg);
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

test("HWP webfont substitution preserves SVG text and metadata #4219", async ({ page }) => {
  const fixture = `<!-- <text font-family="Ghost"/> -->
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 500">
      <rect width="360" height="500" fill="#154f83" font-family="Actual" data-font-family="Meta"/>
      <text x="180" y="238" font-family="sans-serif" font-size="21" fill="white" text-anchor="middle">Text says font-family: Body;</text>
    </svg>`;
  await supplyWorkerSvg(page, fixture);
  await observeRenderedSvg(page);
  const families = ["Actual", "Ghost", "Meta", "Body"];
  await page.route("**/issue-4219/fonts.json", (route) =>
    route.fulfill({
      json: {
        fontList: families.map((family) => ({ id: family, family, file: `${family}.woff2` })),
      },
    }),
  );
  const fetched: string[] = [];
  await page.route("**/issue-4219/*.woff2", (route) => {
    fetched.push(new URL(route.request().url()).pathname.split("/").at(-1) ?? "");
    return route.fulfill({ body: "wOF2", contentType: "font/woff2" });
  });
  await page.goto("/");
  await page.locator("vellum-viewer").evaluate((viewer) => {
    viewer.setAttribute("custom-font-url", "/issue-4219");
  });
  await page.locator("#file-picker").setInputFiles("tests/fixtures/korean-sample.hwp");
  await expect(page.locator(".page-slot canvas").first()).toBeVisible();
  const rendered = page.locator("html");
  await expect(rendered).toHaveAttribute("data-rendered-svg", /@font-face/);
  const result = await rendered.getAttribute("data-rendered-svg");
  expect(result).toContain('<!-- <text font-family="Ghost"/> -->');
  expect(result).toContain('data-font-family="Meta"');
  expect(result).toContain("Text says font-family: Body;");
  expect(fetched).toContain("Actual.woff2");
  expect(fetched.every((file) => file === "Actual.woff2")).toBe(true);
});

test("HWP requests intact SVG family names containing quoted and escaped commas #4096", async ({
  page,
}) => {
  const fixture = String.raw`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 500">
    <style><![CDATA[.sheet {font-family: Sheet\2c  Source, serif;}]]></style>
    <rect width="360" height="200" fill="#154f83" font-family="'Attr, Source', serif"/>
    <rect y="200" width="360" height="150" fill="#154f83" style="font-family:'Inline, Source', serif"/>
    <rect y="350" width="360" height="150" fill="#154f83" class="sheet"/>
  </svg>`;
  await supplyWorkerSvg(page, fixture);
  await observeRenderedSvg(page);
  const sources = ["Attr", "Inline", "Sheet"];
  await page.route("**/issue-4096/fonts.json", (route) =>
    route.fulfill({
      json: {
        fontList: sources.map((source) => ({
          id: `Resolved ${source}`,
          family: `${source} Mapped`,
          file: `${source}.woff2`,
        })),
        matchPatterns: sources.map((source) => ({
          match: `${source}, Source`,
          target: `Resolved ${source}`,
          type: "exact",
        })),
      },
    }),
  );
  const requests = new Set<string>();
  await page.route("**/issue-4096/*.woff2", (route) => {
    requests.add(new URL(route.request().url()).pathname.split("/").at(-1) ?? "");
    return route.fulfill({ body: "wOF2", contentType: "font/woff2" });
  });
  await page.goto("/");
  await page.locator("vellum-viewer").evaluate((viewer) => {
    viewer.setAttribute("custom-font-url", "/issue-4096");
  });
  await page.locator("#file-picker").setInputFiles("tests/fixtures/korean-sample.hwp");
  await expect(page.locator(".page-slot canvas").first()).toBeVisible();
  const rendered = page.locator("html");
  await expect(rendered).toHaveAttribute("data-rendered-svg", /@font-face/);
  const result = await rendered.getAttribute("data-rendered-svg");
  for (const id of sources) {
    expect(result).toContain(`font-family:"${id} Mapped"`);
    expect(result).toContain(`'${id} Mapped', sans-serif`);
  }
  expect([...requests].sort()).toEqual(["Attr.woff2", "Inline.woff2", "Sheet.woff2"]);
});
