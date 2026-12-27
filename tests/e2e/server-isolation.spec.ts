import path from "node:path";
import { expect, test } from "@playwright/test";
import { isPortOpen, startIsolatedDemoServer } from "./isolated-server";

test.describe("isolated Playwright server containment (#1402)", () => {
  test("fault on one isolated server does not affect sibling server and both shut down cleanly", async ({
    browser,
  }) => {
    const faultServer = await startIsolatedDemoServer({
      framework: "react",
      mode: "dev",
      injectFaultPath: "/__synthetic-fault",
      faultStatus: 500,
      faultMessage: "Synthetic fault for containment verification",
    });
    const healthyServer = await startIsolatedDemoServer({
      framework: "vue",
      mode: "dev",
    });

    expect(faultServer.port).not.toBe(healthyServer.port);
    expect([5173, 5174]).not.toContain(faultServer.port);
    expect([5173, 5174]).not.toContain(healthyServer.port);

    const faultCtx = await browser.newContext();
    const healthyCtx = await browser.newContext();
    try {
      const faultPage = await faultCtx.newPage();
      const healthyPage = await healthyCtx.newPage();
      const healthyErrors: string[] = [];
      healthyPage.on("pageerror", (err) => healthyErrors.push(err.message));

      const faultRes = await faultPage.goto(`${faultServer.url}__synthetic-fault`);
      expect(faultRes?.status()).toBe(500);

      await healthyPage.goto(healthyServer.url);
      const viewer = healthyPage.locator("vellum-viewer");
      await expect(viewer).toBeVisible();
      const pdf = path.resolve("tests/fixtures/korean-sample.pdf");
      await viewer.locator("#file-picker").setInputFiles(pdf);
      await expect(viewer.locator('.page-slot[data-page="0"] .text-layer')).toContainText(
        "Vellum 한글",
        { timeout: 15_000 },
      );
      expect(healthyErrors).toEqual([]);
    } finally {
      await faultCtx.close();
      await healthyCtx.close();
      await faultServer.close();
      await healthyServer.close();
    }

    expect(await isPortOpen(faultServer.port)).toBe(false);
    expect(await isPortOpen(healthyServer.port)).toBe(false);
  });

  test("isolated server shuts down cleanly even when a test body throws", async () => {
    const server = await startIsolatedDemoServer({ framework: "react", mode: "preview" });
    expect(await isPortOpen(server.port)).toBe(true);
    let caught = false;
    try {
      throw new Error("Simulated test failure");
    } catch {
      caught = true;
    } finally {
      await server.close();
    }
    expect(caught).toBe(true);
    expect(await isPortOpen(server.port)).toBe(false);
  });
});
