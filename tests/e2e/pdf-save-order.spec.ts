import { expect, type Page, test } from "@playwright/test";
import { openPdfSaveFixture } from "./pdf-save-fixture";

const approval = expect.stringContaining("Author approval");
const review = expect.stringContaining("Review stamp");
const replacement = expect.stringContaining("Updated brief");

async function startSave(page: Page) {
  await page.goto("/");
  const session = await openPdfSaveFixture(page);
  const initial = await session.getState();
  expect(initial.pages).toEqual([approval, review]);
  expect(initial.annotations).toHaveLength(2);
  expect(initial.annotations).toContainEqual({ id: "signature", type: "signature", pageIndex: 0 });
  expect(initial.annotations).toContainEqual({ id: "stamp", type: "stamp", pageIndex: 1 });
  await session.startSave();
  return session;
}

test("a page move during image preparation rejects the stale PDF and preserves artwork on retry (#1532)", async ({
  page,
}) => {
  const session = await startSave(page);
  try {
    await session.move();
    expect(await session.finish()).toEqual({ name: "VellumError", code: "PAGE_OPERATION_FAILED" });

    const moved = await session.getState();
    expect(moved.pages).toEqual([review, approval]);
    expect(moved.annotations).toHaveLength(2);
    expect(moved.annotations).toContainEqual({ id: "stamp", type: "stamp", pageIndex: 0 });
    expect(moved.annotations).toContainEqual({ id: "signature", type: "signature", pageIndex: 1 });

    // Render the flattened copy after closing the live document and its annotation store.
    const copy = await session.inspectCopy(await session.retry());
    expect(copy.pages).toEqual([review, approval]);
    expect(copy.marks).toEqual([
      { signature: false, stamp: true },
      { signature: true, stamp: false },
    ]);
  } finally {
    await session.dispose();
  }
});

test("a replacement during image preparation rejects the old save and leaves the new PDF usable (#1532)", async ({
  page,
}) => {
  const session = await startSave(page);
  try {
    await session.replace();
    expect(await session.finish()).toEqual({ name: "VellumError", code: "DOCUMENT_NOT_LOADED" });
    const expected = { pageCount: 1, pages: [replacement], annotations: [] };
    expect(await session.getState()).toEqual(expected);
    expect(await session.inspectCopy(await session.retry())).toEqual({
      ...expected,
      marks: [{ signature: false, stamp: false }],
    });
  } finally {
    await session.dispose();
  }
});
