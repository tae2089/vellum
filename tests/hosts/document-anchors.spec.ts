import { expect, test } from "@playwright/test";
import { drawingDocument, inlineDrawing, picture } from "./document-drawing";

function paragraph(position: string, wrap: string, text: string, behind = false) {
  const body = inlineDrawing(picture(), '<a:hlinkClick r:id="link"/>', 84, 54)
    .replace(
      "<wp:inline>",
      `<wp:anchor behindDoc="${behind ? 1 : 0}"><wp:positionH relativeFrom="${behind ? "column" : "margin"}">${position}</wp:positionH><wp:${wrap}/>`,
    )
    .replace("</wp:inline>", "</wp:anchor>");
  return `<w:p><w:r>${body}<w:t>${text}</w:t></w:r></w:p>`;
}
test("DOCX anchors respect margin alignment, column offset and text wrapping #2432", async ({
  page: p,
}, info) => {
  await p.goto("/");
  const xml =
    paragraph("<wp:align>right</wp:align>", "wrapSquare", "Square ".repeat(72)) +
    paragraph("<wp:align>center</wp:align>", "wrapTopAndBottom", "Below") +
    paragraph("<wp:posOffset>254000</wp:posOffset>", "wrapNone", "MMMMMMMMMMMMMMMMMMMM", true);
  const rels =
    '<Relationship Id="link" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" TargetMode="External" Target="https://example.org/anchor"/>';
  await p.locator("#file-picker").setInputFiles(await drawingDocument(p, xml, rels));
  const links = p.locator(".link-layer a");
  await expect(links).toHaveCount(3);
  const [right, center, offset] = await links.evaluateAll((els) =>
    els.map((el) => el.getBoundingClientRect().toJSON()),
  );
  const texts = await p
    .locator(".text-layer span")
    .evaluateAll((els) =>
      els.map((el) => ({ ...el.getBoundingClientRect().toJSON(), text: el.textContent ?? "" })),
    );
  const first = texts[0];
  expect(Math.abs(first.y - right.y)).toBeLessThan(4);
  for (const span of texts.filter((t) => t.y < right.bottom))
    expect(span.right).toBeLessThan(right.x);
  expect(Math.abs(center.x + center.width / 2 - (first.x + right.right) / 2)).toBeLessThan(3);
  expect(texts.find((t) => t.text.includes("Below"))?.y).toBeGreaterThanOrEqual(center.bottom);
  const last = texts.at(-1);
  expect(Math.abs(last.y - offset.y)).toBeLessThan(4);
  expect(Math.abs(offset.x - last.x - (20 * offset.width) / 84)).toBeLessThan(2);
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc-chromium")
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2432.png` });
});
