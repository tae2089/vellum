import { expect, type Page, test } from "@playwright/test";
import type { VellumEngine } from "../../packages/core/src/engine";
import { chooseTheme, openTool } from "../more-menu";
import { lowContrast } from "./contrast";
import { button, comments, form } from "./edit-fixture";

const shots = process.env.VELLUM_EVIDENCE;
const shot = async (p: Page, name: string) => {
  if (shots) await p.screenshot({ path: `${shots}/${name}.png` });
};

type Label = [text: string, x: number, y: number];
interface PageSpec {
  size: [width: number, height: number];
  labels: Label[];
}

type TestFont = "Helvetica" | "Symbol";

/** ASCII only, so each character is one byte in the xref offsets. */
function buildPdf(pages: PageSpec[], toUnicode?: string, font: TestFont = "Helvetica"): Buffer {
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
  const encoding = toUnicode && font === "Helvetica" ? " /Encoding /WinAnsiEncoding" : "";
  const mapping = toUnicode ? ` /ToUnicode ${4 + pages.length * 2} 0 R` : "";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`,
    `<< /Type /Font /Subtype /Type1 /BaseFont /${font}${encoding}${mapping} >>`,
  ];
  for (const {
    size: [width, height],
    labels,
  } of pages) {
    const stream = [
      `0.12 0.35 0.68 RG 4 w 8 8 ${width - 16} ${height - 16} re S`,
      ...labels.map(([text, x, y]) => `BT /F1 14 Tf ${x} ${y} Td (${text}) Tj ET`),
    ].join("\n");
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    );
  }
  if (toUnicode) objects.push(`<< /Length ${toUnicode.length} >>\nstream\n${toUnicode}\nendstream`);
  let pdf = "%PDF-1.4\n";
  const offsets = ["0000000000 65535 f "];
  for (const [i, object] of objects.entries()) {
    offsets.push(`${String(pdf.length).padStart(10, "0")} 00000 n `);
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const start = pdf.length;
  pdf += `xref\n0 ${offsets.length}\n${offsets.join("\n")}\n`;
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(pdf, "ascii");
}

function testToUnicode(mappings: string[]): string {
  return [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Vellum-Test-UCS def",
    "/CMapType 2 def",
    "1 begincodespacerange",
    "<00> <FF>",
    "endcodespacerange",
    `${mappings.length} beginbfchar`,
    ...mappings,
    "endbfchar",
    "endcmap",
    "CMapName currentdict /CMap defineresource pop",
    "end",
    "end",
  ].join("\n");
}

async function openPdf(p: Page, pages: PageSpec[], toUnicode?: string, font?: TestFont) {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "feedback.pdf",
    mimeType: "application/pdf",
    buffer: buildPdf(pages, toUnicode, font),
  });
  await expect(button(p, "Page 1")).toBeVisible();
}

/** Whether every matched element lies inside the viewport's visible area. */
const insideViewport = (p: Page, selector: string) =>
  p.locator("main.viewport").evaluate((viewport, sel) => {
    const view = viewport.getBoundingClientRect();
    const items = [...viewport.querySelectorAll(sel)].map((el) => el.getBoundingClientRect());
    return (
      items.length > 0 &&
      items.every(
        (r) =>
          r.left >= view.left - 1 &&
          r.right <= view.left + viewport.clientWidth + 1 &&
          r.top >= view.top - 1 &&
          r.bottom <= view.top + viewport.clientHeight + 1,
      )
    );
  }, selector);

test("Fit Width shows both pages of a facing spread #2588", async ({ page: p }) => {
  await p.setViewportSize({ width: 1280, height: 900 });
  await openPdf(p, [
    { size: [612, 792], labels: [["Page 1", 80, 700]] },
    { size: [792, 612], labels: [["Page 2", 80, 500]] },
    { size: [792, 612], labels: [["Page 3", 80, 500]] },
    { size: [612, 792], labels: [["Page 4", 80, 700]] },
  ]);
  await p.locator('[data-view-mode="facing"]').click();
  for (const [left, right] of [
    [1, 2],
    [3, 4],
  ]) {
    await button(p, `Page ${left}`).click();
    await expect(p.locator(".page-input")).toHaveValue(String(left));
    await button(p, "Fit Width").click();
    await p.waitForTimeout(500);
    await shot(p, `2588-spread-${left}-${right}`);
    const edges = await p.locator("main.viewport").evaluate(
      (viewport, pair) => {
        const x = viewport.getBoundingClientRect().left;
        const [a, b] = pair.map((n) =>
          (
            viewport.querySelector(`.page-slot[data-page="${n - 1}"]`) as Element
          ).getBoundingClientRect(),
        );
        return {
          left: a.left - x,
          right: viewport.clientWidth - (b.right - x),
          gap: b.left - a.right,
        };
      },
      [left, right],
    );
    expect(edges.left).toBeGreaterThanOrEqual(0);
    expect(edges.right).toBeGreaterThanOrEqual(0);
    // The spread fills the width instead of merely fitting somewhere inside it.
    expect(edges.left + edges.right).toBeLessThanOrEqual(70);
    expect(edges.gap).toBeCloseTo(20, 0);
  }
});

test("search navigation reveals the current match on both axes #2618", async ({ page: p }) => {
  await p.setViewportSize({ width: 1000, height: 700 });
  await openPdf(p, [
    {
      size: [612, 792],
      labels: [
        ["needle", 60, 740],
        ["needle", 540, 80],
        ["needle", 540, 60],
      ],
    },
    { size: [612, 792], labels: [["needle", 540, 400]] },
  ]);
  for (let i = 0; i < 8; i++) await button(p, "Zoom in").click();
  await button(p, "Search").first().click();
  const input = p.locator(".search-input");
  await input.fill("needle");
  await input.press("Enter");
  const status = p.locator("#search-status");
  await expect(status).toContainText("1");
  const active = ".search-hit.active";
  await expect.poll(() => insideViewport(p, active)).toBe(true);

  const next = p.locator(".search-actions").getByRole("button", { name: "Next", exact: true });
  await next.click();
  await p.waitForTimeout(800);
  await shot(p, "2618-second-match");
  await expect.poll(() => insideViewport(p, active)).toBe(true);

  // The third match sits just below the second: already visible, so nothing moves.
  const position = () =>
    p.locator("main.viewport").evaluate((el) => [el.scrollLeft, el.scrollTop].map(Math.round));
  const before = await position();
  const box = await p.locator(active).boundingBox();
  await next.click();
  await expect.poll(async () => (await p.locator(active).boundingBox())?.y).not.toBe(box?.y);
  await p.waitForTimeout(500);
  expect(await position()).toEqual(before);

  await next.click();
  await expect(p.locator('.page-slot[data-page="1"] .search-hit.active')).toHaveCount(1);
  await expect.poll(() => insideViewport(p, active)).toBe(true);
  await expect(p.locator(".page-input")).toHaveValue("2");
});

test("whole-word search finds a phrase after a rejected overlapping candidate #4247", async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 1000, height: 720 });
  await openPdf(p, [{ size: [520, 240], labels: [["xfoo foo foo", 64, 175]] }]);
  await button(p, "Search").first().click();
  await button(p, "Whole Word").click();
  await expect(button(p, "Whole Word")).toHaveAttribute("aria-pressed", "true");
  const input = p.locator(".search-input");
  await input.fill("foo foo");
  await input.press("Enter");

  const status = p.locator("#search-status");
  const highlight = p.locator(".search-hit.active");
  if (shots) {
    await expect(status).toHaveText(/^(No results|1 \/ 1)$/);
    if ((await status.textContent()) === "1 / 1") await expect(highlight).toBeVisible();
    await shot(p, "4247-phrase");
  }
  await expect(status).toHaveText("1 / 1");
  await expect(highlight).toHaveCount(1);
  await expect(highlight).toBeVisible();
});

test("whole-word PDF search excludes parts of a soft-hyphenated word #4250", async ({
  page: p,
}) => {
  const toUnicode = testToUnicode(["<AD> <00AD>"]);
  await p.setViewportSize({ width: 1000, height: 720 });
  await openPdf(p, [{ size: [520, 240], labels: [["co\\255oper\\255ate", 64, 175]] }], toUnicode);

  await button(p, "Search").first().click();
  await button(p, "Whole Word").click();
  const input = p.locator(".search-input");
  const submit = p.getByRole("search").getByRole("button", { name: "Search", exact: true });
  const status = p.locator("#search-status");
  const highlight = p.locator(".search-hit.active");
  await input.fill("operate");
  await submit.click();
  if (shots) {
    await expect(status).toHaveText(/^(No results|1 \/ 1)$/);
    if ((await status.textContent()) === "1 / 1") await expect(highlight.first()).toBeVisible();
    await shot(p, "4250-joined-word-fragment");
  }
  await expect(status).toHaveText("No results");
  await expect(highlight).toHaveCount(0);

  await input.fill("cooperate");
  await submit.click();
  await expect(status).toHaveText("1 / 1");
  await expect(highlight.first()).toBeVisible();

  await input.fill("co");
  await submit.click();
  await expect(status).toHaveText("No results");
  await expect(highlight).toHaveCount(0);
});

test("whole-word PDF search spans a line separator and respects a paragraph separator #4251", async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 1000, height: 720 });
  await openPdf(
    p,
    [
      {
        size: [520, 180],
        labels: [
          ["U+2028 LINE SEPARATOR", 64, 135],
          ["foo\\255bar", 64, 100],
        ],
      },
      {
        size: [520, 180],
        labels: [
          ["U+2029 PARAGRAPH SEPARATOR", 64, 135],
          ["foo\\256bar", 64, 100],
        ],
      },
    ],
    testToUnicode(["<AD> <2028>", "<AE> <2029>"]),
  );

  const texts = await p.locator("vellum-viewer").evaluate(async (viewer) => {
    const engine = (viewer as HTMLElement & { getEngine(): VellumEngine }).getEngine();
    const pages = await Promise.all([engine.getPageText(0), engine.getPageText(1)]);
    return pages.map((page) => page.fullText);
  });
  expect(texts[0]).toContain("foo\u2028bar");
  expect(texts[1]).toContain("foo\u2029bar");

  await button(p, "Search").first().click();
  await button(p, "Whole Word").click();
  const input = p.locator(".search-input");
  await input.fill("foo bar");
  await input.press("Enter");

  const status = p.locator("#search-status");
  const highlight = p.locator('.page-slot[data-page="0"] .search-hit.active');
  if (shots) {
    await expect(status).toHaveText(/^(No results|1 \/ 1)$/);
    if ((await status.textContent()) === "1 / 1") await expect(highlight.first()).toBeVisible();
    await shot(p, "4251-line-separator");
  }
  await expect(status).toHaveText("1 / 1");
  await expect(highlight.first()).toBeVisible();
});

test("case-insensitive whole-word PDF search equates Greek sigma forms #4252", async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 1000, height: 720 });
  // Adobe Symbol encodes capital sigma as S, lowercase sigma as s, and final sigma as V.
  await openPdf(
    p,
    [{ size: [520, 240], labels: [["OS os oV", 64, 175]] }],
    testToUnicode([
      "<20> <0020>",
      "<4F> <039F>",
      "<53> <03A3>",
      "<56> <03C2>",
      "<6F> <03BF>",
      "<73> <03C3>",
    ]),
    "Symbol",
  );

  const text = await p.locator("vellum-viewer").evaluate(async (viewer) => {
    const engine = (viewer as HTMLElement & { getEngine(): VellumEngine }).getEngine();
    return (await engine.getPageText(0)).fullText;
  });
  expect(text).toContain("ΟΣ οσ ος");

  await button(p, "Search").first().click();
  await button(p, "Whole Word").click();
  const input = p.locator(".search-input");
  await input.fill("ος");
  await input.press("Enter");

  const status = p.locator("#search-status");
  if (shots) {
    await expect(status).toHaveText(/^1 \/ [13]$/);
    await expect(p.locator(".search-hit.active").first()).toBeVisible();
    await shot(p, "4252-sigma");
  }
  await expect(status).toHaveText("1 / 3");
  await expect(p.locator(".search-hit")).toHaveCount(3);
});

test("a failed merge is explained and keeps the document #2606", async ({ page: p }) => {
  await openPdf(p, [{ size: [300, 300], labels: [["kept", 40, 200]] }]);
  await p.locator("#merge-picker").setInputFiles({
    name: "broken.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4 not a document"),
  });
  const banner = p.getByTestId("load-error-banner");
  await expect(banner).toContainText("Failed to merge file: broken.pdf");
  await expect(button(p, "Page 1")).toBeVisible();
  await shot(p, "2606-merge-failure");
  await banner.getByRole("button", { name: "Close" }).click();
  await expect(banner).toHaveCount(0);
});

test("Tools Hub follows the dark theme on every tab #2617", async ({ page: p }) => {
  await p.setViewportSize({ width: 1440, height: 900 });
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles(form);
  await expect(button(p, "Page 1")).toBeVisible();
  await chooseTheme(p, "dark");
  await shot(p, "2617-closed");
  expect.soft(await lowContrast(p, "vellum-tools-hub")).toEqual([]);
  for (const tool of ["layers", "attachments", "measurements", "diff", "security"] as const) {
    await openTool(p, tool);
    await p.waitForTimeout(250);
    await shot(p, `2617-${tool}`);
    expect.soft(await lowContrast(p, "vellum-tools-hub"), tool).toEqual([]);
  }
});

test("read-only review notice follows the dark theme #2586", async ({ page: p }) => {
  await p.setViewportSize({ width: 1280, height: 900 });
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles("tests/fixtures/rich-korean-sample.docx");
  await expect(button(p, "Page 1")).toBeVisible();
  await comments(p);
  await chooseTheme(p, "dark");
  const notice = p.locator("#review-readonly-notice");
  await expect(notice).toBeVisible();
  await p.waitForTimeout(250);
  await shot(p, "2586-notice");
  expect(await lowContrast(p, "#review-readonly-notice")).toEqual([]);
});
