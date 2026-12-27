import { expect, type Page, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";

const STYLES =
  '<fills><fill/><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFF0000"/></patternFill></fill></fills><cellXfs><xf/><xf><alignment shrinkToFit="1"/></xf><xf fillId="2"/></cellXfs>';

async function draw(p: Page, a1: string) {
  const canvas = await openStyledSheet(
    p,
    STYLES,
    `<cols><col min="1" max="1" width="12" customWidth="1"/></cols><sheetData><row r="1">${a1}</row><row r="2"><c r="A2" t="inlineStr"><is><t>.</t></is></c></row></sheetData>`,
  );
  return canvas.evaluate((c: HTMLCanvasElement) => [
    ...(c.getContext("2d")?.getImageData(0, 0, c.width, Math.min(c.height, 300)).data ?? []),
  ]);
}

/** Left and right edge of the pixels that differ between two drawings. */
function changedSpan(a: number[], b: number[], canvasWidth: number) {
  const xs = a.flatMap((v, i) => (v === b[i] ? [] : [Math.floor(i / 4) % canvasWidth]));
  return { left: Math.min(...xs), right: Math.max(...xs), count: xs.length };
}

test("#2939 shrink to fit keeps a long text inside its cell", async ({ page: p }, info) => {
  const text = "셀에 맞춤으로 줄여야 하는 아주 긴 한글 문장입니다";
  const empty = await draw(p, "");
  const filled = await draw(p, '<c r="A1" s="2" t="inlineStr"><is><t></t></is></c>');
  const shrunk = await draw(p, `<c r="A1" s="1" t="inlineStr"><is><t>${text}</t></is></c>`);
  await captureSheet(p, info, 2939);
  const width = await p
    .locator(".viewport canvas")
    .first()
    .evaluate((c: HTMLCanvasElement) => c.width);
  const cell = changedSpan(empty, filled, width);
  const ink = changedSpan(empty, shrunk, width);
  expect(ink.count).toBeGreaterThan(0);
  expect(ink.left).toBeGreaterThanOrEqual(cell.left);
  expect(ink.right).toBeLessThanOrEqual(cell.right);
});
