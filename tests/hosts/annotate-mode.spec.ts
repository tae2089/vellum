import { expect, type Locator, type Page, test } from "@playwright/test";
import { annotate, openComments, openMore } from "../more-menu";
import { button, evidence, openFile, sample } from "./edit-fixture";

async function drag(p: Page, layer: Locator, from: [number, number], to: [number, number]) {
  const box = await layer.boundingBox();
  if (!box) throw new Error("Missing page");
  await p.mouse.move(box.x + from[0], box.y + from[1]);
  await p.mouse.down();
  await p.mouse.move(box.x + to[0], box.y + to[1], { steps: 4 });
  await p.mouse.up();
}

test("a PDF opens for reading and shows its tools and comments on request #4012 #4013", async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 1440, height: 900 });
  await openFile(p, sample);
  await expect(button(p, "View")).toHaveAttribute("aria-pressed", "true");
  await expect(p.locator("button[data-tool]")).toHaveCount(0);
  await annotate(p);
  await expect(p.locator("button[data-tool]")).toHaveCount(11);
  await expect(p.locator(".comments-panel")).toBeVisible();
  const layer = p.locator(".annotation-layer").first();
  await button(p, "Rectangle").click();
  await drag(p, layer, [60, 300], [240, 360]);
  await p.locator(".annot-rect").click();
  await expect(p.locator(".review-item.active")).toHaveCount(1);
  await button(p, "Reply").first().click();
  await expect(p.locator(".reply-input")).toBeFocused();
  await p.locator(".reply-input").fill("not sent yet");
  await p.locator('[data-action="close-comments"]').click();
  await expect(p.locator(".comments-panel")).toHaveCount(0);
  await p.locator('[data-action="toggle-comments"]').click();
  await expect(p.locator(".reply-input")).toHaveValue("not sent yet");
  await evidence(p, 4012);
  await p.locator('.annot-actions [data-action="delete"]').click();
  await expect(p.locator(".annot-rect")).toHaveCount(0);
  await button(p, "Highlight").click();
  await button(p, "View").click();
  await expect(p.locator(".annotation-toolbar")).toHaveCount(0);
  await expect(layer).toHaveAttribute("data-tool", "select");
});

test("a stamp is chosen above the page and never covers it #4012", async ({ page: p }) => {
  await openFile(p, sample);
  await annotate(p);
  await button(p, "Stamp").click();
  await button(p, "REVIEWED").click();
  await expect(button(p, "REVIEWED")).toHaveAttribute("aria-pressed", "true");
  const options = await p.locator(".tool-options").boundingBox();
  const viewport = await p.locator(".viewport").boundingBox();
  expect((options?.y ?? 0) + (options?.height ?? 0)).toBeLessThanOrEqual((viewport?.y ?? 0) + 1);
  await p
    .locator(".annotation-layer")
    .first()
    .click({ position: { x: 20, y: 20 } });
  await expect(p.locator(".annot-stamp")).toHaveText("REVIEWED");
});

test("only waiting redaction marks bring up the apply button #4014", async ({ page: p }) => {
  await openFile(p, sample);
  const apply = p.locator('[data-action="apply-redactions"]');
  await expect(apply).toHaveCount(0);
  await annotate(p);
  await button(p, "Redact").click();
  await drag(p, p.locator(".annotation-layer").first(), [40, 90], [300, 130]);
  await expect(apply).toBeEnabled();
  await button(p, "View").click();
  await expect(apply).toBeVisible();
  await apply.click();
  await expect(p.locator(".annot-redact")).toHaveCount(0);
  await expect(apply).toHaveCount(0);
});

test("a document that cannot be annotated has no modes #4012", async ({ page: p }) => {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles("tests/fixtures/rich-korean-sample.docx");
  await expect(button(p, "Page 1")).toBeVisible();
  await expect(p.locator("[data-mode]")).toHaveCount(0);
  await expect(p.getByRole("tab", { name: "Comments", exact: true })).toBeVisible();
  await openMore(p);
  await expect(button(p, "Watermark")).toHaveCount(0);
});

test("a narrow pane keeps the page free until comments are asked for #4013 #4018", async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 1280, height: 900 });
  await openFile(p, sample, true);
  await button(p, "Split View").click();
  await expect(button(p, "Page 1")).toHaveCount(2);
  const pane = p.locator('[data-pane="secondary"]');
  await annotate(pane);
  await expect(pane.locator(".comments-panel")).toHaveCount(0);
  await openComments(pane);
  const panel = await pane.locator(".comments-panel").boundingBox();
  const bar = await pane.locator(".viewer-dock").boundingBox();
  expect((panel?.y ?? 0) + (panel?.height ?? 0)).toBeLessThanOrEqual(bar?.y ?? 0);
  await expect(pane.locator('[data-action="print"]')).toBeHidden();
  await openMore(pane);
  await expect(pane.locator('[data-action="menu-print"]')).toBeVisible();
  await expect(pane.locator('[data-action="menu-merge-pdf"]')).toBeVisible();
});

test("a tab returns in the mode it was left in #4012", async ({ page: p }) => {
  await openFile(p, sample, true);
  await annotate(p);
  await button(p, "+ Tab").click();
  await expect(p.locator(".empty-state")).toBeVisible();
  await p.locator(".tab-bar [role=tab]").first().click();
  await expect(button(p, "Annotate")).toHaveAttribute("aria-pressed", "true");
  await expect(p.locator(".annotation-toolbar")).toBeVisible();
});
