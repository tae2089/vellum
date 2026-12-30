import { expect, test } from "@playwright/test";

test("the example's own bar pages, zooms, searches, annotates and saves", async ({ page: p }) => {
  await p.goto("/?own-bar=1");
  const bar = p.getByRole("toolbar", { name: "Document controls" });
  const press = (name: string) => bar.getByRole("button", { name, exact: true }).click();
  await expect(p.locator("vellum-viewer .toolbar")).toHaveCount(0);
  await p.locator("#file-picker").setInputFiles("tests/fixtures/korean-sample.pdf");
  await expect(p.locator(".page-slot canvas").first()).toBeVisible();

  const page = bar.getByLabel("Page");
  await expect(page).toHaveText(/^1 \/ [2-9]/);
  await press("Next");
  await expect(page).toHaveText(/^2 \//);
  await press("Back");
  await expect(page).toHaveText(/^1 \//);

  const zoom = bar.getByLabel("Zoom");
  const before = Number.parseInt(await zoom.innerText(), 10);
  await press("Larger");
  await expect
    .poll(async () => Number.parseInt(await zoom.innerText(), 10))
    .toBeGreaterThan(before);

  const find = bar.getByLabel("Find in document");
  await find.fill("한글");
  await find.press("Enter");
  await expect(bar.getByLabel("Matches")).toHaveText(/^1 \/ [1-9]/);

  await press("Highlight");
  await expect(bar.getByRole("button", { name: "Highlight" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const box = await p.locator(".annotation-layer").first().boundingBox();
  if (!box) throw new Error("No annotation layer");
  await p.mouse.move(box.x + 100, box.y + 150);
  await p.mouse.down();
  await p.mouse.move(box.x + 300, box.y + 190, { steps: 5 });
  await p.mouse.up();
  await press("Comments");
  await expect(p.locator(".comments-panel")).toBeVisible();

  const download = p.waitForEvent("download");
  await press("Save");
  expect((await download).suggestedFilename()).toMatch(/\.pdf$/);
});
