import { expect, type Page, type TestInfo } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "./edit-fixture";

export const cell = (text: string, props = "", attrs = "") =>
  `<a:tc ${attrs}><a:txBody><a:bodyPr/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></a:txBody><a:tcPr>${props}</a:tcPr></a:tc>`;
export const row = (cells: string, height = 40) => `<a:tr h="${height * 12700}">${cells}</a:tr>`;
export const fill = (color: string) => `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>`;
export const table = (body: string, widths: number[], height: number, props = "<a:tblPr/>") =>
  `<p:graphicFrame><p:xfrm><a:off x="508000" y="508000"/><a:ext cx="${widths.reduce((a, b) => a + b, 0) * 12700}" cy="${height * 12700}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl>${props}<a:tblGrid>${widths.map((w) => `<a:gridCol w="${w * 12700}"/>`).join("")}</a:tblGrid>${body}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;

export async function openSlide(
  p: Page,
  content: string,
  files: Record<string, Uint8Array> = {},
  background = "",
) {
  const xml: Record<string, string> = {
    "ppt/presentation.xml":
      '<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>',
    "ppt/_rels/presentation.xml.rels":
      '<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/></Relationships>',
    "ppt/slides/slide1.xml": `<p:sld><p:cSld>${background}<p:spTree>${content}</p:spTree></p:cSld></p:sld>`,
  };
  const buffer = Buffer.from(
    buildStoredZip(
      Object.entries({ ...xml, ...files }).map(([name, data]) => ({
        name,
        data: typeof data === "string" ? new TextEncoder().encode(data) : data,
      })),
    ),
  );
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "table.pptx",
    mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    buffer,
  });
  await expect(button(p, "Page 1")).toBeVisible();
  const canvas = p.locator(".viewport canvas").first();
  await expect
    .poll(() =>
      canvas.evaluate(
        (c: HTMLCanvasElement) =>
          c.width > 0 && c.getContext("2d")?.getImageData(5, 5, 1, 1).data[3],
      ),
    )
    .toBe(255);
  return canvas;
}
export async function captureSlide(p: Page, info: TestInfo, n: number) {
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc")
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/${n}.png` });
}
