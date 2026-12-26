import { expect, type Locator, type Page, test } from "@playwright/test";
import type { FontManifest } from "../../packages/core/src/index.js";
import type { VellumViewerElement } from "../../packages/ui/src/vellum-viewer.js";
import {
  buildKoreanFontPdf,
  buildKoreanTestFont,
  buildLatinTestFont,
  koreanFontText,
} from "./korean-font-fixture";
import { replaceDocument } from "./replace-document";

const pdf = { name: "korean.pdf", mimeType: "application/pdf", buffer: buildKoreanFontPdf() };
const fontDirectory = "/pdf-fonts/available";
const manifest: FontManifest = {
  fontList: [{ id: "korean", family: "Vellum Sample", file: "sample.ttf" }],
  matchPatterns: [{ match: "HYSMyeongJo*", target: "korean", type: "wildcard" }],
  fallback: "korean",
};
const latinOnly: FontManifest = {
  fontList: [{ id: "latin", family: "Vellum Latin", file: "latin.ttf" }],
  matchPatterns: [{ match: "HYSMyeongJo*", target: "latin", type: "wildcard" }],
};
const warning = {
  ko: "PDF 글꼴 “HYSMyeongJo-Medium”의 대체 글꼴을 찾지 못해 일부 글자가 표시되지 않을 수 있습니다.",
  en: "No substitute is available for the PDF font “HYSMyeongJo-Medium”. Some text may be missing.",
};

async function serveFonts(page: Page, catalog: FontManifest = manifest) {
  const requests: string[] = [];
  const font = buildKoreanTestFont();
  await page.context().route("**/pdf-fonts/**", (route) => {
    const { pathname } = new URL(route.request().url());
    requests.push(pathname);
    if (pathname === "/pdf-fonts/legacy/fonts.json") {
      // A synthetic font with only the legacy manifest family label, no commercial font data.
      return route.fulfill({ json: { fontList: [{ id: "AppleGothic", file: "sample.ttf" }] } });
    }
    if (pathname.endsWith("/fonts.json") && !pathname.includes("/missing-manifest/")) {
      return route.fulfill({ json: catalog });
    }
    if (pathname === `${fontDirectory}/latin.ttf`) {
      return route.fulfill({ contentType: "font/ttf", body: buildLatinTestFont() });
    }
    if (pathname === `${fontDirectory}/sample.ttf` || pathname === "/pdf-fonts/legacy/sample.ttf") {
      return route.fulfill({ contentType: "font/ttf", body: font });
    }
    return route.fulfill({ status: 404, body: "" });
  });
  return requests;
}

async function configure(
  viewer: Locator,
  options: { customFontUrl?: string; locale?: "ko" | "en" },
) {
  await viewer.evaluate(async (element, settings) => {
    const host = element as VellumViewerElement;
    Object.assign(host, settings);
    await host.updateComplete;
  }, options);
}

async function expectDocument(viewer: Locator, substituted: boolean) {
  const details = await viewer.evaluate(async (element) => {
    const engine = (element as VellumViewerElement).getEngine();
    const doc = engine.getState().document;
    return {
      pages: doc?.pageCount,
      warnings: doc?.warnings ?? [],
      text: (await engine.getPageText(0)).fullText,
    };
  });
  expect(details).toEqual({
    pages: 1,
    warnings: substituted ? [] : [warning.en],
    text: koreanFontText,
  });

  // The Latin ink is a positive control. A blank or transparent canvas must not
  // satisfy the missing-Hangul case while the Worker is still rendering.
  const canvas = viewer.locator('.page-slot[data-page="0"] canvas');
  await expect(canvas).toBeVisible();
  await expect
    .poll(
      () =>
        canvas.evaluate((canvas: HTMLCanvasElement) => {
          const ctx = canvas.getContext("2d");
          if (!ctx || !canvas.width || !canvas.height) return null;
          const sx = canvas.width / 600;
          const sy = canvas.height / 240;
          const darkPixels = (left: number, width: number) => {
            const { data } = ctx.getImageData(left * sx, 80 * sy, width * sx, 86 * sy);
            let count = 0;
            for (let i = 0; i < data.length; i += 4) {
              if (data[i] < 145 && data[i + 3] > 200) count++;
            }
            return count / (sx * sy);
          };
          const painted = (x: number) => {
            const count = darkPixels(x, 72);
            if (count === 0) return false;
            return count > 400 ? true : "partial";
          };
          return { han: painted(80), geul: painted(152), latin: darkPixels(224, 326) > 400 };
        }),
      { timeout: 15_000 },
    )
    .toEqual({ han: substituted, geul: substituted, latin: true });
  if (substituted) await expect(viewer.getByTestId("document-warnings-banner")).toHaveCount(0);
}

test("a missing PDF face is named before expanding the localized warning (#1150)", async ({
  page,
}) => {
  const requests = await serveFonts(page);
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await configure(viewer, { locale: "ko" });
  await replaceDocument(viewer, pdf);
  await expectDocument(viewer, false);
  expect(requests).toEqual([]);
  const banner = viewer.getByTestId("document-warnings-banner");
  const preview = banner.getByTestId("pdf-font-warning");
  const toggle = banner.getByTestId("document-warnings-toggle");
  await expect(banner).toHaveRole("status");
  await expect(banner).toContainText("문서 변환 경고 (1)");
  await expect(preview).toHaveText(warning.ko);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await banner.getByRole("button", { name: "자세히 보기" }).press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(preview).toHaveCount(0);
  await expect(banner.getByRole("listitem")).toHaveText([warning.ko]);
  await configure(viewer, { locale: "en" });
  await expect(banner).toContainText("Document warnings (1)");
  await expect(banner.getByRole("listitem")).toHaveText([warning.en]);
  await banner.getByRole("button", { name: "Hide details" }).press("Space");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(preview).toHaveText(warning.en);
  await expect(banner.getByRole("listitem")).toHaveCount(0);
  await banner.getByRole("button", { name: "Close" }).click();
  await expect(banner).toHaveCount(0);
  await expectDocument(viewer, false);
});

