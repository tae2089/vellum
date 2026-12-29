import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { annotate, openComments, pressMore } from "../more-menu";
import { flattenTextPdf, sheet } from "./flatten-text-fixture";
import { replaceDocument } from "./replace-document";

// One page per rotation, with a crop box that does not start at the origin.
const pages = sheet.rotations.length;

async function open(page: Page) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: "pages.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(flattenTextPdf([24, 32])),
  });
  await expect(viewer.locator(".page-slot")).toHaveCount(pages);
  const dialog = viewer.getByRole("dialog", { name: "Watermark" });
  return {
    viewer,
    dialog,
    add: () => pressMore(viewer, "add-watermark"),
    text: dialog.getByRole("textbox", { name: "Watermark text" }),
    opacity: dialog.getByRole("slider", { name: "Opacity" }),
    submit: dialog.locator('button[type="submit"]'),
  };
}

function marks(viewer: Locator) {
  return viewer.evaluate(async (el) => {
    const list = await (el as VellumViewerElement).getEngine().listAnnotations();
    return list.map(({ pageIndex, rect, kind }) => ({ pageIndex, rect, kind }));
  });
}

test("the watermark dialog sets the text, opacity and pages, and undoes in one step (#2569)", async ({
  page,
}) => {
  const { viewer, dialog, add, text, opacity, submit } = await open(page);
  await annotate(viewer);
  await viewer.locator('button[data-tool="note"]').click();
  await viewer.locator(".note-input").fill("unrelated note");
  await add();
  await expect(text).toHaveValue("CONFIDENTIAL");
  await text.fill('대외비 <A & "B">');
  await opacity.fill("40");
  await dialog.getByRole("radio", { name: `All pages (${pages})` }).check();
  await submit.click();
  await expect(dialog).toBeHidden();
  const list = await marks(viewer);
  expect(list.map((mark) => mark.pageIndex)).toEqual(sheet.rotations.map((_, index) => index));
  for (const { rect, kind } of list) {
    expect(kind).toMatchObject({ type: "watermark", text: '대외비 <A & "B">' });
    if (kind.type === "watermark") expect(kind.opacity).toBeCloseTo(0.4, 5);
    for (const [key, value] of Object.entries({ x: 0, y: 0, width: 1, height: 1 }))
      expect(rect[key as keyof typeof rect]).toBeCloseTo(value, 3);
  }
  await viewer.locator('button[data-action="undo"]').click();
  await expect.poll(() => marks(viewer)).toHaveLength(0);
});

test("a watermark goes on the current page by default and can be edited (#2569)", async ({
  page,
}) => {
  const { viewer, dialog, add, text, opacity, submit } = await open(page);
  await viewer.getByRole("button", { name: "Next", exact: true }).click();
  await add();
  await text.fill("   ");
  await submit.click();
  await expect(dialog.getByRole("alert")).toHaveText("Enter text other than whitespace.");
  expect(await marks(viewer)).toHaveLength(0);
  await text.fill("DRAFT");
  await submit.click();
  await expect(dialog).toBeHidden();
  const [added] = await marks(viewer);
  expect(added).toMatchObject({ pageIndex: 1, kind: { text: "DRAFT" } });

  await openComments(viewer);
  await viewer.locator(".review-item-header").click();
  await annotate(viewer);
  await viewer.locator('button[data-action="edit-annotation"]').click();
  await expect(text).toHaveValue("DRAFT");
  await expect(dialog.getByRole("radio")).toHaveCount(0);
  await text.fill("FINAL");
  await opacity.fill("60");
  await submit.click();
  await expect(dialog).toBeHidden();
  const [edited] = await marks(viewer);
  expect(edited).toMatchObject({ pageIndex: 1, kind: { type: "watermark", text: "FINAL" } });
  if (edited?.kind.type === "watermark") expect(edited.kind.opacity).toBeCloseTo(0.6, 5);
});
