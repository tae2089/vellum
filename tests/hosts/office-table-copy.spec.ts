import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";

const cells = [
  ["Alpha", "Beta", "Gamma"],
  ["Delta", "Epsilon", "Omega"],
];
function table(ext: "docx" | "pptx") {
  const files: Record<string, string> =
    ext === "docx"
      ? {
          "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:tbl><w:tblGrid>${'<w:gridCol w="2400"/>'.repeat(3)}</w:tblGrid>
${cells.map((row) => `<w:tr>${row.map((value) => `<w:tc><w:p><w:r><w:t>${value}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`).join("")}</w:tbl></w:body></w:document>`,
        }
      : {
          "ppt/presentation.xml":
            '<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>',
          "ppt/_rels/presentation.xml.rels":
            '<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/></Relationships>',
          "ppt/slides/slide1.xml": `<p:sld><p:cSld><p:spTree><p:graphicFrame><p:xfrm><a:off x="508000" y="508000"/><a:ext cx="7620000" cy="1524000"/></p:xfrm>
<a:graphic><a:graphicData><a:tbl><a:tblGrid>${'<a:gridCol w="2540000"/>'.repeat(3)}</a:tblGrid>
${cells.map((row) => `<a:tr h="762000">${row.map((value) => `<a:tc><a:txBody><a:p><a:r><a:t>${value}</a:t></a:r></a:p></a:txBody></a:tc>`).join("")}</a:tr>`).join("")}</a:tbl></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>`,
        };
  return {
    name: `table.${ext}`,
    mimeType: "application/octet-stream",
    buffer: Buffer.from(
      buildStoredZip(
        Object.entries(files).map(([name, body]) => ({
          name,
          data: new TextEncoder().encode(body),
        })),
      ),
    ),
  };
}
for (const ext of ["docx", "pptx"] as const)
  test(`${ext} drag and copy preserves table columns #2407`, async ({ page: p }, info) => {
    await p.goto("/");
    await p.locator("#file-picker").setInputFiles(table(ext));
    const spans = p.locator(".page-slot .text-layer span");
    await expect(spans).toHaveCount(6);
    const start = await spans.first().boundingBox();
    const end = await spans.last().boundingBox();
    if (!start || !end) throw new Error("Missing table endpoints");
    await p.mouse.move(start.x + 1, start.y + start.height / 2);
    await p.mouse.down();
    await p.mouse.move(end.x + end.width - 1, end.y + end.height / 2, { steps: 14 });
    await p.mouse.up();
    const copied = await spans.first().evaluate((el) => {
      const event = new ClipboardEvent("copy", {
        clipboardData: new DataTransfer(),
        bubbles: true,
        composed: true,
        cancelable: true,
      });
      el.dispatchEvent(event);
      return event.clipboardData?.getData("text/plain").replaceAll("\r\n", "\n");
    });
    expect(copied).toBe(cells.map((row) => row.join("\t")).join("\n"));
    if (
      ext === "pptx" &&
      process.env.VELLUM_EVIDENCE &&
      ["wc", "wc-chromium"].includes(info.project.name)
    )
      await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2407.png` });
  });
