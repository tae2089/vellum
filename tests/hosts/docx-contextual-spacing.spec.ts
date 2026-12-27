import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";

function paragraphs(withDefault: boolean) {
  const paragraph = (label: string, style: string) =>
    `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}<w:contextualSpacing/><w:spacing w:before="200" w:after="600"/></w:pPr><w:r><w:t>${label}</w:t></w:r></w:p>`;
  const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
 ${paragraph("A", "")}${paragraph("B", "")}${paragraph("C", withDefault ? "Base" : "")}${paragraph("D", "Other")}</w:body></w:document>`;
  const entries = [{ name: "word/document.xml", data: new TextEncoder().encode(xml) }];
  if (withDefault)
    entries.push({
      name: "word/styles.xml",
      data: new TextEncoder().encode(
        '<w:styles><w:style w:type="paragraph" w:default="1" w:styleId="Base"/><w:style w:type="paragraph" w:styleId="Other"/></w:styles>',
      ),
    });
  return {
    name: "spacing.docx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(buildStoredZip(entries)),
  };
}
for (const withDefault of [true, false])
  test(`DOCX contextual spacing respects implicit styles (default style defined: ${withDefault}) #2424`, async ({
    page: p,
  }, info) => {
    await p.goto("/");
    await p.locator("#file-picker").setInputFiles(paragraphs(withDefault));
    const spans = p.locator(".page-slot .text-layer span");
    await expect(spans).toHaveCount(4);
    const [a, b, c, d] = await spans.evaluateAll((nodes) =>
      nodes.map((el) => el.getBoundingClientRect().top),
    );
    expect(b - a).toBeLessThan(24);
    expect(c - b).toBeCloseTo(b - a, 1);
    expect(d - c).toBeGreaterThan(42);
    if (
      withDefault &&
      process.env.VELLUM_EVIDENCE &&
      ["wc", "wc-chromium"].includes(info.project.name)
    )
      await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2424.png` });
  });
