import { expect, test } from "@playwright/test";
import { annotate, chooseTheme, openMore, openTool } from "../more-menu";
import { lowContrast } from "./contrast";
import { button, evidence, openFile, sample } from "./edit-fixture";

test("a tools hub of its own opens the tool its attribute names #4030", async ({ page: p }) => {
  await openFile(p, sample);
  await openTool(p, "layers");
  await p.evaluate(() => {
    document.body.insertAdjacentHTML(
      "beforeend",
      '<vellum-tools-hub id="own" open activetab="attachments"></vellum-tools-hub>',
    );
  });
  await expect(p.locator("#own .hub-drawer")).toHaveAttribute("data-active-tool", "attachments");
});

test("one panel at a time is beside the page #4016", async ({ page: p }) => {
  await p.setViewportSize({ width: 1440, height: 900 });
  await openFile(p, sample);
  await annotate(p);
  const comments = p.locator(".comments-panel");
  const tools = p.locator("vellum-tools-hub");
  await expect(comments).toBeVisible();
  await openTool(p, "layers");
  await expect(tools).toBeVisible();
  await expect(comments).toBeHidden();
  await p.locator('[data-action="toggle-comments"]').click();
  await expect(comments).toBeVisible();
  await expect(tools).toBeHidden();
  await openTool(p, "diff");
  const body = await p.locator(".body").boundingBox();
  expect((await tools.boundingBox())?.width).toBeCloseTo(body?.width ?? 0, 0);
});

test("a workbook has its sheets below the page #4019", async ({ page: p }) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles("tests/fixtures/korean-sample.xlsx");
  const tabs = p.locator(".sheet-tab");
  await expect(tabs).toHaveCount(2);
  await expect(tabs.first()).toHaveAttribute("aria-current", "true");
  await tabs.last().click();
  await expect(p.locator(".page-input")).toHaveValue("2");
  await expect(tabs.last()).toHaveAttribute("aria-current", "true");
  await button(p, "Prev").click();
  await expect(tabs.first()).toHaveAttribute("aria-current", "true");
  const strip = await p.locator(".sheet-tabs").boundingBox();
  const bar = await p.locator(".viewer-dock").boundingBox();
  expect((bar?.y ?? 0) + (bar?.height ?? 0)).toBeLessThanOrEqual(strip?.y ?? 0);
  await expect(button(p, "Save PDF")).toHaveCount(0);
  await expect(button(p, "Merge PDF")).toHaveCount(0);
  await evidence(p, 4019);
});

test("a file that cannot be opened offers another try in the page #4015", async ({ page: p }) => {
  await p.goto("/");
  await expect(p.locator(".empty-state")).toContainText("Drop a document here");
  await p.locator("#file-picker").setInputFiles({
    name: "broken.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("not a PDF"),
  });
  await expect(p.getByRole("alert")).toContainText("broken.pdf");
  const chooser = p.waitForEvent("filechooser");
  await button(p, "Open File").click();
  await (await chooser).setFiles(sample);
  await expect(button(p, "Page 1")).toBeVisible();
});

for (const theme of ["light", "dark", "high-contrast"] as const) {
  test(`text is readable in the ${theme} theme before and after opening #4015 #4017`, async ({
    page: p,
  }) => {
    const dark = theme === "dark";
    await p.goto("/");
    await chooseTheme(p, theme);
    expect.soft(await lowContrast(p, ".start-state", dark), "empty").toEqual([]);
    await p.locator("#file-picker").setInputFiles({
      name: "broken.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("not a PDF"),
    });
    await expect(p.getByRole("alert")).toContainText("broken.pdf");
    expect.soft(await lowContrast(p, ".start-state", dark), "error").toEqual([]);
    await p.locator("#file-picker").setInputFiles(sample);
    await expect(button(p, "Page 1")).toBeVisible();
    await annotate(p);
    for (const part of [".toolbar", ".viewer-dock", ".annotation-toolbar", ".comments-panel"])
      expect.soft(await lowContrast(p, part, dark), part).toEqual([]);
    for (const [tool, content] of [
      ["layers", "vellum-layer-panel"],
      ["attachments", "vellum-attachment-panel"],
      ["diff", "vellum-diff-viewer"],
      ["security", "vellum-encryption-dialog form"],
    ] as const) {
      await openTool(p, tool);
      // The content is loaded on first use and is checked too.
      await expect(p.locator(content)).toBeVisible();
      expect.soft(await lowContrast(p, "vellum-tools-hub", dark), tool).toEqual([]);
    }
    if (theme === "high-contrast")
      await expect(p.locator(".hub-drawer")).toHaveCSS("background-color", "rgb(0, 0, 0)");
    await button(p, "Signature").click();
    await expect(p.locator(".signature-dialog")).toBeVisible();
    expect.soft(await lowContrast(p, "vellum-signature-modal", false), "signature").toEqual([]);
  });
}

