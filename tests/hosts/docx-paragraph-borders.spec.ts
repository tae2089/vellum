import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";

function bordered() {
  const box = (color: string, sides: string[], label: string) =>
    `<w:p><w:pPr><w:pBdr>${sides.map((side) => `<w:${side} w:val="${sides.length === 1 ? "double" : "single"}" w:sz="16" w:color="${color}"/>`).join("")}</w:pBdr><w:spacing w:after="300"/></w:pPr><w:r><w:t>${label}</w:t></w:r></w:p>`;
  const sides = ["top", "bottom", "left", "right"];
  const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
 ${box("FF0000", sides, "First")}${box("FF0000", sides, "Second")}
 ${box("0000FF", [...sides, "between"], "Third")}${box("0000FF", [...sides, "between"], "Fourth")}
 ${box("00FF00", ["bottom"], "Double")}</w:body></w:document>`;
  return {
    name: "borders.docx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(
      buildStoredZip([{ name: "word/document.xml", data: new TextEncoder().encode(xml) }]),
    ),
  };
}
test("DOCX paragraph groups draw shared, between and double borders #2423", async ({
  page: p,
}, info) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles(bordered());
  await expect(p.locator(".text-layer")).toContainText("Double");
  const canvas = p.locator(".page-slot canvas").first();
  await expect
    .poll(() =>
      canvas.evaluate((el: HTMLCanvasElement) => {
        const data = el
          .getContext("2d")
          ?.getImageData(Math.floor(el.width / 2), 0, 1, el.height).data;
        if (!data) return [];
        const counts = [0, 0, 0];
        let prev = -1;
        for (let i = 0; i < data.length; i += 4) {
          const channel =
            [0, 1, 2].find(
              (c) =>
                data[i + c] > 180 && data[i + ((c + 1) % 3)] < 100 && data[i + ((c + 2) % 3)] < 100,
            ) ?? -1;
          if (channel >= 0 && channel !== prev) counts[channel]++;
          prev = channel;
        }
        return counts;
      }),
    )
    .toEqual([2, 2, 3]);
  if (process.env.VELLUM_EVIDENCE && ["wc", "wc-chromium"].includes(info.project.name))
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2423.png` });
});
