import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { DEFAULT_KOREAN_FONT_PATTERNS } from "../../packages/core/src/fonts/font-manifest.js";

const lines = ["한글글꼴가나다", "한글글꼴아자차", "한글글꼴하나둘"];
const serif = "Loaded Korean Serif";
const sans = "Loaded Korean Sans";
const cases = [
  {
    title: "draws canonical Korean font names with the same manifest fallback #4221",
    matchPatterns: DEFAULT_KOREAN_FONT_PATTERNS,
    families: ["바탕", "바탕".normalize("NFD")],
    expected: [serif, serif],
  },
  {
    title: "counts Unicode code points in font wildcards #4222",
    matchPatterns: [{ match: "A?B", target: "NotoSerifKR" }],
    families: ["A한B", "A𠀀B", "A𠀀한B"],
    expected: [serif, serif, "A𠀀한B"],
  },
  {
    title: "uses the serif fallback for Hamchorom Batang and sans for Dotum #4223",
    matchPatterns: DEFAULT_KOREAN_FONT_PATTERNS,
    families: ["함초롬바탕", "HCR Batang", "함초롬돋움"],
    expected: [serif, serif, sans],
  },
];

for (const { title, matchPatterns, families, expected } of cases) {
  test(`DOCX ${title}`, async ({ page }) => {
    await page.addInitScript((samples) => {
      const fillText = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
        const sample = samples.indexOf(text);
        if (sample !== -1) {
          document.documentElement.setAttribute(`data-sample-font-${sample}`, this.font);
        }
        return fillText.call(this, text, x, y, maxWidth);
      };
    }, lines);
    await page.route("**/matching-fonts/fonts.json", (route) =>
      route.fulfill({
        json: {
          fontList: [
            { id: "NotoSerifKR", family: serif, file: "serif.woff2" },
            { id: "NotoSansKR", family: sans, file: "sans.woff2" },
          ],
          matchPatterns,
        },
      }),
    );
    await page.route("**/matching-fonts/*.woff2", (route) =>
      route.fulfill({ body: Buffer.from([1, 2, 3, 4]) }),
    );
    const body = families
      .map(
        (family, index) =>
          `<w:p><w:r><w:rPr><w:rFonts w:ascii="${family}" w:eastAsia="${family}"/><w:sz w:val="48"/></w:rPr><w:t>${lines[index]}</w:t></w:r></w:p>`,
      )
      .join("");
    const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
    const buffer = Buffer.from(
      buildStoredZip([{ name: "word/document.xml", data: new TextEncoder().encode(xml) }]),
    );
    await page.goto("/");
    await page.locator("vellum-viewer").evaluate((viewer) => {
      viewer.setAttribute("custom-font-url", "/matching-fonts");
    });
    await page.locator("#file-picker").setInputFiles({
      name: "matching-fonts.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer,
    });
    for (const [sample, name] of expected.entries()) {
      await expect(page.locator("html")).toHaveAttribute(
        `data-sample-font-${sample}`,
        new RegExp(name),
      );
    }
  });
}