test("both panes of a 1280px split show every button #4018", async ({ page: p }) => {
  await p.setViewportSize({ width: 1280, height: 800 });
  await p.goto("/workspace.html");
  await p.locator("#file-picker").setInputFiles(sample);
  await expect(button(p, "Page 1")).toBeVisible();
  await button(p, "Split View").click();
  const panes = p.locator("vellum-viewer");
  await expect(panes).toHaveCount(2);
  for (const pane of await panes.all()) {
    await expect(button(pane, "Page 1")).toBeVisible();
    await annotate(pane);
    await openTool(pane, "layers");
    const cut = await pane.evaluate((el) => {
      const root = el.shadowRoot;
      const buttons = root?.querySelectorAll(".toolbar button, .viewer-dock button") ?? [];
      return [...buttons]
        .filter((b) => b.checkVisibility() && !b.closest("[popover]"))
        .filter((b) => {
          const box = b.getBoundingClientRect();
          const bar = b.closest(".toolbar, .viewer-dock")?.getBoundingClientRect();
          return !bar || box.left < bar.left - 1 || box.right > bar.right + 1;
        })
        .map((b) => b.ariaLabel ?? b.textContent);
    });
    expect(cut).toEqual([]);
  }
  await evidence(p, 4018);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("reading, annotating and saving are within reach #4020", async ({ page: p }) => {
    await openFile(p, sample);
    const bar = p.locator(".phone-bar");
    // The page is there first: the page list is closed and nothing is cut off.
    await expect(p.locator(".sidebar")).toBeHidden();
    await expect
      .poll(async () => (await p.locator(".page-slot").first().boundingBox())?.width)
      .toBeLessThanOrEqual(390);
    await expect(p.locator(".toolbar .mode-switch")).toBeHidden();
    await bar.getByRole("button", { name: "Annotate" }).tap();
    const tools = p.locator(".annotation-toolbar");
    const [rail, stage] = [await tools.boundingBox(), await p.locator(".stage").boundingBox()];
    expect(rail?.width).toBe(390);
    expect(rail?.y).toBeGreaterThanOrEqual((stage?.y ?? 0) + (stage?.height ?? 0) - 1);
    await p.locator('[data-action="toggle-comments"]').tap();
    const panel = await p.locator(".comments-panel").boundingBox();
    expect(panel?.width).toBe(390);
    await p.locator('[data-action="close-comments"]').tap();
    const download = p.waitForEvent("download");
    await bar.getByRole("button", { name: "Save PDF" }).tap();
    await download;
    await openMore(p);
    await expect(button(p, "Merge PDF")).toBeVisible();
    // The page bar is one row, so the other choices of how the page is shown are here.
    await expect(p.locator(".viewer-dock [data-view-mode]").first()).toBeHidden();
    expect((await p.locator(".viewer-dock").boundingBox())?.height).toBeLessThan(60);
    const small = await p.evaluate(() => {
      const root = document.querySelector("vellum-viewer")?.shadowRoot;
      return [...(root?.querySelectorAll("button") ?? [])]
        .filter(
          (b) =>
            b.checkVisibility() && b.closest(".toolbar, .phone-bar, .menu-panel, .viewer-dock"),
        )
        .map((b) => ({
          name: b.ariaLabel ?? b.textContent?.trim(),
          h: b.getBoundingClientRect().height,
        }))
        .filter(({ h }) => h < 38);
    });
    expect(small).toEqual([]);
    await evidence(p, 4020);
    await button(p, "Single").tap();
    await openMore(p);
    await expect(button(p, "Single")).toHaveAttribute("aria-pressed", "true");
  });
});