test("the viewer substitutes the requested Korean face only on reopen and clears it on the next load (#1150)", async ({
  page,
}) => {
  const requests = await serveFonts(page);
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await configure(viewer, { locale: "en", customFontUrl: "/pdf-fonts/missing-manifest" });
  await replaceDocument(viewer, pdf);
  await expectDocument(viewer, false);
  await expect(viewer.getByTestId("pdf-font-warning")).toHaveText(warning.en);
  expect(requests).toEqual(["/pdf-fonts/missing-manifest/fonts.json"]);
  await viewer.getByTestId("document-warnings-dismiss").click();

  // Resolve a relative directory from the host app, not from the Worker script.
  await configure(viewer, { customFontUrl: "pdf-fonts/available" });
  await expectDocument(viewer, false);
  await replaceDocument(viewer, pdf);
  await expectDocument(viewer, true);
  expect(requests).toContain(`${fontDirectory}/fonts.json`);
  expect(requests).toContain(`${fontDirectory}/sample.ttf`);

  await configure(viewer, { customFontUrl: "" });
  await expectDocument(viewer, true);
  await replaceDocument(viewer, pdf);
  await expectDocument(viewer, false);
  await expect(viewer.getByTestId("pdf-font-warning")).toHaveText(warning.en);
});

test("two PDF workers with the same font family keep successful and 404 lookups separate (#1150)", async ({
  page,
}) => {
  const requests = await serveFonts(page);
  await page.setViewportSize({ width: 1700, height: 860 });
  await page.goto("/?diagnostics=1");
  const left = page.locator('section[data-locale="ko"] vellum-viewer');
  const right = page.locator('section[data-locale="en"] vellum-viewer');
  await configure(left, { customFontUrl: fontDirectory });
  await configure(right, { customFontUrl: "/pdf-fonts/missing-ttf" });
  await Promise.all([replaceDocument(left, pdf), replaceDocument(right, pdf)]);
  await Promise.all([expectDocument(left, true), expectDocument(right, false)]);
  await expect(right.getByTestId("pdf-font-warning")).toHaveText(warning.en);
  expect(requests).toContain(`${fontDirectory}/sample.ttf`);
  expect(requests).toContain("/pdf-fonts/missing-ttf/sample.ttf");
});

test("a manifest with just one known Korean face substitutes unembedded Hangul (#1150)", async ({
  page,
}) => {
  const requests = await serveFonts(page);
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await viewer.evaluate((host) => host.setAttribute("custom-font-url", "/pdf-fonts/legacy"));
  await replaceDocument(viewer, pdf);
  await expectDocument(viewer, true);
  expect(requests).toEqual(["/pdf-fonts/legacy/fonts.json", "/pdf-fonts/legacy/sample.ttf"]);
});

test("a Latin-only match leaves both Hangul cells blank and names the missing face (#1150)", async ({
  page,
}) => {
  const requests = await serveFonts(page, latinOnly);
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await configure(viewer, { customFontUrl: fontDirectory, locale: "ko" });
  await replaceDocument(viewer, pdf);
  expect(requests).toContain(`${fontDirectory}/latin.ttf`);
  await expectDocument(viewer, false);
  await expect(viewer.getByTestId("pdf-font-warning")).toHaveText(warning.ko);
});

test("a Korean fallback paints both Hangul cells when the first match only covers Latin (#1150)", async ({
  page,
}) => {
  const requests = await serveFonts(page, {
    fontList: [...latinOnly.fontList, ...manifest.fontList],
    matchPatterns: latinOnly.matchPatterns,
    fallback: "korean",
  });
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await configure(viewer, { customFontUrl: fontDirectory });
  await replaceDocument(viewer, pdf);
  expect(requests).toContain(`${fontDirectory}/latin.ttf`);
  expect(requests).toContain(`${fontDirectory}/sample.ttf`);
  await expectDocument(viewer, true);
});

test("a ranged PDF load uses the configured font and preserves its text (#1150)", async ({
  page,
}) => {
  const requests = await serveFonts(page);
  await page.goto("/");
  const url = new URL("/korean-font.pdf", page.url()).href;
  const headers = {
    "content-type": "application/pdf",
    "accept-ranges": "bytes",
    etag: '"font-sample"',
  };
  const bytes = pdf.buffer;
  let ranges = 0;
  await page.context().route(url, (route) => {
    const request = route.request();
    if (request.method() === "HEAD") {
      return route.fulfill({ headers: { ...headers, "content-length": String(bytes.length) } });
    }
    const range = request.headers().range?.match(/^bytes=(\d+)-(\d+)$/);
    if (!range) return route.fulfill({ headers, body: bytes });
    const start = Number(range[1]);
    const end = Math.min(Number(range[2]), bytes.length - 1);
    ranges++;
    return route.fulfill({
      status: 206,
      headers: { ...headers, "content-range": `bytes ${start}-${end}/${bytes.length}` },
      body: bytes.subarray(start, end + 1),
    });
  });
  const viewer = page.locator("vellum-viewer");
  await configure(viewer, { customFontUrl: fontDirectory });
  await viewer.evaluate(
    (element, source) =>
      (element as VellumViewerElement).loadDocument(source, {
        enableProgressiveStreaming: true,
        rangeChunkSize: 4096,
      }),
    url,
  );
  await expectDocument(viewer, true);
  expect(ranges).toBeGreaterThan(0);
  expect(requests).toContain(`${fontDirectory}/sample.ttf`);
});
