import path from "node:path";
import { expect, test } from "@playwright/test";
import { annotate } from "../more-menu";

const PDF_FIXTURE = path.resolve(process.cwd(), "tests/fixtures/korean-sample.pdf");

test("Phase 28: enterprise UX, modular customization, WCAG 2.1 AA, and mobile layout", async ({
  page,
  browserName,
}) => {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  await viewer.locator("#file-picker").setInputFiles(PDF_FIXTURE);
  await expect(viewer.locator('.page-slot[data-page="0"] canvas')).toBeVisible({ timeout: 15_000 });

  // 1. aria-live polite status region reflects current page / total pages
  const statusRegion = viewer.getByRole("status", { name: "Document status announcements" });
  await expect(statusRegion).toContainText("1 of 2");

  // 2. disabledElements hides targeted toolbar controls
  await viewer.evaluate((el) => {
    const v = el as HTMLElement & { disabledElements: string[] };
    v.disabledElements = ["merge", "flatten", "print"];
  });
  await expect(viewer.locator('[data-action="merge-pdf"]')).toHaveCount(0);
  await expect(viewer.locator('[data-action="flatten-pdf"]')).toHaveCount(0);

  // 3. registerHeaderItem + registerCustomPanel / toggleCustomPanel
  const clickCount = await viewer.evaluate((el) => {
    const v = el as HTMLElement & {
      __auditClicks?: number;
      registerHeaderItem(item: {
        id: string;
        label: string;
        order?: number;
        onClick: () => void;
      }): void;
      registerCustomPanel(panel: { id: string; title: string; render: () => string }): void;
      toggleCustomPanel(id: string): boolean;
    };
    v.__auditClicks = 0;
    v.registerHeaderItem({
      id: "audit",
      label: "Audit",
      order: 5,
      onClick: () => {
        v.__auditClicks = (v.__auditClicks ?? 0) + 1;
        v.toggleCustomPanel("audit");
      },
    });
    v.registerCustomPanel({
      id: "audit",
      title: "Audit Log",
      render: () => "Enterprise audit panel active",
    });
    return v.__auditClicks;
  });
  expect(clickCount).toBe(0);

  const customBtn = viewer.locator('[data-custom-item="audit"]');
  await expect(customBtn).toBeVisible();
  await customBtn.click();
  await expect(viewer.locator('[data-custom-panel="audit"]')).toBeVisible();
  await expect(viewer.locator('[data-custom-panel="audit"]')).toContainText(
    "Enterprise audit panel active",
  );

  if (browserName === "chromium") {
    await page.waitForTimeout(200);
    await page.screenshot({ path: "/tmp/phase28-enterprise-ux.png" });
  }

  // Toggle panel closed
  await customBtn.click();
  await expect(viewer.locator('[data-custom-panel="audit"]')).toHaveCount(0);

  // 4. Roving tab keyboard nav in sidebar
  const firstTab = viewer.locator('.sidebar-tabs [role="tab"]').first();
  if (await firstTab.isVisible()) {
    await firstTab.focus();
    await page.keyboard.press("ArrowRight");
    const activeTabId = await viewer.evaluate((el) => {
      const active = el.shadowRoot?.querySelector('.sidebar-tabs [role="tab"].active');
      return active?.textContent?.trim() ?? "";
    });
    expect(activeTabId.length).toBeGreaterThan(0);
  }

  // 5. Signature modal focus trap + Escape close
  await annotate(viewer);
  await viewer.locator('[data-tool="signature"]').click();
  const sigDialog = viewer.locator("vellum-signature-modal .signature-dialog");
  await expect(sigDialog).toBeVisible();
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press("Tab");
  }
  const focusStillInsideModal = await viewer.evaluate((el) => {
    const modal = el.shadowRoot?.querySelector("vellum-signature-modal");
    return Boolean(modal?.shadowRoot?.activeElement);
  });
  expect(focusStillInsideModal).toBe(true);
  await page.keyboard.press("Escape");
  await expect(sigDialog).toHaveCount(0);

  // 6. Mobile viewport (390x844) renders without horizontal overflow
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(250);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(2);
});
