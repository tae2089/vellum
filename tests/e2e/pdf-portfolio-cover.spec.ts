import path from "node:path";
import { expect, type Page, test } from "@playwright/test";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
const wide = "W".repeat(90);

async function readCover(page: Page, names: string[]) {
  await page.goto("/");
  return page.evaluate(
    async ({ apiUrl, names }) => {
      const {
        createPdfPortfolio,
        listPdfAttachments,
        PdfWorkerClient,
      }: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
      const bytes = new Uint8Array([65, 66, 67]);
      const pdf = createPdfPortfolio(
        names.map((fileName) => ({ fileName, mimeType: "text/plain", bytes })),
      );
      const attachments = listPdfAttachments(pdf).map(({ fileName }) => fileName);
      const client = new PdfWorkerClient();
      try {
        await client.init(new URL("/vellum-assets/wasm", location.href).href);
        const { pages } = await client.open(pdf, "portfolio.pdf");
        const covers = [];
        for (const { pageIndex, width, height } of pages) {
          const { fullText, spans } = await client.getPageText(pageIndex);
          const pixels = await client.render(pageIndex, width, height, 0);
          let ink = 0;
          let edgeInk = 0;
          for (let i = 0; i < pixels.length; i += 4) {
            if (pixels[i] >= 200) continue;
            ink++;
            if ((i / 4) % width === width - 1) edgeInk++;
          }
          covers.push({
            width,
            height,
            ink,
            edgeInk,
            text: fullText.replace(/\s+/gu, ""),
            lines: spans.map(({ rect, text }) => ({
              text: text.replace(/\s+/gu, ""),
              right: (rect.left + rect.width) * width,
              bottom: (rect.top + rect.height) * height,
            })),
          });
        }
        return { attachments, covers };
      } finally {
        client.dispose();
      }
    },
    { apiUrl, names },
  );
}

async function checkCover(page: Page, names: string[]) {
  const { attachments, covers } = await readCover(page, names);
  expect(attachments).toEqual(names);
  expect(covers[0].text).toContain("VellumPDFPortfolio");
  for (const cover of covers) {
    expect(cover).toMatchObject({ width: 612, height: 792, edgeInk: 0 });
    expect(cover.ink).toBeGreaterThan(0);
    expect(cover.lines.length).toBeGreaterThan(0);
    for (const line of cover.lines) {
      expect(line.right, line.text).toBeLessThanOrEqual(612);
      expect(line.bottom, line.text).toBeLessThanOrEqual(792);
    }
  }

  // Keep each entry on one page, even when its name spans several lines.
  const entries = names.map((name, index) => `${index + 1}.${name}(3B)`);
  for (const entry of entries) {
    expect(covers.filter(({ text }) => text.includes(entry))).toHaveLength(1);
  }
  const suffixes = covers.flatMap(({ lines }) =>
    lines.filter(({ text }) => text.endsWith(".txt(3B)")),
  );
  expect(suffixes).toHaveLength(names.length);
  return covers;
}

test("a short portfolio filename and size stay on a single line (#1137)", async ({ page }) => {
  const covers = await checkCover(page, ["x.txt"]);
  expect(covers).toHaveLength(1);
  expect(covers[0].lines.map(({ text }) => text)).toContain("1.x.txt(3B)");
});

test("a wide portfolio filename wraps without clipping the suffix or size (#1137)", async ({
  page,
}) => {
  const covers = await checkCover(page, [`${wide}_FINAL.txt`]);
  expect(covers).toHaveLength(1);
  expect(covers[0].lines.filter(({ text }) => text.includes("W")).length).toBeGreaterThan(1);
});

test("eighteen wide filenames paginate as complete entries (#1137)", async ({ page }) => {
  const names = Array.from(
    { length: 18 },
    (_, index) => `${wide}_${String(index + 1).padStart(2, "0")}_FINAL.txt`,
  );
  const covers = await checkCover(page, names);
  expect(covers.length).toBeGreaterThan(1);
  for (const cover of covers) expect(cover.text).toContain(".txt(3B)");
});
