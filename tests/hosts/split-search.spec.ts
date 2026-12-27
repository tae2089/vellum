import { expect, test } from "@playwright/test";
import { button, evidence } from "./edit-fixture";

test("secondary slide selected through search survives closing split view #2369", async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 1082, height: 1225 });
  await p.goto("/workspace.html");
  const picker = p.locator("#file-picker");
  const slide = p.getByText("Vellum PPTX 발표 자료", { exact: true });
  const sheet = p.getByText("상세 검증 코드 2026-12", { exact: true });
  await picker.setInputFiles("tests/fixtures/korean-sample.xlsx");
  await expect(sheet).toBeAttached();
  await button(p, "+ Tab").click();
  await expect(p.locator(".empty-state")).toBeVisible();
  await picker.setInputFiles("tests/fixtures/korean-sample.pptx");
  await expect(slide).toBeAttached();
  const tabs = p.locator(".tab-bar [role=tab]");
  await tabs.first().click();
  await expect(sheet).toBeAttached();
  await button(p, "Page 2").click();
  await button(p, "Search").click();
  await button(p, "Split View").click();
  await expect(slide).toBeAttached();
  await button(p, "Search").last().click();
  const search = p.getByRole("search").last();
  const input = search.getByRole("textbox");
  await input.fill("엔진");
  await input.press("Enter");
  await expect(search).toContainText("1 / 2");
  await search.getByRole("button", { name: "Next" }).click();
  await expect(search).toContainText("2 / 2");
  const page = p.locator(".page-input");
  await expect(page.last()).toHaveValue("2");
  await button(p, "Split View").click();
  await expect(slide).toHaveCount(0);
  await tabs.last().click();
  await expect(slide).toBeAttached();
  await expect(page).toHaveCount(1);
  const viewport = p.locator("main.viewport");
  await expect(viewport).toBeVisible();
  await expect(page).toHaveValue("2");
  // The old sheet's scroll reset can arrive after the restored slide renders.
  await viewport.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await evidence(p, 2369);
  await expect(page).toHaveValue("2");
});
