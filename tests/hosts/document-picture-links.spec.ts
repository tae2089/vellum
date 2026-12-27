import { expect, test } from "@playwright/test";
import { drawingDocument, inlineDrawing, picture } from "./document-drawing";

test("DOCX docPr and hyperlink picture links dispatch their own destinations #2431", async ({
  page: p,
}, info) => {
  await p.goto("/");
  const image = inlineDrawing(picture());
  const clicked = inlineDrawing(picture(), '<a:hlinkClick r:id="a"/>');
  const xml = `<w:p><w:r>${clicked}</w:r></w:p><w:p><w:r><w:t>prefix</w:t></w:r><w:hyperlink r:id="b"><w:r>${image}</w:r></w:hyperlink></w:p><w:p><w:hyperlink r:id="c"><w:r>${image}</w:r></w:hyperlink></w:p>`;
  const urls = ["https://example.org/first", "https://example.org/second", "file:///private"];
  const rels = urls
    .map(
      (url, i) =>
        `<Relationship Id="${"abc"[i]}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" TargetMode="External" Target="${url}"/>`,
    )
    .join("");
  await p.locator("#file-picker").setInputFiles(await drawingDocument(p, xml, rels));
  await expect(p.locator(".link-layer a")).toHaveCount(2);
  for (const uri of urls.slice(0, 2)) {
    const link = p.locator(`.link-layer a[href="${uri}"]`);
    const box = await link.boundingBox();
    expect(box?.height).toBeGreaterThan(45);
    const event = await p.evaluateHandle(() => ({
      clicked: new Promise<string>((resolve) =>
        window.addEventListener(
          "vellum-external-link",
          (e) => {
            e.preventDefault();
            resolve((e as CustomEvent).detail.uri);
          },
          { once: true, capture: true },
        ),
      ),
    }));
    await link.click();
    expect(await event.evaluate(({ clicked }) => clicked)).toBe(uri);
  }
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc-chromium")
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2431.png` });
});
