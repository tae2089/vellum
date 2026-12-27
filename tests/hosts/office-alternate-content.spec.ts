import { expect, type Page, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "./edit-fixture";

function workbook(format: "docx" | "pptx", variant: "unsupported" | "fallback" | "choice") {
  const pptx = format === "pptx";
  const text = (value: string) =>
    pptx
      ? `<a:r><a:rPr sz="3600"/><a:t>${value}</a:t></a:r>`
      : `<w:r><w:rPr><w:sz w:val="50"/></w:rPr><w:t>${value}</w:t></w:r>`;
  const choice = text("Unsupported choice");
  const fallback = text("Fallback");
  const content =
    variant === "unsupported"
      ? `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:xyz="urn:missing"><mc:Choice Requires="xyz">${choice}</mc:Choice><mc:Fallback>${fallback}</mc:Fallback></mc:AlternateContent>`
      : variant === "fallback"
        ? fallback
        : choice;
  const files: Record<string, string> = pptx
    ? {
        "ppt/presentation.xml":
          '<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>',
        "ppt/_rels/presentation.xml.rels":
          '<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/></Relationships>',
        "ppt/slides/slide1.xml": `<p:sld><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="508000" y="508000"/><a:ext cx="8128000" cy="1905000"/></a:xfrm></p:spPr><p:txBody><a:p>${content}</a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
      }
    : { "word/document.xml": `<w:document><w:body><w:p>${content}</w:p></w:body></w:document>` };
  const buffer = Buffer.from(
    buildStoredZip(
      Object.entries(files).map(([name, xml]) => ({ name, data: new TextEncoder().encode(xml) })),
    ),
  );
  const mimeType = pptx
    ? "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  return { name: `selection.${format}`, mimeType, buffer };
}
async function render(p: Page, file: ReturnType<typeof workbook>) {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles(file);
  await expect(button(p, "Page 1")).toBeVisible();
  const canvas = p.locator(".viewport canvas").first();
  await expect
    .poll(() =>
      canvas.evaluate(
        (c: HTMLCanvasElement) =>
          c.width > 0 && c.height > 0 && c.getContext("2d")?.getImageData(4, 4, 1, 1).data[3],
      ),
    )
    .toBe(255);
  // Firefox may clip the top of an element screenshot inside the scroll pane.
  // Compare the actual rendered page instead of the visible viewport.
  return canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL());
}
for (const format of ["docx", "pptx"] as const) {
  test(`${format} displays fallback instead of unsupported AlternateContent #2410`, async ({
    page: p,
  }, info) => {
    const choice = await render(p, workbook(format, "choice"));
    const fallback = await render(p, workbook(format, "fallback"));
    expect(choice === fallback).toBe(false);
    const actual = await render(p, workbook(format, "unsupported"));
    if (process.env.VELLUM_EVIDENCE && info.project.name === "wc")
      await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2410-${format}.png` });
    expect(actual === fallback).toBe(true);
  });
}
