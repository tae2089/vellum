import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { build } from "vite";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

function docx() {
  const body = `<w:tbl><w:tr><w:trPr><w:trHeight w:val="3000" w:hRule="exact"/></w:trPr><w:tc><w:tcPr><w:tcW w:w="1200" w:type="dxa"/><w:textDirection w:val="tbRl"/></w:tcPr><w:p><w:r><w:rPr><w:sz w:val="48"/></w:rPr><w:t>ㅣㅣㅣ</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
  const xml = `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`;
  return Array.from(
    buildStoredZip([{ name: "word/document.xml", data: new TextEncoder().encode(xml) }]),
  );
}

async function exporter() {
  const output = await build({
    configFile: false,
    logLevel: "silent",
    build: {
      write: false,
      lib: {
        entry: resolve("tests/hosts/xlsx-cell/docx-export-entry.ts"),
        formats: ["iife"],
        name: "vellumExport",
      },
    },
  });
  const [{ output: chunks }] = [output].flat() as { output: { code?: string }[] }[];
  return chunks[0]?.code ?? "";
}

test("#3727 Korean stands upright in an exported vertical cell", async ({ page: p }, info) => {
  test.setTimeout(120000);
  await p.goto("/");
  await p.addScriptTag({ content: await exporter() });
  const pdf = await p.evaluate(
    (bytes) =>
      (
        window as unknown as { vellumExport: { exportDocx(b: number[]): Promise<number[]> } }
      ).vellumExport.exportDocx(bytes),
    docx(),
  );
  await p
    .locator("#file-picker")
    .setInputFiles({ name: "a.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf) });
  await expect(button(p, "Page 1")).toBeVisible();
  // ㅣ is a tall stroke: upright it is taller than wide, lying on its side the other way round.
  const shape = () =>
    p
      .locator(".viewport canvas")
      .first()
      .evaluate((c: HTMLCanvasElement) => {
        const unit = c.width / c.clientWidth;
        const data =
          c.getContext("2d")?.getImageData(60 * unit, 56 * unit, 50 * unit, 100 * unit).data ?? [];
        const width = 50 * unit;
        let tall = 0;
        const columns = new Map<number, number>();
        for (let i = 0; i < data.length; i += 4)
          if ((data[i] ?? 255) < 120) {
            const x = (i / 4) % width;
            columns.set(x, (columns.get(x) ?? 0) + 1);
          }
        for (const count of columns.values()) tall = Math.max(tall, count);
        return { tall: tall / unit, across: columns.size / unit };
      });
  await expect.poll(async () => (await shape()).tall).toBeGreaterThan(8);
  await captureSheet(p, info, 3727);
  const box = await shape();
  expect(box.across).toBeLessThan(box.tall * 2);
});
