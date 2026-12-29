import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { annotate } from "../../more-menu";
import { button, save } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

function pdf(rotate: number) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 500] /Rotate ${rotate} >>`,
  ];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((o, i) => {
    const at = body.length;
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return String(at).padStart(10, "0");
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${o} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

/** How wide and tall the ink of the thumbnail is, which paints the saved appearance. */
const inkBox = (p: Page) =>
  p
    .locator("vellum-viewer canvas.thumb-canvas, vellum-viewer .thumbnail canvas")
    .first()
    .evaluate((c: HTMLCanvasElement) => {
      const data = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data ?? [];
      const xs: number[] = [];
      const ys: number[] = [];
      for (let i = 0; i < data.length; i += 4)
        if ((data[i] ?? 255) < 160) {
          xs.push((i / 4) % c.width);
          ys.push(Math.floor(i / 4 / c.width));
        }
      return xs.length
        ? { wide: Math.max(...xs) - Math.min(...xs), tall: Math.max(...ys) - Math.min(...ys) }
        : { wide: 0, tall: 0 };
    });

for (const [rotate, text] of [
  [90, "FREE TEXT ON A TURNED PAGE"],
  [270, "FREE TEXT ON A TURNED PAGE"],
  [90, "돌아간 쪽의 자유 글상자 글입니다"],
] as const) {
  test(`#3555 a saved text box on a /Rotate ${rotate} page reads the way it was seen (${text.slice(0, 4)})`, async ({
    page: p,
  }, info) => {
    await p.goto("/");
    await p
      .locator("#file-picker")
      .setInputFiles({ name: "a.pdf", mimeType: "application/pdf", buffer: pdf(rotate) });
    await expect(button(p, "Page 1")).toBeVisible();
    await annotate(p);
    await button(p, "Free Text").click();
    await p.locator(".note-input").fill(text);
    await p
      .locator(".annotation-layer")
      .first()
      .click({ position: { x: 150, y: 200 } });
    const path = await save(p, info, "f.pdf");
    expect((await readFile(path)).includes("/AP")).toBe(true);
    await p.goto("/");
    await p.locator("#file-picker").setInputFiles(path);
    await expect(button(p, "Page 1")).toBeVisible();
    // The words run across the page, not down it. The thumbnail may still be painting.
    await expect
      .poll(async () => {
        const box = await inkBox(p);
        return box.wide > 15 && box.wide > box.tall * 2;
      })
      .toBe(true);
    await captureSheet(p, info, 3555);
  });
}
