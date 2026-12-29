import { readFile, writeFile } from "node:fs/promises";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { annotate } from "../more-menu";
import { button, comments, form, openFile, save } from "./edit-fixture";

async function drawSignature(p: Page) {
  await annotate(p);
  await button(p, "Signature").click();
  const pad = p.locator(".signature-canvas");
  await expect(pad).toBeVisible();
  const box = await pad.boundingBox();
  if (!box) throw Error("Signature pad missing");
  for (const x of [0.1, 0.9]) {
    await p.mouse.move(box.x + box.width * x, box.y + box.height * 0.14);
    await p.mouse.down();
    await p.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.86, { steps: 12 });
    await p.mouse.up();
  }
  await p.locator("[data-sig-action=apply]").click();
  await p
    .locator(".annotation-layer")
    .first()
    .click({ position: { x: 210, y: 430 } });
  await expect(p.locator(".annot-signature-img")).toBeVisible();
}

async function measure(mark: Locator) {
  const png = await mark.screenshot({ scale: "css" });
  return mark.evaluate(async (_, encoded) => {
    const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
    const img = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const canvas = document.createElement("canvas");
    const { width: w, height: h } = img;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw Error("Missing canvas");
    ctx.drawImage(img, 0, 0);
    img.close();
    const data = ctx.getImageData(0, 0, w, h).data;
    // A clockwise V has a left apex, two right tips and a clear right center.
    let left = 0,
      right = 0,
      extra = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] > 220) continue;
      const x = ((i / 4) % w) / w;
      const y = Math.floor(i / 4 / w) / h;
      left += Number(x < 0.35 && Math.abs(y - 0.5) < 0.15);
      right += Number(x > 0.65 && Math.abs(y - 0.5) > 0.25);
      extra += Number(x > 0.52 && Math.abs(y - 0.5) < 0.13);
    }
    return { left, right, extra };
  }, png.toString("base64"));
}

test("rotated image signature stays aligned after ordinary save #2376", async ({
  page: p,
}, info) => {
  await openFile(p, form);
  await drawSignature(p);
  const mark = p.locator(".annot-signature");
  await button(p, "Rotate Page").first().click();
  await expect
    .poll(async () => {
      const b = await mark.boundingBox();
      return b && b.height > b.width;
    })
    .toBe(true);
  await expect(mark.locator("img")).toHaveCSS("visibility", "visible");
  const before = await measure(mark);
  await openFile(p, await save(p, info, "signature.pdf"));
  await comments(p);
  await expect(p.locator(".review-type-badge")).toHaveText("Signature");
  await expect(mark).toHaveCount(1);
  const after = await measure(mark);
  await expect(mark.locator("img")).toHaveCSS("visibility", "hidden");
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc")
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2376.png` });
  await p.locator("[data-action=set-status]").selectOption("accepted");
  await expect(mark.locator("img")).toHaveCSS("visibility", "visible");
  const edited = await measure(mark);
  await openFile(p, await save(p, info, "edited-signature.pdf"));
  await comments(p);
  await expect(p.locator("[data-action=set-status]")).toHaveValue("accepted");
  await expect(mark.locator("img")).toHaveCSS("visibility", "hidden");
  for (const ink of [before, after, edited, await measure(mark)]) {
    expect(ink.left).toBeGreaterThan(2);
    expect(ink.right).toBeGreaterThan(2);
    expect(ink.extra).toBeLessThan(3);
  }
});

test("a signature without a PDF appearance still paints its editable image #2376", async ({
  page: p,
}, info) => {
  await openFile(p, form);
  await drawSignature(p);
  const file = await save(p, info, "source.pdf");
  const pdf = await readFile(file);
  // Rename the stamp appearance key in place so xref offsets stay intact.
  const stamp = pdf.indexOf("/Subtype/Stamp");
  expect(stamp).toBeGreaterThan(0);
  const ap = pdf.lastIndexOf("/AP", stamp);
  expect(ap).toBeGreaterThan(pdf.lastIndexOf("endobj", stamp));
  pdf.write("/XX", ap, "ascii");
  const noAppearance = info.outputPath("missing.pdf");
  await writeFile(noAppearance, pdf);
  await openFile(p, noAppearance);
  const mark = p.locator(".annot-signature");
  await expect(mark.locator("img")).toBeVisible();
  await button(p, "Rotate").click();
  await expect
    .poll(async () => {
      const b = await mark.boundingBox();
      return b && b.height > b.width;
    })
    .toBe(true);
  const ink = await measure(mark);
  expect(ink.left).toBeGreaterThan(2);
  expect(ink.right).toBeGreaterThan(2);
  expect(ink.extra).toBeLessThan(3);
});
