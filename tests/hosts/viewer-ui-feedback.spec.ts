import { expect, type Page, test } from "@playwright/test";
import { chooseTheme } from "../more-menu";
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

/** ASCII only, so each character is one byte in the xref offsets. */
function buildPdf(pages: PageSpec[]): Buffer {
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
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

async function openPdf(p: Page, pages: PageSpec[]) {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "feedback.pdf",
    mimeType: "application/pdf",
    buffer: buildPdf(pages),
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

/** Text contrast against the nearest painted background, across shadow roots. */
const lowContrast = (p: Page, selector: string) =>
  p
    .locator(selector)
    .first()
    .evaluate((root) => {
      type Rgba = [number, number, number, number];
      const parse = (value: string): Rgba => {
        const [r = 0, g = 0, b = 0, a = 1] = (value.match(/[\d.]+/g) ?? []).map(Number);
        return [r, g, b, a];
      };
      const luminance = (color: Rgba) => {
        const [r, g, b] = color.slice(0, 3).map((v) => {
          const c = v / 255;
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const parent = (el: Element) =>
        el.assignedSlot ?? el.parentElement ?? (el.getRootNode() as ShadowRoot).host ?? null;
      const background = (el: Element | null): Rgba => {
        for (let at = el; at; at = parent(at)) {
          const color = parse(getComputedStyle(at).backgroundColor);
          if (color[3] > 0.5) return color;
        }
        return [255, 255, 255, 1];
      };
      const problems: string[] = [];
      const visit = (el: Element) => {
        const style = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        const painted = box.width > 0 && box.height > 0 && style.visibility !== "hidden";
        const hasText =
          el.matches("input:not([type=checkbox]):not([type=radio]), select, textarea") ||
          [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim());
        if (painted && hasText && !el.matches(":disabled, style, option")) {
          const back = luminance(background(el));
          const text = luminance(parse(style.color));
          const ratio = (Math.max(back, text) + 0.05) / (Math.min(back, text) + 0.05);
          const name = `${el.localName}.${el.className} "${el.textContent?.trim().slice(0, 30)}"`;
          if (back > 0.5) problems.push(`light background: ${name}`);
          else if (ratio < 4.5) problems.push(`contrast ${ratio.toFixed(2)}: ${name}`);
        }
        for (const child of [...(el.shadowRoot?.children ?? []), ...el.children]) visit(child);
      };
      visit(root);
      return problems;
    });

test("Tools Hub follows the dark theme on every tab #2617", async ({ page: p }) => {
  await p.setViewportSize({ width: 1440, height: 900 });
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles(form);
  await expect(button(p, "Page 1")).toBeVisible();
  await chooseTheme(p, "dark");
  await shot(p, "2617-closed");
  expect.soft(await lowContrast(p, "vellum-tools-hub")).toEqual([]);
  await button(p, "Tools").click();
  for (const tab of await p.locator("vellum-tools-hub").getByRole("tab").all()) {
    const name = ((await tab.textContent()) ?? "").trim();
    await tab.click();
    await p.waitForTimeout(250);
    await shot(p, `2617-${name.toLowerCase().replace(/\W+/g, "-")}`);
    expect.soft(await lowContrast(p, "vellum-tools-hub"), name).toEqual([]);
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
