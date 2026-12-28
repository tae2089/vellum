import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";

function framed() {
  const body = Array.from(
    { length: 7 },
    (_, i) => `<w:p><w:pPr><w:spacing w:after="210"/></w:pPr><w:r><w:t>Body${i}</w:t></w:r></w:p>`,
  ).join("");
  const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
 <w:p><w:pPr><w:framePr w:w="3000" w:h="1320" w:x="1800" w:y="1560" w:hAnchor="page" w:vAnchor="page" w:hSpace="160"/><w:shd w:fill="BBFFBB"/></w:pPr><w:r><w:t>Frame</w:t></w:r></w:p>
 ${body}<w:sectPr><w:pgSz w:w="12000" w:h="16000"/><w:pgMar w:left="1440" w:top="1440" w:bottom="1440" w:right="1440"/></w:sectPr></w:body></w:document>`;
  return {
    name: "frame.docx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(
      buildStoredZip([{ name: "word/document.xml", data: new TextEncoder().encode(xml) }]),
    ),
  };
}
test("DOCX page-relative paragraph frame reserves its rectangle for surrounding text #2425", async ({
  page: p,
}, info) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles(framed());
  const layer = p.locator(".page-slot .text-layer");
  await expect(layer).toContainText("Body6");
  const read = () =>
    layer.evaluate((el) => {
      const page = el.getBoundingClientRect();
      return Array.from(el.children, (span) => {
        const rect = span.getBoundingClientRect();
        return {
          x: Math.round(((rect.left - page.left) * 600) / page.width),
          y: Math.round(((rect.top - page.top) * 800) / page.height),
        };
      });
    });
  const [frame, first, second, third, fourth, fifth] = await read();
  expect(frame).toEqual({ x: 90, y: 78 });
  expect(first).toEqual({ x: 248, y: 72 });
  expect(second.x).toBe(248);
  expect(third.x).toBe(248);
  expect(fourth.x).toBe(248);
  expect(fifth.x).toBe(72);
  if (process.env.VELLUM_EVIDENCE && ["wc", "wc-chromium"].includes(info.project.name))
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2425.png` });
  await p.getByRole("button", { name: "Zoom in", exact: true }).click();
  await expect.poll(read).toMatchObject([frame, first, second, third, fourth, fifth, {}, {}]);
});
