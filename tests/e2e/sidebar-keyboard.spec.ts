import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { replaceDocument } from "./replace-document";

// A PDF has its comments beside the page instead of in a third tab.
const DOCX = path.resolve("tests/fixtures/rich-korean-sample.docx");
const TABS = ["Pages", "Outline", "Comments"] as const;
type TabName = (typeof TABS)[number];

async function expectTabState(list: Locator, selected: TabName, focused: TabName = selected) {
  await expect(list.getByRole("tab", { name: focused })).toBeFocused();
  const panel = list.page().getByRole("tabpanel", { name: selected, exact: true });
  await expect(panel).toBeVisible();
  for (const name of TABS) {
    const tab = list.getByRole("tab", { name });
    await expect(tab).toHaveAttribute("aria-controls", "sidebar-panel");
    await expect(tab).toHaveAttribute("aria-selected", String(name === selected));
    await expect(tab).toHaveAttribute("tabindex", name === selected ? "0" : "-1");
  }
}

async function openSidebar(page: Page) {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  await replaceDocument(viewer, DOCX);
  const list = viewer.getByRole("tablist", { name: "Pages" });
  await expect(list.getByRole("tab")).toHaveCount(TABS.length);
  await list.getByRole("tab", { name: "Pages" }).focus();
  await expectTabState(list, "Pages");
  return list;
}

for (const [key, target] of [
  ["ArrowRight", "Comments"],
  ["ArrowLeft", "Pages"],
] as const) {
  test(`${key} moves from focused Outline when Pages is still selected (#1249)`, async ({
    page,
  }) => {
    const list = await openSidebar(page);
    await list.getByRole("tab", { name: "Outline" }).focus();
    await expectTabState(list, "Pages", "Outline");
    await page.keyboard.press(key);
    await expectTabState(list, target);
  });
}

test("sidebar keeps one tab stop and synchronizes focus and selection across boundaries (#1249)", async ({
  page,
}) => {
  const list = await openSidebar(page);
  await page.keyboard.press("Tab");
  await expect(list.locator(":focus")).toHaveCount(0);

  await list.getByRole("tab", { name: "Pages" }).focus();
  for (const [key, target] of [
    ["ArrowRight", "Outline"],
    ["End", "Comments"],
    ["ArrowRight", "Pages"],
    ["ArrowLeft", "Comments"],
    ["Home", "Pages"],
  ] as const) {
    await page.keyboard.press(key);
    await expectTabState(list, target);
  }
});
