import type { Page } from "@playwright/test";
import { loadDemoComponents } from "./load-demo-components";

export async function mountWorkspace(page: Page) {
  await page.goto("/");
  await loadDemoComponents(page, "vellum-workspace");
  await page.evaluate(() => {
    const root = document.getElementById("root");
    if (!root) throw new Error("Missing demo root");
    const ws = document.createElement("vellum-workspace");
    ws.style.width = "100vw";
    ws.style.height = "100vh";
    ws.setAttribute("assets-path", "/vellum-assets");
    root.replaceChildren(ws);
  });
  return page.locator("vellum-workspace");
}
