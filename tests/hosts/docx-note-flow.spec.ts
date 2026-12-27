import { expect, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import { mockPrinting, type PrintSnapshot } from "../e2e/mock-printing";

function notes() {
  const ids = [1, 2, 3];
  const refs = ids
    .map((i) => `<w:p><w:r><w:t>Ref</w:t><w:footnoteReference w:id="${i}"/></w:r></w:p>`)
    .join("");
  const filler = Array.from(
    { length: 15 },
    (_, i) => `<w:p><w:r><w:t>Body ${i + 1}</w:t></w:r></w:p>`,
  ).join("");
  const entries = {
    "word/document.xml": `<w:document><w:body>${refs}${filler}<w:sectPr><w:pgSz w:w="10000" w:h="6000"/><w:pgMar w:top="600" w:bottom="600" w:left="600" w:right="600"/></w:sectPr></w:body></w:document>`,
    "word/footnotes.xml": `<w:footnotes>${ids.map((i) => `<w:footnote w:id="${i}"><w:p><w:r><w:t>Note ${i} WWWWWWWWWWWWWWWWW</w:t></w:r></w:p></w:footnote>`).join("")}</w:footnotes>`,
  };
  return {
    name: "notes.docx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(
      buildStoredZip(
        Object.entries(entries).map(([name, body]) => ({
          name,
          data: new TextEncoder().encode(body),
        })),
      ),
    ),
  };
}

test("DOCX references and notes share the first page on screen and print #2435", async ({
  page: p,
}, info) => {
  await mockPrinting(p);
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles(notes());
  const first = p.locator('.page-slot[data-page="0"] .text-layer');
  await expect(first).toContainText("Ref[1]Ref[2]Ref[3]");
  for (const id of [1, 2, 3]) await expect(first).toContainText(`[${id}] Note ${id}`);
  await expect(p.locator(".page-slot")).toHaveCount(2);
  await expect(p.locator('.page-slot[data-page="1"] .text-layer')).toContainText("Body 15");
  if (process.env.VELLUM_EVIDENCE && ["wc", "wc-chromium"].includes(info.project.name))
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2435.png` });
  const snapshot = await p.evaluateHandle(() => ({
    frame: new Promise<Blob>((resolve) =>
      window.addEventListener(
        "test-print",
        (event) =>
          resolve(
            fetch((event as CustomEvent<PrintSnapshot>).detail.sources[0]).then((r) => r.blob()),
          ),
        { once: true },
      ),
    ),
  }));
  await p.locator('[data-action="print"]').click();
  const pixels = await snapshot.evaluate(async ({ frame }) => {
    const image = await createImageBitmap(await frame);
    const c = document.createElement("canvas");
    c.width = image.width;
    c.height = image.height;
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("No canvas");
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(0, 0, c.width, c.height);

    // Only note bodies extend into the central band of the page.
    let lines = 0,
      prev = false;
    for (let y = Math.floor(c.height * 0.74); y < c.height; y++) {
      let ink = false;
      for (let x = Math.floor(c.width * 0.23); x < c.width * 0.38; x++) {
        const i = (c.width * y + x) * 4;
        if (data[i] < 150 && data[i + 3] > 150) {
          ink = true;
          break;
        }
      }
      if (ink && !prev) lines++;
      prev = ink;
    }
    return lines;
  });
  expect(pixels).toBe(3);
});
