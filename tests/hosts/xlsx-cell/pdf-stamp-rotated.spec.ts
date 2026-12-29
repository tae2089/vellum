import { expect, type Page, test } from "@playwright/test";
import { annotate } from "../../more-menu";
import { button, openFile, save } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

function pdf(rotate: number) {
  const content = "BT /F1 18 Tf 60 438 Td (Turned page) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 600] /Rotate ${rotate} /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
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

/** The green of the saved stamp: its box, and the pixels well inside the border. */
const stamp = (p: Page) =>
  p
    .locator(".viewport canvas")
    .first()
    .evaluate((c: HTMLCanvasElement) => {
      const data = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data ?? [];
      const points: [number, number][] = [];
      for (let i = 0; i < data.length; i += 4) {
        const [r = 255, g = 0, b = 0] = [data[i], data[i + 1], data[i + 2]];
        if (r < 200 && g > r + 25 && g > b + 15)
          points.push([(i / 4) % c.width, Math.floor(i / 4 / c.width)]);
      }
      const xs = points.map(([x]) => x);
      const ys = points.map(([, y]) => y);
      const [l, r, t, b] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      // Clear of the border: the middle band of the box.
      const inside = points.filter(
        ([x, y]) =>
          x > l + (r - l) * 0.08 &&
          x < r - (r - l) * 0.08 &&
          y > t + (b - t) * 0.25 &&
          y < b - (b - t) * 0.25,
      );
      const across = inside.map(([x]) => x);
      return {
        wide: (r - l) / (b - t),
        label: (Math.max(...across) - Math.min(...across)) / (r - l),
      };
    });

for (const rotate of [90, 270]) {
  test(`#3473 a stamp on a /Rotate ${rotate} page is saved as it was seen`, async ({
    page: p,
  }, info) => {
    await p.goto("/");
    await p
      .locator("#file-picker")
      .setInputFiles({ name: "a.pdf", mimeType: "application/pdf", buffer: pdf(rotate) });
    await expect(button(p, "Page 1")).toBeVisible();
    await annotate(p);
    await button(p, "Stamp").click();
    await p
      .locator(".annotation-layer")
      .first()
      .click({ position: { x: 200, y: 200 } });
    await expect(p.locator(".annot-stamp")).toBeVisible();
    const path = await save(p, info, "s.pdf");
    await openFile(p, path).catch(() => undefined);
    await expect(p.locator(".annot-stamp")).toBeVisible();
    // Only the saved appearance, without the viewer's overlay.
    await p
      .locator(".annotation-layer")
      .first()
      .evaluate((el: HTMLElement) => {
        el.style.visibility = "hidden";
      });
    // The label runs across a box that is wider than it is tall.
    await expect.poll(async () => (await stamp(p)).label).toBeGreaterThan(0.3);
    expect((await stamp(p)).wide).toBeGreaterThan(2);
    await captureSheet(p, info, 3473);
  });
}
