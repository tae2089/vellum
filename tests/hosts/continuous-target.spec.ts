import { expect, type Page, test } from "@playwright/test";
import { navigationPdf } from "../e2e/page-navigation-fixture";
import { button } from "./edit-fixture";

async function settled(p: Page, target: number) {
  await expect(p.locator(".page-input")).toHaveValue(String(target));
  // Wait beyond the navigation lock and the final scrollend callback.
  await p.waitForTimeout(750);
  await expect(p.locator(".page-input")).toHaveValue(String(target), { timeout: 1000 });
  await expect(button(p, `Page ${target}`)).toHaveAttribute("aria-current", "page");
}

test("continuous navigation keeps a short page beside a tall page #2391", async ({
  page: p,
}, info) => {
  await p.setViewportSize({ width: 1082, height: 1225 });
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "pages.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(navigationPdf("append")),
  });
  await p.locator('[data-thumb-page="1"] [data-page-action="rotate"]').click();
  await expect
    .poll(() =>
      p.locator('.page-slot[data-page="1"]').evaluate((el) => el.clientHeight > el.clientWidth),
    )
    .toBe(true);
  await button(p, "Page 2").click();
  await settled(p, 2);
  await button(p, "Prev").click();
  await settled(p, 1);
  await expect(button(p, "Prev")).toBeDisabled();
  await button(p, "Next").click();
  await settled(p, 2);
  await button(p, "Next").click();
  await settled(p, 3);
  await expect(button(p, "Next")).toBeDisabled();
  if (process.env.VELLUM_EVIDENCE && info.project.name === "wc-chromium")
    await p.screenshot({ path: `${process.env.VELLUM_EVIDENCE}/2391.png` });
});

function shortTiff(equal: boolean) {
  const cols = 253,
    rows = 105,
    pageCount = 32;
  const stride = 6 + 8 * 12,
    start = 8 + cols * rows;
  const bytes = Buffer.alloc(start + pageCount * stride);
  bytes.set([73, 73, 42, 0]);
  bytes.writeUInt32LE(start, 4);
  bytes.fill(230, 8, start);
  for (let page = 0; page < pageCount; page++) {
    const h = !equal && page % 2 === 1 ? 99 : rows;
    const pos = start + page * stride;
    const tags = [
      [256, 4, cols],
      [257, 4, h],
      [258, 3, 8],
      [259, 3, 1],
      [262, 3, 1],
      [273, 4, 8],
      [278, 4, h],
      [279, 4, cols * h],
    ];
    bytes.writeUInt16LE(tags.length, pos);
    tags.forEach(([tag, type, value], i) => {
      const off = pos + 2 + i * 12;
      bytes.writeUInt16LE(tag, off);
      bytes.writeUInt16LE(type, off + 2);
      bytes.writeUInt32LE(1, off + 4);
      bytes.writeUInt32LE(value, off + 8);
    });
    if (page + 1 < pageCount) bytes.writeUInt32LE(pos + stride, pos + stride - 4);
  }
  return { name: "short.tif", mimeType: "image/tiff", buffer: bytes };
}
test("continuous short TIFF navigation keeps explicit targets even at the scroll limit #2391", async ({
  page: p,
}) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles(shortTiff(false));
  await button(p, "Next").click();
  await settled(p, 2);
  await button(p, "Page 1").click();
  await settled(p, 1);
  await button(p, "Page 2").click();
  await settled(p, 2);
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles(shortTiff(true));
  const input = p.locator(".page-input");
  await expect(button(p, "Page 1")).toBeVisible();
  await input.fill("31");
  await input.press("Enter");
  await settled(p, 31);
});
