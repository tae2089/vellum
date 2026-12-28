import { expect, test } from "@playwright/test";
import { openStyledSheet } from "../xlsx-style-fixture";
import { printFromToolbar, showPrintProof } from "./print-proof";

const styles =
  "<fonts><font/></fonts><fills><fill/></fills><borders><border/></borders><cellXfs><xf/></cellXfs>";

test("XLSX prints theme colored header text #3399", async ({ page: p }, info) => {
  await showPrintProof(p);
  await openStyledSheet(
    p,
    styles,
    '<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/><headerFooter><oddHeader>&amp;C&amp;36&amp;K01+000QUARTERLY REPORT</oddHeader></headerFooter>',
  );
  const pages = await printFromToolbar(p);
  const dark = await pages.first().evaluate((c: HTMLCanvasElement) => {
    const data = c.getContext("2d")?.getImageData(0, 0, c.width, Math.floor(c.height * 0.08)).data;
    let count = 0;
    for (let i = 0; i < (data?.length ?? 0); i += 4) if ((data?.[i] ?? 255) < 160) count += 1;
    return count;
  });
  expect(dark).toBeGreaterThan(20);
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc") {
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/3399.png` });
  }
});
