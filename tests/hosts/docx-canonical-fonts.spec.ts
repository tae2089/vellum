import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { DEFAULT_KOREAN_FONT_PATTERNS } from "../../packages/core/src/fonts/font-manifest.js";

const lines = ["한글글꼴가나다", "한글글꼴아자차"];

test("DOCX draws canonical Korean font names with the same manifest fallback #4221", async ({
  page,
}) => {
  await page.addInitScript((samples) => {
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      if (text === samples[0]) document.documentElement.dataset.fontNfc = this.font;
      if (text === samples[1]) document.documentElement.dataset.fontNfd = this.font;
      return fillText.call(this, text, x, y, maxWidth);
    };
  }, lines);
  await page.route("**/canonical-fonts/fonts.json", (route) =>
    route.fulfill({
      json: {
        fontList: [
          { id: "NotoSerifKR", family: "Loaded Korean Serif", file: "serif.woff2" },
          { id: "NotoSansKR", family: "Loaded Korean Sans", file: "sans.woff2" },
        ],
        matchPatterns: DEFAULT_KOREAN_FONT_PATTERNS,
      },
    }),
  );
  await page.route("**/canonical-fonts/*.woff2", (route) =>
    route.fulfill({ body: Buffer.from([1, 2, 3, 4]) }),
  );
  const body = lines
    .map((text, index) => {
      const family = "바탕".normalize(index === 0 ? "NFC" : "NFD");
      return `<w:p><w:r><w:rPr><w:rFonts w:ascii="${family}" w:eastAsia="${family}"/><w:sz w:val="48"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
    })
    .join("");
  const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
  const buffer = Buffer.from(
    buildStoredZip([{ name: "word/document.xml", data: new TextEncoder().encode(xml) }]),
  );
  await page.goto("/");
  await page.locator("vellum-viewer").evaluate((viewer) => {
    viewer.setAttribute("custom-font-url", "/canonical-fonts");
  });
  await page.locator("#file-picker").setInputFiles({
    name: "canonical-fonts.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer,
  });
  await expect(page.locator("html")).toHaveAttribute("data-font-nfc", /Loaded Korean Serif/);
  await expect(page.locator("html")).toHaveAttribute("data-font-nfd", /Loaded Korean Serif/);
});
