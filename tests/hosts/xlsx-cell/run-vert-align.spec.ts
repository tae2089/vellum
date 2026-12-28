import { expect, type Page, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";

async function draw(p: Page, runs: string) {
  const canvas = await openStyledSheet(
    p,
    '<fonts><font><sz val="24"/></font></fonts><cellXfs><xf/></cellXfs>',
    `<cols><col min="1" max="1" width="20" customWidth="1"/></cols><sheetData><row r="1" ht="40" customHeight="1">${runs ? `<c r="A1" t="inlineStr"><is>${runs}</is></c>` : ""}</row><row r="2"><c r="A2" t="inlineStr"><is><t>.</t></is></c></row></sheetData>`,
  );
  return canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL());
}

const run = (text: string, vert = "baseline") =>
  `<r><rPr><vertAlign val="${vert}"/><sz val="24"/></rPr><t>${text}</t></r>`;

/** Top and bottom of the pixels the text added to the empty sheet. */
async function inkRows(p: Page, empty: string, runs: string) {
  return p.evaluate(
    async (urls) => {
      const [before, after] = await Promise.all(
        urls.map(async (url) => {
          const image = await createImageBitmap(await (await fetch(url)).blob());
          const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
          context?.drawImage(image, 0, 0);
          return context?.getImageData(0, 0, image.width, image.height);
        }),
      );
      let top = Number.POSITIVE_INFINITY;
      let bottom = 0;
      after?.data.forEach((value, i) => {
        if (Math.abs(value - (before?.data[i] ?? 0)) <= 64) return;
        const row = Math.floor(i / 4 / after.width);
        top = Math.min(top, row);
        bottom = Math.max(bottom, row);
      });
      return { top, bottom };
    },
    [empty, await draw(p, runs)],
  );
}

test("#2857 superscript and subscript parts of a cell are raised, lowered and small", async ({
  page: p,
}, info) => {
  const empty = await draw(p, "");
  const normal = await inkRows(p, empty, run("HH"));
  const raised = await inkRows(p, empty, run("HH", "superscript"));
  const lowered = await inkRows(p, empty, run("HH", "subscript"));
  expect(raised.bottom - raised.top).toBeLessThan(normal.bottom - normal.top);
  expect(raised.top + raised.bottom).toBeLessThan(normal.top + normal.bottom);
  expect(lowered.top + lowered.bottom).toBeGreaterThan(normal.top + normal.bottom);
  await draw(p, run("H") + run("2", "subscript") + run("O  m") + run("2", "superscript"));
  await captureSheet(p, info, 2857);
});
